import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { BASE, RUN_DIR, ALLOW_UNSANDBOXED, SANDBOX_LOG } from './config.js';
import { nowStr } from './util.js';

// Optional persistence hook for anomaly records. The main server registers the
// SQLite writer (judge.js), while the standalone judge node runs without a DB.
let anomalySink = null;
export function setAnomalySink(fn) { anomalySink = typeof fn === 'function' ? fn : null; }

function which(cmd) {
  try {
    const r = spawn('where', [cmd], { windowsHide: true });
    let out = '';
    r.stdout.on('data', d => { out += d; });
    return out.trim() ? out.trim().split(/\r?\n/)[0] : null;
  } catch { return null; }
}

export const IS_LINUX = process.platform === 'linux';
const BWRAP_CANDIDATES = ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'];
export const BWRAP = IS_LINUX ? BWRAP_CANDIDATES.find(p => fs.existsSync(p)) || null : null;
export const RUNNER = fs.existsSync(path.join(BASE, 'toolchain', 'ojruns')) ? path.join(BASE, 'toolchain', 'ojruns') : null;
export const ENABLED = !!BWRAP;

export function sandboxInfo() {
  return {
    backend: ENABLED ? 'bubblewrap' : 'none',
    enabled: ENABLED,
    bwrap: BWRAP || '',
    runner: RUNNER || '',
    unsandboxedAllowed: ALLOW_UNSANDBOXED || !IS_LINUX,
    platform: process.platform,
  };
}

// bwrap --size accepts a plain byte count only; suffixes such as "16m" are
// rejected with "--size takes a non-zero number of bytes".
const SHM_SIZE = String(16 * 1024 * 1024);
const TMPFS_SIZE = String(256 * 1024 * 1024);
const RO_PATHS = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/lib32', '/libx32', '/opt', '/etc/alternatives'];
const BOX = '/box';
// 工具链（ojruns / ++g）在工作目录之外，必须只读挂进容器并改写路径，
// 否则 guard=true 时 bwrap 内 execvp 找不到 ojruns。
const EXTRA_RO = RUNNER ? [[path.dirname(RUNNER), '/hywoj-toolchain']] : [];

export function bwrapArgs(workdir, writable, token, extraEnv = {}) {
  const args = [
    '--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
    '--proc', '/proc', '--dev', '/dev',
    '--size', SHM_SIZE, '--tmpfs', '/dev/shm',
    '--size', TMPFS_SIZE, '--tmpfs', '/tmp',
  ];
  for (const p of RO_PATHS) args.push('--ro-bind-try', p, p);
  for (const [host, box] of EXTRA_RO) args.push('--ro-bind-try', host, box);
  const pathEnv = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin', ...EXTRA_RO.map(([, box]) => box)].join(':');
  for (const [k, v] of Object.entries({
    PATH: pathEnv, HOME: '/tmp', TMPDIR: '/tmp', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8',
    PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1', ONLINE_JUDGE: 'hywoj', ...extraEnv,
  })) args.push('--setenv', k, String(v));
  if (token) args.push('--setenv', 'HYWOJ_JOB', token);
  args.push(writable ? '--bind' : '--ro-bind', workdir, BOX, '--chdir', BOX, '--remount-ro', '/');
  return args;
}

function boxPath(p, workdir) {
  const s = String(p);
  if (!s.startsWith('/')) return s;
  const abs = path.resolve(s);
  const rel = path.relative(workdir, abs);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) return `${BOX}/${rel.replace(/\\/g, '/')}`;
  for (const [host, box] of EXTRA_RO) {
    if (abs === host) return box;
    if (abs.startsWith(host + path.sep)) return box + abs.slice(host.length).replace(/\\/g, '/');
  }
  return s;
}

// 由容器内的 ojruns 设置 rlimit（不再用 preexec_fn）；RLIMIT_CPU 只作兜底，
// 真正的 TLE 由上层按 CPU 时间判定，wall 超时由 sandbox.run 的定时器兜住。
function runnerEnv({ timeout = 10, memBytes = 0 } = {}) {
  const env = {
    HYWOJ_RL_CPU: String(Math.max(2, Math.ceil(Number(timeout) || 0) + 2)),
    HYWOJ_RL_NPROC: '256',
    HYWOJ_RL_FSIZE_MB: String(Math.max(1, TMPFS_SIZE / (1024 * 1024))),
  };
  let mem = Number(memBytes) || 0;
  if (mem > 0) {
    mem = Math.max(64 * 1024 * 1024, Math.min(mem, 4 * 1024 * 1024 * 1024));
    const asMb = (mem + Math.max(64 * 1024 * 1024, mem / 4)) / (1024 * 1024);
    env.HYWOJ_RL_AS_MB = String(Math.min(4096, Math.round(asMb)));
  }
  return env;
}

// 不经 shell 时 bwrap 会用 execvp 按 PATH 找可执行文件；但走 ojruns 时
// ojruns 用的是 execv，必须先把 python3 这类裸命令名解析成绝对路径。
function resolveExe(p) {
  const s = String(p);
  if (!s || s.includes('/') || process.platform !== 'linux') return s;
  for (const dir of ['/usr/local/bin', '/usr/bin', '/bin', '/usr/local/sbin', '/usr/sbin', '/sbin']) {
    const full = path.join(dir, s);
    try { if (fs.statSync(full).isFile()) { fs.accessSync(full, fs.constants.X_OK); return full; } } catch { /* try next */ }
  }
  return s;
}

export function wrap(cmd, workdir, { writable = false, token = '', guard = false, extraEnv = {} } = {}) {
  if (!ENABLED) return cmd.map(String);
  let argv = cmd.map((x, i) => boxPath(i === 0 ? resolveExe(x) : x, workdir));
  if (guard && RUNNER) argv = [boxPath(RUNNER, workdir), ...argv];
  return [BWRAP, ...bwrapArgs(workdir, writable, token, extraEnv), '--', ...argv];
}

function readProc(pid, file) {
  try { return fs.readFileSync(`/proc/${pid}/${file}`, 'utf8'); } catch { return ''; }
}

function procPeakKb(pid) {
  const s = readProc(pid, 'status');
  const m = s.match(/^VmHWM:\s+(\d+)\s+kB/m);
  return m ? Number(m[1]) : 0;
}

function procCpuMs(pid) {
  const s = readProc(pid, 'stat');
  if (!s) return 0;
  const parts = s.slice(s.lastIndexOf(')') + 2).split(/\s+/);
  const utime = Number(parts[11]) || 0; const stime = Number(parts[12]) || 0;
  return Math.round((utime + stime) * 10); // Linux clock ticks are typically 10ms
}

function findDescendants(rootPid) {
  const pids = [rootPid];
  const stat = fs.existsSync('/proc') ? fs.readdirSync('/proc').filter(x => /^\d+$/.test(x)) : [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of stat) {
      if (pids.includes(Number(p))) continue;
      const s = readProc(p, 'stat');
      const pos = s.lastIndexOf(')');
      if (pos < 0) continue;
      const ppid = Number(s.slice(pos + 2).split(/\s+/)[1]);
      if (pids.includes(ppid)) { pids.push(Number(p)); changed = true; }
    }
  }
  return pids;
}

function killTree(pid, signal = 'SIGKILL') {
  if (!pid) return;
  for (const p of findDescendants(pid)) {
    try { process.kill(p, signal); } catch { /* ignore */ }
  }
}

export function run(cmd, options = {}) {
  const {
    workdir, stdinData = '', timeout = 10, memBytes = 0, token = '',
    writable = false, guard = false, extraEnv = {}, maxOutput = 128 * 1024 * 1024,
  } = options;
  const mergedEnv = guard && RUNNER ? { ...runnerEnv({ timeout, memBytes }), ...extraEnv } : extraEnv;
  const argv = wrap(cmd, workdir, { writable, token, guard, extraEnv: mergedEnv });
  const start = Date.now();
  const result = {
    returncode: -1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0),
    elapsed: 0, cpu_ms: 0, memory_peak: 0, memory_exceeded: false,
    anomalies: [], truncated: false, error: '',
  };
  return new Promise(resolve => {
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: workdir, windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: IS_LINUX,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
      });
    } catch (e) {
      result.error = String(e);
      resolve(result);
      return;
    }
    let outLen = 0, errLen = 0;
    child.stdout.on('data', d => {
      outLen += d.length;
      if (outLen <= maxOutput) result.stdout = Buffer.concat([result.stdout, d]);
      else result.truncated = true;
    });
    child.stderr.on('data', d => {
      errLen += d.length;
      if (errLen <= 1024 * 1024) result.stderr = Buffer.concat([result.stderr, d]);
    });
    let done = false;
    let timer = null; let sampler = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (sampler) clearInterval(sampler);
      if (!ENABLED && IS_LINUX && child.pid) {
        try { process.kill(child.pid, 'SIGKILL'); } catch { /* ignore */ }
      }
      result.elapsed = Date.now() - start;
      resolve(result);
    };
    timer = setTimeout(() => {
      result.anomalies.push({ kind: 'timeout', detail: `运行超过 ${timeout}s` });
      killTree(child.pid);
      finish();
    }, Math.max(100, timeout * 1000));
    if (IS_LINUX && child.pid) {
      sampler = setInterval(() => {
        const pids = findDescendants(child.pid);
        let peak = 0; let cpu = 0;
        for (const pid of pids) { peak = Math.max(peak, procPeakKb(pid)); cpu += procCpuMs(pid); }
        result.memory_peak = Math.max(result.memory_peak, peak * 1024);
        result.cpu_ms = Math.max(result.cpu_ms, cpu);
        if (memBytes > 0 && peak * 1024 >= memBytes) {
          result.memory_exceeded = true;
          killTree(child.pid);
          finish();
        }
      }, 8);
      sampler.unref?.();
    }
    child.on('error', e => { result.error = String(e); finish(); });
    child.on('close', code => { result.returncode = code ?? -1; finish(); });
    // 子进程可能提前退出或超时被杀，此时继续写入大输入会触发 EPIPE；
    // 必须监听 stdin 的 error，否则未处理的 error 事件会使整个服务进程崩溃。
    child.stdin.on('error', () => { /* ignore broken pipe */ });
    try { child.stdin.write(String(stdinData)); child.stdin.end(); } catch { /* ignore */ }
  });
}

// 交互题：同时运行两个沙箱进程（交互器 checker 与选手程序），通过管道双向连接：
//   a.stdout -> b.stdin（交互器发给选手的输入）
//   b.stdout -> a.stdin（选手发给交互器的输出）
// 两个进程使用各自独立的 workdir（选手侧只挂载可执行文件，看不到测试点输入文件）。
// a/b 参数：{ cmd, options: { workdir, writable?, token?, guard?, extraEnv?, memBytes? } }。
// 返回 { a, b, elapsed, wall, timedOut, flowExceeded, error }，a/b 各含
// { returncode, stderr, cpu_ms, memory_peak, memory_exceeded, error, exitAt, killed, closed }。
export function runInteractive(a, b, options = {}) {
  const {
    timeout = 10, maxFlow = 256 * 1024 * 1024, maxErr = 1024 * 1024,
  } = options;
  const start = Date.now();
  const sides = [a, b].map(side => {
    const o = side.options || {};
    const memBytes = Number(o.memBytes) || 0;
    const mergedEnv = o.guard && RUNNER ? { ...runnerEnv({ timeout, memBytes }), ...(o.extraEnv || {}) } : (o.extraEnv || {});
    const argv = wrap(side.cmd, o.workdir, {
      writable: !!o.writable, token: String(o.token || ''), guard: !!o.guard, extraEnv: mergedEnv,
    });
    return {
      argv, workdir: o.workdir, memBytes, child: null, pid: 0,
      res: {
        returncode: -1, stderr: Buffer.alloc(0), cpu_ms: 0, memory_peak: 0,
        memory_exceeded: false, error: '', exitAt: 0, killed: false, closed: false,
      },
    };
  });
  const [sa, sb] = sides;
  const result = {
    a: sa.res, b: sb.res, elapsed: 0, wall: 0, timedOut: false, flowExceeded: false, error: '',
  };
  return new Promise(resolve => {
    let done = false;
    let timer = null; let sampler = null; let graceTimer = null;
    let flow = 0;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (sampler) clearInterval(sampler);
      if (graceTimer) clearTimeout(graceTimer);
      result.elapsed = Date.now() - start;
      result.wall = result.elapsed;
      resolve(result);
    };
    const killSide = s => {
      if (!s || !s.pid || s.res.closed) return;
      s.res.killed = true;
      try { killTree(s.pid); } catch { /* ignore */ }
    };
    const killAll = () => { killSide(sa); killSide(sb); };
    const onExit = idx => {
      const s = sides[idx];
      if (s.res.closed) return;
      s.res.closed = true;
      s.res.exitAt = Date.now();
      const other = sides[1 - idx];
      if (other.child?.stdin && !other.child.stdin.writableEnded) {
        try { other.child.stdin.end(); } catch { /* ignore */ }
      }
      if (graceTimer) clearTimeout(graceTimer);
      if (idx === 0) {
        // 交互器已给出结论：选手即使忽略 EOF 也不应拖到整体超时，短暂等待后强制结束。
        graceTimer = setTimeout(() => { killSide(sb); finish(); }, 400);
      } else {
        // 选手已退出（正常或崩溃）：等待交互器读到 EOF 给出结论。
        graceTimer = setTimeout(() => { killSide(sa); finish(); }, 1000);
      }
      if (graceTimer.unref) graceTimer.unref();
      if (sa.res.closed && sb.res.closed) finish();
    };
    try {
      for (let i = 0; i < 2; i++) {
        const s = sides[i];
        const child = spawn(s.argv[0], s.argv.slice(1), {
          cwd: s.workdir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
          detached: IS_LINUX,
          env: { ...process.env, PYTHONUNBUFFERED: '1' },
        });
        s.child = child; s.pid = child.pid || 0;
        child.on('error', e => {
          s.res.error = String(e);
          if (!s.res.closed) { s.res.closed = true; s.res.exitAt = Date.now(); }
          killSide(sides[1 - i]);
          finish();
        });
        child.on('close', code => { s.res.returncode = code ?? -1; onExit(i); });
        child.stdin.on('error', () => { /* broken pipe */ });
        child.stderr.on('data', d => {
          if (s.res.stderr.length < maxErr) s.res.stderr = Buffer.concat([s.res.stderr, d]);
        });
      }
    } catch (e) {
      result.error = String(e);
      killAll();
      finish();
      return;
    }
    // 双向管道：任一侧关闭时 pipe 会自动结束对侧 stdin。
    for (const [srcIdx, dstIdx] of [[0, 1], [1, 0]]) {
      const src = sides[srcIdx].child.stdout;
      const dst = sides[dstIdx].child.stdin;
      src.on('error', () => {});
      dst.on('error', () => {});
      src.on('data', d => {
        flow += d.length;
        if (flow > maxFlow) {
          result.flowExceeded = true;
          killAll();
          finish();
        }
      });
      src.pipe(dst);
    }
    timer = setTimeout(() => {
      result.timedOut = true;
      killAll();
      finish();
    }, Math.max(100, timeout * 1000));
    if (timer.unref) timer.unref();
    if (IS_LINUX) {
      sampler = setInterval(() => {
        for (const s of sides) {
          if (!s.pid || s.res.closed) continue;
          const pids = findDescendants(s.pid);
          let peak = 0; let cpu = 0;
          for (const pid of pids) { peak = Math.max(peak, procPeakKb(pid)); cpu += procCpuMs(pid); }
          s.res.memory_peak = Math.max(s.res.memory_peak, peak * 1024);
          s.res.cpu_ms = Math.max(s.res.cpu_ms, cpu);
          if (s.memBytes > 0 && peak * 1024 >= s.memBytes) {
            s.res.memory_exceeded = true;
            killAll();
            finish();
            return;
          }
        }
      }, 8);
      if (sampler.unref) sampler.unref();
    }
  });
}

export function logAnomaly(kind, job = {}, phase = 'run', detail = '', extra = {}) {
  const rec = { kind, phase, detail, sid: job.sid || 0, uid: job.uid || 0, username: job.username || '', lang: job.lang || '', ...extra };
  resultLog.push(rec);
  if (anomalySink) { try { anomalySink(rec); } catch { /* ignore */ } }
}

const resultLog = [];
export function anomalies(limit = 20) {
  try {
    if (!fs.existsSync(SANDBOX_LOG)) return resultLog.slice(-limit).reverse();
    return fs.readFileSync(SANDBOX_LOG, 'utf8').trim().split('\n').filter(Boolean).slice(-limit).map(l => {
      try { return JSON.parse(l); } catch { return { text: l }; }
    }).reverse();
  } catch { return []; }
}

export function sessionEnd(job, workdir, thresholdMs = 200) {
  const start = Date.now();
  const lingering = [];
  if (IS_LINUX && job?.sid) {
    const flag = path.join(RUN_DIR, `sandbox_${job.sid}`);
    if (fs.existsSync(flag)) lingering.push(flag);
  }
  return { anomalies: lingering.map(x => ({ kind: 'leftover', detail: x })), ms: Date.now() - start };
}

export function selftest() {
  const checks = [];
  checks.push({ name: 'Node.js', ok: true, detail: process.version });
  checks.push({ name: 'bubblewrap', ok: ENABLED, detail: BWRAP || '未安装（Linux 上 apt install bubblewrap）' });
  checks.push({ name: 'ojruns', ok: !!RUNNER, detail: RUNNER || '未编译（toolchain/build_cqq.sh）' });
  return checks;
}

// 真实沙箱探针：在 bubblewrap 内启动 guard 运行一次 /bin/true（会先经 ojruns），
// 验证工具链目录确实被挂载且可执行（例如节点代码放在 /root 下时非特权挂载失败）。
export async function probeSandbox(timeout = 1.5) {
  if (!ENABLED) return { ok: false, detail: '未检测到 bubblewrap' };
  if (!RUNNER) return { ok: false, detail: '未找到 toolchain/ojruns' };
  const tmp = path.join(RUN_DIR, `health_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  try {
    fs.mkdirSync(tmp, { recursive: true });
    const r = await run(['/bin/true'], { workdir: tmp, guard: true, timeout });
    const err = String(r.error || Buffer.from(r.stderr || '').toString('utf8')).trim();
    if (r.returncode !== 0 || err || r.anomalies.some(a => a.kind !== 'timeout')) {
      return { ok: false, detail: (err || `退出码 ${r.returncode}`).slice(0, 300) };
    }
    return { ok: true, detail: 'bwrap + ojruns 正常' };
  } catch (e) {
    return { ok: false, detail: String(e && e.message ? e.message : e).slice(0, 300) };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

export function sandboxReject(anomaliesList) {
  const first = anomaliesList?.[0] || { kind: 'unknown', detail: '' };
  return {
    status: 'RE', score: 0, runtime: 0,
    detail: `沙箱异常：${first.kind} ${first.detail || ''}`.trim(),
  };
}
