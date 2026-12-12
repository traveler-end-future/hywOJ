# -*- coding: utf-8 -*-
"""hywOJ Web 子模块：HTTP Handler 基类：解析、鉴权、Cookie、CSRF、分派。

由原 oj_server.py 按页面资产 / 路由 / 上传 / 基础 Handler 拆分，行为不变。
"""

import os, sys, json, html, urllib.parse, re, time, threading, secrets, shutil
import zlib, hashlib, faulthandler
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from datetime import datetime

import oj_core as core

from .state import *
from .assets import *
from .jobs import _auto_rating_tick
from .dataimport import import_job_snapshot


def _env_float(name, default, minimum=1.0):
    """读取浮点环境变量；写错/留空时退回默认值，绝不让配置错误拖垮启动。"""
    try:
        v = float(os.environ.get(name, default))
    except (TypeError, ValueError):
        v = float(default)
    return max(float(minimum), v)


# 连接分阶段超时。socketserver 的 timeout 是「每次 socket 读/写」的等待上限，
# 不是整个请求的预算；这里再细分：
#   * 请求行 + 请求头：15 秒。只发半个请求、不发 body 的慢速连接会在这里被踢掉，
#     不会长时间占着工作线程（Slowloris）。
#   * 请求 body：120 秒（与旧的 timeout 保持一致）。4MB 分片在很慢的网络上也能传完。
#   * 响应写：30 秒。客户端不读响应（断网/卡死）时，不能把线程一直挂在 write 上。
_HEADER_TIMEOUT = _env_float("HYWOJ_HEADER_TIMEOUT", 15)
_BODY_TIMEOUT = _env_float("HYWOJ_BODY_TIMEOUT", 120)
_WRITE_TIMEOUT = _env_float("HYWOJ_WRITE_TIMEOUT", 30)
# 单个普通请求最长允许跑多久。超过后 watchdog 会打印所有线程栈并让进程退出，
# 由 systemd 的 Restart=always 拉起——这是防止「一个死锁请求拖住整站」的最后一道保险。
# 上传/下载/大 body 等长任务不计入；设为 0 可关闭。
_REQUEST_HARD_TIMEOUT = _env_float("HYWOJ_REQUEST_HARD_TIMEOUT", 300, minimum=0)


# ---------- 每 IP 限流 ----------
# 用户要求：同一来源每秒最多 10 个请求。用令牌桶而不是「固定 1 秒窗口」，
# 避免整秒边界被卡点刷两倍；静态资源与健康检查不计数，否则一个正常页面
# 首次加载会瞬间打出十来个 /static/ 请求而被误伤。
# HYWOJ_RATE_LIMIT = 每秒补充的令牌数（0 表示关闭），HYWOJ_RATE_BURST = 瞬时桶容量。
_RATE_LIMIT = max(0, int(os.environ.get("HYWOJ_RATE_LIMIT", "10") or 0))
_RATE_BURST = max(1, int(os.environ.get("HYWOJ_RATE_BURST", str(_RATE_LIMIT or 1)) or 1))


class _RateLimiter:
    """线程安全的每 key（这里用 IP）令牌桶。"""

    def __init__(self, rate, burst):
        self.rate = float(rate)
        self.burst = float(max(1, burst))
        self._lock = threading.Lock()
        self._buckets = {}          # key -> (tokens, last_monotonic)
        self._calls = 0
        self._sweep_every = 512

    def allow(self, key):
        now = time.monotonic()
        with self._lock:
            self._calls += 1
            tokens, last = self._buckets.get(key, (self.burst, now))
            tokens = min(self.burst, tokens + (now - last) * self.rate)
            allowed = tokens >= 1.0
            self._buckets[key] = (tokens - 1.0 if allowed else tokens, now)
            if self._calls >= self._sweep_every:
                self._calls = 0
                stale = now - max(60.0, 2.0 * self.burst / max(self.rate, 0.001))
                for k, (_, ts) in list(self._buckets.items()):
                    if ts < stale:
                        self._buckets.pop(k, None)
            return allowed


# ---------- 响应压缩 ----------
_GZIP_MIN_BYTES = 1024
_GZIP_TYPES = ("text/", "application/json", "application/javascript", "image/svg+xml")
_GZIP_CACHE = {}          # blake2b(原文) -> gzip 结果（b"" 表示压了不划算）
_GZIP_CACHE_MAX = 384
_GZIP_LOCK = threading.Lock()


def _accepts_gzip(header):
    """解析 Accept-Encoding：只认 gzip，且尊重 gzip;q=0 的显式拒绝。"""
    if not header:
        return False
    h = header.lower()
    return ("gzip" in h) and ("gzip;q=0" not in h.replace(" ", ""))


def _gzip_cached(data, ctype):
    """返回 gzip 后的字节；太小/二进制/压不动时返回 None（照原样发）。"""
    if len(data) < _GZIP_MIN_BYTES or not ctype:
        return None
    if not any(ctype.startswith(t) for t in _GZIP_TYPES):
        return None
    key = hashlib.blake2b(data, digest_size=16).digest()
    with _GZIP_LOCK:
        if key in _GZIP_CACHE:
            hit = _GZIP_CACHE[key]
            return hit or None
    co = zlib.compressobj(6, zlib.DEFLATED, 16 + zlib.MAX_WBITS)
    try:
        out = co.compress(data) + co.flush()
    except zlib.error:
        return None
    if len(out) >= len(data) * 0.95:      # 压不动，别浪费 CPU 也别让浏览器白解压
        out = b""
    with _GZIP_LOCK:
        if len(_GZIP_CACHE) >= _GZIP_CACHE_MAX:
            _GZIP_CACHE.clear()
        _GZIP_CACHE[key] = out
    return out or None



class BoundedHTTPServer(ThreadingHTTPServer):
    """限制并发请求线程数的 HTTP 服务。

    http.server 默认每个连接开一个线程、且数量不设上限：几十个慢速连接（只发
    `Content-Length` 不发 body）就能堆出上百个线程，在小内存机器上足够把进程拖死。
    这里用信号量给并发设个硬顶，超出的连接直接关掉——它只是被断开重试，不影响
    正常用户；服务端不会再被「连接洪水」撑爆。
    可用 HYWOJ_MAX_CONN 调整（默认 64）。

    另外还有两件事同样重要：

    1. 每个连接只是「一个线程」，不代表一个异常请求能卡住整个服务；真正的
       单点阻塞通常来自请求路径里的全局锁（例如 Rating 自动结算）。那种锁现在
       全部改成非阻塞/后台执行，请求线程不会再排队等它。
    2. 万一未来又出现死锁/无限循环，这里的 watchdog 会在普通请求超过
       HYWOJ_REQUEST_HARD_TIMEOUT（默认 300 秒）时打印全部线程栈并退出进程，
       由 systemd 在 3 秒后拉起。上传、下载等长任务自动豁免。
    """
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 256
    # 守护线程不需要 server_close() 逐个 join；停机时不能被卡住的请求拖住。
    block_on_close = False

    def __init__(self, *args, **kwargs):
        self.max_conn = max(4, int(os.environ.get("HYWOJ_MAX_CONN", "64") or 64))
        # 单个 IP 的并发连接上限：只在总连接数接近打满时才生效（3/4 水位）。
        # 这样正常用户/本机监控可以随便用；而某个 IP 想用几十个慢连接占满全部
        # 工作线程时，最多只能占到 3/4，始终给其他人留出余量。0 = 关闭。
        self.max_per_ip = max(0, int(os.environ.get("HYWOJ_MAX_CONN_PER_IP", "0") or 0))
        if self.max_per_ip == 0 and os.environ.get("HYWOJ_MAX_CONN_PER_IP") is None:
            self.max_per_ip = max(8, self.max_conn // 2)
        self._conn_slots = threading.BoundedSemaphore(self.max_conn)
        self._ip_lock = threading.Lock()
        self._ip_conns = {}               # ip -> 当前连接数
        self._active_lock = threading.Lock()
        self._active = {}                 # id(handler) -> (started, handler)
        self.rate_limiter = _RateLimiter(_RATE_LIMIT, _RATE_BURST) if _RATE_LIMIT > 0 else None
        self._hard_timeout = _REQUEST_HARD_TIMEOUT
        super().__init__(*args, **kwargs)
        if self._hard_timeout > 0:
            threading.Thread(target=self._watchdog_loop, daemon=True,
                             name="request-watchdog").start()

    # ----- 活动请求登记（watchdog 用） -----
    def begin_request(self, handler):
        if self._hard_timeout <= 0:
            return
        with self._active_lock:
            self._active[id(handler)] = (time.monotonic(), handler)

    def end_request(self, handler):
        if self._hard_timeout <= 0:
            return
        with self._active_lock:
            self._active.pop(id(handler), None)

    @staticmethod
    def _request_is_long_lived(h):
        """上传/下载/大 body 允许跑很久，不能触发硬超时重启。"""
        if getattr(h, "_streaming", False):
            return True
        try:
            if int(h.headers.get("Content-Length", 0) or 0) > 8 * 1024 * 1024:
                return True
        except (TypeError, ValueError, AttributeError):
            pass
        path = str(getattr(h, "path", "") or "")
        return path.startswith(("/upload/", "/admin/snapshot_download"))

    def _watchdog_loop(self):
        # 默认 5 秒巡检一次；把硬超时调得很小时（测试/特殊部署）也跟着缩短，
        # 避免「设了 2 秒却要等 5 秒才检查」。
        interval = 5.0 if self._hard_timeout >= 10 else max(0.5, self._hard_timeout / 2.0)
        while True:
            time.sleep(interval)
            now = time.monotonic()
            stuck = []
            with self._active_lock:
                for _key, (started, h) in list(self._active.items()):
                    age = now - started
                    if age >= self._hard_timeout and not self._request_is_long_lived(h):
                        stuck.append((age, h))
            if not stuck:
                continue
            for age, h in stuck:
                print("[watchdog] 请求卡住 %.0f 秒：%s %s（客户端 %s），"
                      "打印线程栈后重启进程" %
                      (age, getattr(h, "command", "?"), str(getattr(h, "path", "?"))[:200],
                       getattr(h, "client_address", ("?",))[0]), flush=True)
            try:
                faulthandler.dump_traceback(file=sys.stderr)
            except Exception:
                pass
            sys.stderr.flush()
            # 直接退出，让 systemd Restart=always 拉起一个干净进程。
            # 这是最后保险：能走到这里说明请求线程已经无法靠 socket 超时自救。
            os._exit(70)

    @staticmethod
    def _reject_connection(request):
        """连接/线程已满：回一个极小的 503 再断开，别让客户端只看到 reset。"""
        try:
            request.settimeout(1.0)
            request.sendall(b"HTTP/1.0 503 Service Unavailable\r\n"
                            b"Retry-After: 1\r\nContent-Length: 0\r\n"
                            b"Connection: close\r\n\r\n")
        except OSError:
            pass
        finally:
            try:
                request.close()
            except OSError:
                pass

    def _release_ip(self, ip):
        if self.max_per_ip <= 0:
            return
        with self._ip_lock:
            n = self._ip_conns.get(ip, 0)
            if n <= 1:
                self._ip_conns.pop(ip, None)
            else:
                self._ip_conns[ip] = n - 1

    def process_request(self, request, client_address):
        if not self._conn_slots.acquire(blocking=False):
            self._reject_connection(request)
            return
        ip = (client_address or ("",))[0]
        if self.max_per_ip > 0:
            with self._ip_lock:
                total = sum(self._ip_conns.values())
                # 只有整体水位很高时才按 IP 限流；正常访问不受影响。
                if (total >= self.max_conn * 3 // 4
                        and self._ip_conns.get(ip, 0) >= self.max_per_ip):
                    self._conn_slots.release()
                    self._reject_connection(request)
                    return
                self._ip_conns[ip] = self._ip_conns.get(ip, 0) + 1
        try:
            super().process_request(request, client_address)
        except Exception:
            self._release_ip(ip)
            self._conn_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._release_ip((client_address or ("",))[0])
            self._conn_slots.release()


class HandlerBase(BaseHTTPRequestHandler):
    # 单次 socket 读写的等待超时。慢速连接（只发头不发 body）会一直占着工作线程，
    # 所以不能太长：分片上传单片 4MB，120 秒足够慢网传完；长任务走后台队列。
    # 具体阶段（请求头 / body / 响应写）分别由 _HEADER_TIMEOUT / _BODY_TIMEOUT /
    # _WRITE_TIMEOUT 控制，这里是兜底值，也保持与旧版本/环境变量兼容。
    timeout = 120

    # ---------- 连接生命周期：分阶段超时 + 异常隔离 ----------
    def setup(self):
        super().setup()
        self._streaming = False
        try:
            self.connection.settimeout(_HEADER_TIMEOUT)
        except OSError:
            self.close_connection = True
        # 交给服务端的 watchdog 登记：即便请求卡在 DB/锁里，socket 超时也救不回来。
        srv = getattr(self, "server", None)
        if srv is not None and hasattr(srv, "begin_request"):
            srv.begin_request(self)

    def finish(self):
        try:
            super().finish()
        finally:
            srv = getattr(self, "server", None)
            if srv is not None and hasattr(srv, "end_request"):
                srv.end_request(self)

    def parse_request(self):
        ok = super().parse_request()
        # 请求头已经读完，后续读 body / 写响应使用更宽松的超时。
        try:
            self.connection.settimeout(_BODY_TIMEOUT)
        except OSError:
            pass
        return ok

    def handle_one_request(self):
        # HTTP/1.0 下每个连接通常只处理一个请求；这里仍然每次重置超时，
        # 这样即使以后打开 keep-alive，也不会沿用上一次的写超时。
        try:
            self.connection.settimeout(_HEADER_TIMEOUT)
        except OSError:
            self.close_connection = True
            return
        try:
            super().handle_one_request()
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            # 客户端断开/读超时：只结束本连接，不打印大段 traceback。
            self.close_connection = True
        except Exception:
            # 解析/发送错误页阶段也可能抛异常；绝不让它冒到线程顶层后留下半开连接。
            import traceback
            traceback.print_exc()
            self.close_connection = True
            if not getattr(self, "_resp_sent", False):
                try:
                    self.send_error(500, "Internal Server Error")
                except Exception:
                    pass

    def log_message(self, fmt, *args):
        pass

    def send(self, status, body, ctype="text/html; charset=utf-8", headers=None):
        self._resp_sent = True
        data = body.encode("utf-8") if isinstance(body, str) else body
        hdrs = list(headers or [])
        # 文本类响应做 gzip：页面（含内联 CSS/JS）动辄 40~80KB，压完只剩 1/6，
        # 服务器在境外时这一项对首屏时间的影响比任何后端优化都大。
        # 内容相同的响应（静态资源、公共 CSS）走内存缓存，不重复压缩。
        if status == 200 and data and _accepts_gzip(self.headers.get("Accept-Encoding")):
            z = _gzip_cached(data, ctype)
            if z is not None:
                data = z
                hdrs = [("Content-Encoding", "gzip"), ("Vary", "Accept-Encoding")] + hdrs
        try:
            self.connection.settimeout(_WRITE_TIMEOUT)
        except OSError:
            pass
        try:
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            for k, v in hdrs:
                self.send_header(k, v)
            self.end_headers()
            # HEAD 探测只回响应头，不写正文（避免 BaseHTTPRequestHandler 默认 501）
            if not getattr(self, "_head_only", False):
                self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
            # 对端不读/断网/超时：结束连接即可。不能让异常再冒到 do_GET 的
            # 兜底逻辑里，否则会尝试第二次 send()，白白再挂一个写超时。
            self.close_connection = True

    def send_file(self, path, filename, ctype="application/zip", inline=False):
        """把磁盘文件以附件形式流式发给浏览器（不把整个包读进内存）。

        Content-Disposition 同时给 ASCII 兑底名和 RFC 5987 的 filename*，
        中文/空格文件名在 Chrome/Firefox/Edge 下都能正确保存（直接写进 header
        会因 latin-1 编码直接抛 UnicodeEncodeError）。
        """
        p = Path(path)
        try:
            size = p.stat().st_size
        except OSError:
            return None
        self._resp_sent = True
        self._streaming = True          # watchdog 豁免：几百 MB 的快照可能传很久
        try:
            self.connection.settimeout(_WRITE_TIMEOUT)
        except OSError:
            pass
        disp_type = "inline" if inline else "attachment"
        ascii_name = re.sub(r"[^A-Za-z0-9._-]", "_", filename) or "download"
        quoted = urllib.parse.quote(filename, safe="")
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Content-Disposition",
                         '%s; filename="%s"; filename*=UTF-8\'\'%s'
                         % (disp_type, ascii_name, quoted))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")   # 让 nginx 直接透传，不攒整个文件
        self.end_headers()
        if getattr(self, "_head_only", False):
            return None
        try:
            with open(p, "rb") as f:
                while True:
                    buf = f.read(256 * 1024)
                    if not buf:
                        break
                    self.wfile.write(buf)
        except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
            self.close_connection = True      # 下载中断（关页面/断网）属正常，不再补发错误页
        return None

    def _drain(self, n, limit=1024 * 1024, timeout=1.0):
        """响应发出后，限时限量读掉残余 body，避免对端写一半被 RST、读不到响应。

        必须在 send() 之后调用：先回 413 再排空。预算 1MB / 1 秒封顶，
        绝不按声明的 Content-Length 排空，否则超大 body 就能把工作线程挂死。
        """
        left = min(int(n), limit)
        try:
            self.connection.settimeout(timeout)
            while left > 0:
                chunk = self.rfile.read(min(65536, left))
                if not chunk:
                    break
                left -= len(chunk)
        except Exception:
            pass

    def _body_limit(self):
        """按路由返回允许的请求体上限（在读取 body 之前判断）。

        原则：params() 会一次性把 body 读进内存，所以这里的数字就是「单请求
        最坏内存占用」。除分片端点外一律给很小的上限，大文件必须走分片上传。
        """
        path = urllib.parse.urlparse(self.path).path
        if path in ("/login", "/register"):
            return MAX_LOGIN_BODY
        if path.startswith("/upload/"):
            # begin/finish/abort 只有几个表单字段；chunk 是一片 4MB 的二进制
            return MAX_CHUNK_BODY if path == "/upload/chunk" else MAX_LOGIN_BODY
        if (path == "/create_problem" or path == "/admin/import_data"
                or path.endswith("/data/upload") or path.endswith("/attach/upload")):
            return MAX_DIRECT_UPLOAD
        return MAX_SMALL_BODY

    def _reject_too_large(self, n, limit=None):
        """请求体超过该路由上限：不回 500，也不把 body 读进内存，直接给可读页面。"""
        limit = int(limit or MAX_UPLOAD_BYTES)
        mb = n / (1024.0 * 1024.0)
        lim_mb = limit / (1024.0 * 1024.0)
        self.close_connection = True
        self.send(413, page("请求内容过大", (
            f'<div class="err"><b>请求内容过大</b>：本次 {mb:.1f} MB，'
            f'上限 {lim_mb:.1f} MB。</div>'
            '<div class="card"><p class="meta">大文件请用页面上传按钮（浏览器会自动分片上传，单片 4MB），'
            '不要一次性把整个文件塞进普通表单。'
            '如果是自建服务，可用环境变量 <code>HYWOJ_MAX_UPLOAD_MB</code> 调大「分片上传」的总大小上限，'
            '并把 nginx 的 <code>client_max_body_size</code> 设为不小于单片大小。</p>'
            '<p><a class="btn grey" href="javascript:history.back()">返回修改</a></p></div>'),
            self.current_user()),
            headers=[("Connection", "close")])
        try:
            self.wfile.flush()      # 先让对端读到 413，再排空残余 body
        except Exception:
            pass
        self._drain(n)
        raise RequestTooLarge()

    def params(self):
        ct = self.headers.get("Content-Type", "")
        if self.command == "POST":
            try:
                n = int(self.headers.get("Content-Length", 0) or 0)
            except (TypeError, ValueError):
                n = 0
            if n < 0:          # 非法负长度：不能落到 rfile.read(-1) 无界读取
                n = 0
            limit = self._body_limit()
            if n > limit:
                self._reject_too_large(n, limit)
        if self.command == "POST" and "multipart/form-data" in ct:
            body = self.rfile.read(n)
            m = re.search(r"boundary=(.+)", ct)
            boundary = m.group(1).strip('"').encode() if m else b""
            fields, files = {}, {}
            names = {}
            for part in body.split(b"--" + boundary):
                if b"Content-Disposition:" not in part or b"\r\n\r\n" not in part:
                    continue
                head, val = part.split(b"\r\n\r\n", 1)
                hm = re.search(rb'name="([^"]+)"', head)
                if not hm:
                    continue
                name = hm.group(1).decode("utf-8", errors="replace")
                if val.endswith(b"\r\n"):
                    val = val[:-2]
                if b"filename=" in head:
                    # 文件部分保留原始字节：几十 MB 的 zip 解码成 str 会白白多占一倍内存
                    files.setdefault(name, []).append(val)
                    fm = re.search(rb'filename="([^"]*)"', head)
                    if fm and name not in names:
                        names[name] = fm.group(1).decode("utf-8", errors="replace")
                else:
                    fields.setdefault(name, []).append(val.decode("utf-8", errors="replace"))
            self._multi = fields
            self._upload_files = files
            self._upload_names = names
            self._raw_body = b""
            return {k: v[0] for k, v in fields.items()}
        if self.command == "POST":
            body_bytes = self.rfile.read(n)
            self._raw_body = body_bytes
            # 只有表单编码才当文本解析；分片上传的二进制 body 保持原样给 _raw_body 用
            raw = body_bytes.decode("utf-8", errors="replace") if (
                (not ct) or "application/x-www-form-urlencoded" in ct) else ""
        else:
            raw = urllib.parse.urlparse(self.path).query
        self._multi = urllib.parse.parse_qs(raw, keep_blank_values=True)
        return {k: v[0] for k, v in self._multi.items()}

    def client_ip(self):
        """真实访客 IP。

        公网链路是 cloudflared → nginx(127.0.0.1) → OJ，nginx 已用 real_ip 还原并写入
        X-Real-IP；只有请求确实来自本机回环时才采信这些头，避免直连时伪造 IP。
        """
        addr = ""
        try:
            addr = self.client_address[0]
        except (IndexError, TypeError, AttributeError):
            pass
        if addr in ("127.0.0.1", "::1", "localhost"):
            for h in ("X-Real-IP", "CF-Connecting-IP", "X-Forwarded-For"):
                v = (self.headers.get(h) or "").strip()
                if v:
                    return v.split(",")[0].strip()[:64]
        return (addr or "")[:64]

    def current_user(self):
        cookie = self.headers.get("Cookie", "")
        token = ""
        for part in cookie.split(";"):
            if part.strip().startswith("oj_token="):
                token = part.strip().split("=", 1)[1]
        u = core.get_session(token)
        self._viewer = u  # 供 shown() 判断「非管理员显示封禁用户」
        return u

    def shown(self, row, name_key="username", uid_key="uid"):
        """署名显示（已 HTML 转义）：被封禁用户显示「封禁用户」；
        作弊者棕名 > 管理员紫名 > 咕值颜色。"""
        try:
            uid = row[uid_key]
        except (KeyError, IndexError, TypeError):
            uid = None
        try:
            name = row[name_key]
        except (KeyError, IndexError, TypeError):
            name = ""
        text = esc(core.display_name(uid, name, getattr(self, "_viewer", None)))
        if not uid or text == "封禁用户":
            return text
        cache = getattr(self, "_gz_cache", None)
        if cache is None:
            cache = self._gz_cache = {}
        if uid not in cache:
            cache[uid] = core.user_name_class(uid)
        cls = cache[uid]
        if not cls:
            return text
        tip = ' title="作弊者（已被处罚）"' if cls == "name-cheater" else ""
        return f'<span class="{cls}"{tip}>{text}</span>'

    def need_login(self, user):
        if not user:
            self.send(303, "", headers=[("Location", "/login")])
            return True
        return False

    def is_public(self):
        """是否来自公网穿透入口（nginx 注入专用头，外部无法伪造：8000 不对外）"""
        return PUBLIC_MODE and self.headers.get("X-Hywoj-Public") == "1"

    def _limit_error(self, user, tl_ms, mem_bytes, cases=0, total_ms=None):
        """普通用户编辑题目/测试点时的时限与空间上限（管理员不受限）。

        普通用户的限制是**整题总时限** ≤ 60s，不是单点 ≤ 60s —— 否则一道
        60 个点、每点 10s 的题也能保存，实际要跑 10 分钟。

        * `cases`：本题测试点数量。改题目级时限时，所有测试点会一起变，用
          `cases × tl_ms` 估算总时限；
        * `total_ms`：改单个测试点时，精确算出「其它点之和 + 新的这一点」。
        """
        if core.has_perm(user, "problem"):
            return ""
        if int(tl_ms) > 60000:
            return "单测试点时限不得超过 60s"
        if int(mem_bytes) > core.GB:
            return "空间限制不得超过 1GiB"
        try:
            n = int(cases or 0)
        except (TypeError, ValueError):
            n = 0
        if total_ms is None:
            total_ms = n * int(tl_ms) if n else 0
        try:
            total_ms = int(total_ms or 0)
        except (TypeError, ValueError):
            total_ms = 0
        if total_ms > 60000:
            hint = ("请把单点时限降到 %d ms 以内" % (60000 // n)) if n else "请减少测试点或降低单点时限"
            return ("本题测试点总时限合计 %d s，超过普通用户 60s 的上限；%s"
                    % ((total_ms + 999) // 1000, hint))
        return ""

    def _cookie_header(self, token, clear=False):
        """统一 Cookie 属性：HttpOnly + SameSite=Lax（HTTPS 时加 Secure）。

        必须带 Max-Age：不带过期时间的 Cookie 是「会话 Cookie」，浏览器一关就没了，
        哪怕数据库里 sessions 还有 30 天有效期，用户每次重开浏览器都要重新登录。
        这里与 create_session 的 30 天对齐。
        """
        if clear:
            return ("oj_token=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; "
                    "Path=/; HttpOnly; SameSite=Lax")
        secure = ""
        proto = (self.headers.get("X-Forwarded-Proto") or "").strip().lower()
        cf = (self.headers.get("CF-Visitor") or "").replace(" ", "")
        if proto == "https" or '"scheme":"https"' in cf:
            secure = "; Secure"
        return (f"oj_token={token}; Max-Age={SESSION_COOKIE_MAX_AGE}; "
                f"Path=/; HttpOnly; SameSite=Lax{secure}")

    def _safe_back(self, back, default):
        """只允许站内绝对路径，拒绝 //evil.example 这类协议相对 URL。"""
        back = (back or "").strip()
        if not back.startswith("/") or back.startswith("//") or "\\" in back:
            return default
        return back

    def _ip_blocked_here(self, path, method="GET"):
        """IP 被封时的访问闸门。

        规则（用户要求）：
          * 未登录：只能看首页与登录页（不能注册、不能浏览其它页面、不能提交）。
          * 已登录：管理员（UID 1、高级管理或拥有任一管理权限）直接放行；普通用户仍然只能看首页。
        静态资源一律放行，否则首页样式都会挂。
        """
        ip = self.client_ip()
        if not core.ip_banned(ip):
            return False
        if path.startswith("/static/"):
            return False
        user = self.current_user()
        if user and (int(user.get("uid") or 0) == 1 or core.has_any_perm(user)
                     or core.is_senior(user)):
            return False
        allowed_get = {"", "/", "/login", "/logout"}
        allowed_post = {"/login", "/logout"}
        if method == "GET":
            return path not in allowed_get
        return path not in allowed_post

    def _ip_blocked_page(self):
        return self.send(403, page("访问受限",
            '<div class="card"><h1>访问受限</h1>'
            f'<p>你的 IP（<code>{esc(self.client_ip())}</code>）已被本站封禁，'
            '当前只能浏览首页或登录。</p>'
            '<p class="meta">如有异议，请通过其它网络访问并提交申诉。</p>'
            '<p><a class="btn" href="/">返回首页</a> '
            '<a class="btn grey" href="/login">登录</a></p></div>', None))

    def _rate_limited(self, path):
        """同一 IP 超过限流阈值时返回 True。

        静态资源（一次正常页面加载会并发抓十几个文件）和 /healthz 不计入，
        避免误伤正常浏览与监控；其余 GET/POST/HEAD 共用同一个令牌桶。
        """
        srv = getattr(self, "server", None)
        lim = getattr(srv, "rate_limiter", None)
        if lim is None:
            return False
        if path.startswith("/static/") or path in ("/healthz", "/health"):
            return False
        # 分片上传是「一个文件 = 很多个小请求」，大文件在快网络上很容易超过 10 次/秒；
        # 这里按协议整体放行，仍然受单片 4MB 与总大小上限约束。
        if path.startswith("/upload/"):
            return False
        return not lim.allow(self.client_ip() or "?")

    def _rate_limited_page(self):
        return self.send(429, "请求过于频繁：每个 IP 每秒最多 10 个请求，请稍后再试。\n",
                         "text/plain; charset=utf-8",
                         headers=[("Retry-After", "1"), ("Cache-Control", "no-store")])

    def _health(self):
        """健康检查：不碰数据库、不触发 Rating 结算，只证明进程还能接请求。

        给 systemd timer / 外部监控用；也可以用 curl -fsS http://127.0.0.1:8000/healthz
        判断站点是否已经恢复。响应刻意保持极小，避免健康检查本身成为负担。
        """
        return self.send(200, "ok\n", "text/plain; charset=utf-8",
                         headers=[("Cache-Control", "no-store")])

    def do_GET(self):
        import traceback
        path = urllib.parse.urlparse(self.path).path
        if path in ("/healthz", "/health"):
            return self._health()
        if self._rate_limited(path):
            return self._rate_limited_page()
        if core.IMPORT_FLAG.is_set():
            # 数据导入进行中：数据库/目录可能正被整体换掉，只放行进度查询与静态资源
            if path == "/admin/import_status":
                return self._json(import_job_snapshot(self._qget("job")))
            if not path.startswith("/static/"):
                return self._import_wait_page()
        if not path.startswith("/static/"):
            _auto_rating_tick()
        if self._ip_blocked_here(path, "GET"):
            return self._ip_blocked_page()
        try:
            self.route_get(path)
        except ValueError as e:
            # URL 里的编号参数被塞了非数字（典型：?problem_id=1 OR 1=1）
            traceback.print_exc()
            return self.send(400, page("参数错误",
                f'<div class="card"><h1>参数格式不正确</h1>'
                f'<p class="meta">{esc(e)}</p>'
                f'<p><a class="btn grey sm" href="/">返回首页</a></p></div>', None))
        except Exception as e:
            traceback.print_exc()
            self.send(500, page("错误", f'<div class="card"><h1>服务器错误</h1><pre>{esc(e)}</pre></div>'))

    def do_POST(self):
        import traceback
        path = urllib.parse.urlparse(self.path).path
        if self._rate_limited(path):
            return self._rate_limited_page()
        if core.IMPORT_FLAG.is_set():
            return self._import_wait_page()      # 导入期间不接受任何写操作
        _auto_rating_tick()
        if self._ip_blocked_here(path, "POST"):
            return self._ip_blocked_page()
        # CSRF 纵深防御：浏览器跨站 POST 会带 Origin；与本站 Host 不一致直接拒绝。
        # 配合 Cookie 的 SameSite=Lax，跨站表单无法携带登录态。
        origin = (self.headers.get("Origin") or "").strip()
        if origin:
            try:
                origin_netloc = urllib.parse.urlparse(origin).netloc.lower()
            except ValueError:
                origin_netloc = ""
            host = (self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "")
            host = host.split(",")[0].strip().lower()
            if not origin_netloc or not host or origin_netloc != host:
                return self.send(403, "跨站请求被拒绝", "text/plain; charset=utf-8")
        try:
            self.route_post(path)
        except RequestTooLarge:
            return                      # 已经在 params() 里回过 413 页面，不必再写一次
        except ValueError as e:
            # 表单里的编号/时限等字段被塞了非数字（典型：problem_id=1 OR 1=1）
            traceback.print_exc()
            return self.send(400, page("参数错误",
                f'<div class="card"><h1>参数格式不正确</h1>'
                f'<p class="meta">{esc(e)}</p>'
                f'<p><a class="btn grey sm" href="/">返回首页</a></p></div>'))
        except Exception as e:
            traceback.print_exc()
            self.send(500, page("错误", f'<div class="card"><h1>服务器错误</h1><pre>{esc(e)}</pre></div>'))

    def do_HEAD(self):
        """健康检查/探测：走与 GET 相同的路由，但只返回响应头。"""
        import traceback
        self._head_only = True
        path = urllib.parse.urlparse(self.path).path
        if self._rate_limited(path):
            return self._rate_limited_page()
        try:
            self.route_get(path)
        except Exception:
            traceback.print_exc()
            self.send(500, "")

