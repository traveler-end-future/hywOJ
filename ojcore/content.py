# -*- coding: utf-8 -*-
"""hywOJ 核心子模块：内容：Markdown/高亮、讨论区、专栏题解、工单、题单、练习统计。

由原 oj_core.py 按功能拆分；对外接口由 oj_core.py 统一再导出，行为不变。
"""
from .common import *
from .common import _now_str, _uval, _norm_text, _MENTION_RE
from .users import mute_user, unmute_user

# ---------- Markdown 渲染（洛谷风格）----------
def _esc(s):
    return (s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;"))


def _safe_url(u):
    """只允许 http/https/mailto/相对链接，挡掉 javascript: / data: 之类的 XSS 载体。"""
    u = (u or "").strip()
    probe = re.sub(r"[\s\x00-\x1f]", "", u).lower()
    if probe.startswith(("javascript:", "vbscript:", "data:", "file:")):
        return "#"
    return u


def _link_html(text, url):
    return ('<a href="%s" rel="nofollow noopener" target="_blank">%s</a>'
            % (_safe_url(url), text))


# Markdown 内联图片：允许 http/https/相对路径，以及栅格图的 base64 data URI。
# 不允许 svg+xml（可内嵌脚本）、javascript/data 非图片等 XSS 载体；单张上限按 data URI 字符数算。
MAX_MD_IMAGE_CHARS = 2_000_000
_MD_IMG_DATA_RE = re.compile(
    r"^data:image/(?:png|jpe?g|gif|webp);base64,([A-Za-z0-9+/=]+)$", re.I)


def _safe_img_url(u):
    """给 Markdown 图片用的 URL 白名单；不安全就返回空串。"""
    u = (u or "").strip()
    probe = re.sub(r"[\s\x00-\x1f]", "", u).lower()
    if probe.startswith(("javascript:", "vbscript:", "file:")):
        return ""
    if probe.startswith("data:"):
        m = _MD_IMG_DATA_RE.match(re.sub(r"\s", "", u))
        if not m or len(m.group(1)) > MAX_MD_IMAGE_CHARS:
            return ""
        return u
    safe = _safe_url(u)
    return "" if safe == "#" and u != "#" else safe


def _img_html(alt, url):
    u = (url or "").strip()
    if u.lower().startswith("data:image/") and len(u) > MAX_MD_IMAGE_CHARS:
        return '<span class="md-img-blocked">[图片过大，已省略]</span>'
    src = _safe_img_url(u)
    if not src:
        return '<span class="md-img-blocked">[图片已屏蔽]</span>'
    return ('<img class="md-img" src="%s" alt="%s" loading="lazy">'
            % (src, alt))


def _inline_md(s, mention=None):
    """行内格式：先整体 HTML 转义（公式也不例外），再做 Markdown 替换。

    实现上用「占位符」把行内代码与公式先藏起来，再处理加粗/斜体/链接，最后还原：
      * 公式里的 `<` `&` 不会变成标签（防 XSS）；
      * `**$x^2$**`、`**$$\\frac{a}{b}$$**`、`` `$x$` `` 这些嵌套都不会被拆坏。
    传入 mention(name) 时，正文里的 @用户名 会替换成该回调返回的 HTML（颜色 + 主页链接）。
    """
    p = _esc(s)
    slots = []

    def _stash(html):
        slots.append(html)
        return "\x00%d\x00" % (len(slots) - 1)

    # 1) 行内代码先占位：里面不解析 Markdown，也不解析公式
    p = re.sub(r"`([^`\n]+)`", lambda m: _stash("<code>%s</code>" % m.group(1)), p)
    # 2) 公式占位：$$...$$ 必须优先于 $...$，否则会只吃掉中间一半、两侧留下孤立的 $
    p = re.sub(r"\$\$(.+?)\$\$",
               lambda m: _stash('<span class="math-inline math-display">$$%s$$</span>' % m.group(1)), p)
    p = re.sub(r"\$([^$\n]+?)\$",
               lambda m: _stash('<span class="math-inline">$%s$</span>' % m.group(1)), p)
    # 3) 普通 Markdown
    p = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", p)
    p = re.sub(r"~~(.+?)~~", r"<del>\1</del>", p)
    p = re.sub(r"(?<![\w*])\*([^*\n]+?)\*(?![\w*])", r"<em>\1</em>", p)
    # 图片必须在链接之前处理：![alt](url) 否则会被拆成「!」+ 普通链接
    p = re.sub(r"!\[([^\]\n]*)\]\(([^)\s]+)\)",
               lambda m: _stash(_img_html(m.group(1), m.group(2))), p)
    p = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)",
               lambda m: _stash(_link_html(m.group(1), m.group(2))), p)
    # 3.5) @用户名：链接与图片已占位，因此不会误伤链接地址/图片说明里的 @
    if mention:
        def _mention_sub(m):
            html = mention(m.group(1))
            if not html:
                return m.group(0)
            return _stash("@" + html)
        p = _MENTION_RE.sub(_mention_sub, p)
    # 4) 还原占位符
    for _ in range(3):        # 允许公式里再套行内代码之类的一层套一层
        p = re.sub(r"\x00(\d+)\x00", lambda m: slots[int(m.group(1))], p)
    return p




# ---------- cqq / C 系代码块高亮（复刻半屏 IDE 的 material-darker 配色）----------
# 在 Markdown 里写 ```cqq / ```cpp 等，渲染为带行号、语言标签和复制按钮的高亮代码框，
# 配色与 token 分类对齐站内 CodeMirror(material-darker) 主题。
CODE_LANGS = {
    "cqq": "++C (cqq)", "plusc": "++C (cqq)", "++c": "++C (cqq)",
    "cpp": "C++", "cpp14": "C++14", "c++": "C++", "cc": "C++",
    "c": "C", "h": "C/C++ Header", "hpp": "C++ Header",
    "python": "Python", "python3": "Python 3", "py": "Python",
    "py3": "Python 3", "python2": "Python 2",
}

# 有专用词法高亮器的语言族
PY_LANGS = {"python", "python3", "py", "py3", "python2"}
C_LANGS = set(CODE_LANGS) - PY_LANGS
# 纯文本类标注不走 IDE 风格代码框（样例输出、说明文字等保持普通 <pre>）
PLAIN_CODE_LANGS = {"text", "txt", "plain", "plaintext", "output", "console",
                    "none", "md", "markdown"}

_C_KW = set("""alignas alignof and and_eq asm auto bitand bitor break case catch
class compl concept const consteval constexpr constinit const_cast continue co_await
co_return co_yield decltype default delete do dynamic_cast else enum explicit export
extern for friend goto if inline mutable namespace new noexcept not not_eq operator
or or_eq private protected public register reinterpret_cast requires return static
static_assert static_cast struct switch template this thread_local throw try typedef
typeid typename union using virtual volatile while xor xor_eq""".split())

_C_TYPE = set("""bool char char8_t char16_t char32_t double float int long short signed
unsigned void wchar_t size_t ptrdiff_t nullptr_t string wstring string_view vector
array deque list queue stack map set unordered_map unordered_set pair tuple bitset
optional variant function shared_ptr unique_ptr weak_ptr complex initializer_list""".split())

_C_ATOM = {"true", "false", "nullptr", "NULL", "EOF", "INF", "NAN"}
_C_BUILTIN = set("""std cin cout cerr clog endl printf scanf sprintf fprintf puts gets
fgets fopen fclose malloc free memset memcpy strlen strcmp strcpy ios tie max min abs
swap sort lower_bound upper_bound sqrt pow floor ceil exit assert clock rand srand""".split())


def _hl_span(cls, text):
    if not text:
        return ""
    e = _esc(text)
    return f'<span class="{cls}">{e}</span>' if cls else e


def _hl_c_line(line, in_block):
    """高亮一行 C 系代码，返回 (html, 是否仍在块注释中)。"""
    out = []
    pos, n = 0, len(line)
    if in_block:
        end = line.find("*/")
        if end == -1:
            return _hl_span("cm-comment", line), True
        out.append(_hl_span("cm-comment", line[:end + 2]))
        pos = end + 2
    # 行首预处理指令整行 meta 色（放在注释续行处理之后）
    if not line[:pos].strip():
        m0 = re.match(r"^([ \t]*)(#[^\n]*)$", line[pos:])
        if m0:
            out.append(_esc(m0.group(1)))
            out.append(_hl_span("cm-meta", m0.group(2)))
            return "".join(out), False
    while pos < n:
        c = line[pos]
        rest = line[pos:]
        if rest.startswith("/*"):
            end = line.find("*/", pos + 2)
            if end == -1:
                out.append(_hl_span("cm-comment", line[pos:]))
                return "".join(out), True
            out.append(_hl_span("cm-comment", line[pos:end + 2]))
            pos = end + 2
            continue
        if rest.startswith("//"):
            out.append(_hl_span("cm-comment", line[pos:]))
            pos = n
            continue
        if c in ('"', "'"):
            q, j = c, pos + 1
            while j < n:
                if line[j] == "\\":
                    j += 2
                    continue
                if line[j] == q:
                    j += 1
                    break
                j += 1
            out.append(_hl_span("cm-string", line[pos:j]))
            pos = j
            continue
        if c.isdigit():
            mm = re.match(r"0[xX][0-9a-fA-F]+[uUlL]*|\d+\.?\d*(?:[eE][+-]?\d+)?[uUlLfF]*", rest)
            if mm:
                out.append(_hl_span("cm-number", mm.group(0)))
                pos += len(mm.group(0))
                continue
        mm = re.match(r"[A-Za-z_]\w*", rest)
        if mm:
            w = mm.group(0)
            after = line[pos + len(w):]
            if w in _C_KW:
                cls = "cm-keyword"
            elif w in _C_ATOM:
                cls = "cm-atom"
            elif w in _C_TYPE:
                cls = "cm-type"
            elif w in _C_BUILTIN:
                cls = "cm-builtin"
            elif re.match(r"\s*\(", after):
                cls = "cm-def"
            else:
                cls = ""
            out.append(_hl_span(cls, w))
            pos += len(w)
            continue
        if c in "+-*/%=!<>&|^~?:":
            out.append(_hl_span("cm-operator", c))
            pos += 1
            continue
        out.append(_esc(c))
        pos += 1
    return "".join(out), False


# ---------- Python 词法高亮（同样复用 material-darker token 配色）----------
_PY_KW = set("""and as assert async await break class continue def del elif else except
finally for from global if import in is lambda nonlocal not or pass raise return try
while with yield match case""".split())

_PY_ATOM = {"True", "False", "None", "self", "cls", "NotImplemented", "Ellipsis"}

_PY_BUILTIN = set("""print input len range int str float list dict set tuple bool bytes
bytearray complex frozenset sum max min abs sorted map filter enumerate zip open type
isinstance issubclass super round any all chr ord pow divmod reversed slice format repr
hash id iter next vars dir getattr setattr hasattr delattr callable bin hex oct
staticmethod classmethod property object memoryview breakpoint eval exec compile
globals locals help ascii __import__""".split())

_PY_MODULE = set("""sys os math re itertools collections functools heapq bisect random
string datetime time json numpy pandas typing argparse pathlib decimal fractions
statistics operator copy io queue threading subprocess pickle csv hashlib""".split())

_PY_STR_RE = re.compile(r"(?i)(?:[rubf]{1,2})?(\"\"\"|'''|\"|')")
_PY_NUM_RE = re.compile(
    r"0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|"
    r"(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?[jJ]?")
_PY_ID_RE = re.compile(r"[A-Za-z_]\w*")
_PY_DEC_RE = re.compile(r"@[A-Za-z_][\w.]*")


def _hl_py_line(line, triple):
    """高亮一行 Python 代码，返回 (html, 三引号字符串状态)。"""
    out = []
    pos, n = 0, len(line)
    # 续行三引号字符串（docstring / 多行字符串）
    if triple:
        end = line.find(triple)
        if end == -1:
            return _hl_span("cm-string", line), triple
        out.append(_hl_span("cm-string", line[:end + 3]))
        pos = end + 3
    while pos < n:
        c = line[pos]
        rest = line[pos:]
        if c == "#":
            out.append(_hl_span("cm-comment", line[pos:]))
            pos = n
            continue
        if c == "@":
            m = _PY_DEC_RE.match(rest)
            if m:
                out.append(_hl_span("cm-meta", m.group(0)))
                pos += len(m.group(0))
                continue
        m = _PY_STR_RE.match(rest)
        if m:
            q = m.group(1)
            j = pos + m.end()
            if len(q) == 3:
                end = line.find(q, j)
                if end == -1:
                    out.append(_hl_span("cm-string", line[pos:]))
                    return "".join(out), q
                out.append(_hl_span("cm-string", line[pos:end + 3]))
                pos = end + 3
                continue
            while j < n:
                if line[j] == "\\":
                    j += 2
                    continue
                if line[j] == q:
                    j += 1
                    break
                j += 1
            out.append(_hl_span("cm-string", line[pos:j]))
            pos = j
            continue
        if c.isdigit() or (c == "." and pos + 1 < n and line[pos + 1].isdigit()):
            m = _PY_NUM_RE.match(rest)
            if m:
                out.append(_hl_span("cm-number", m.group(0)))
                pos += len(m.group(0))
                continue
        m = _PY_ID_RE.match(rest)
        if m:
            w = m.group(0)
            after = line[pos + len(w):]
            if w in _PY_KW:
                cls = "cm-keyword"
            elif w in _PY_ATOM:
                cls = "cm-atom"
            elif w in _PY_BUILTIN:
                cls = "cm-builtin"
            elif w in _PY_MODULE:
                cls = "cm-type"
            elif re.match(r"\s*\(", after):
                cls = "cm-def"
            else:
                cls = ""
            out.append(_hl_span(cls, w))
            pos += len(w)
            continue
        if c in "+-*/%=!<>&|^~?:":
            out.append(_hl_span("cm-operator", c))
            pos += 1
            continue
        out.append(_esc(c))
        pos += 1
    return "".join(out), None


def code_block_html(lang, raw):
    """把带语言标注的代码块渲染成 IDE 风格高亮代码框（行号 + 语言标签 + 复制）。

    C 系与 Python 走各自的词法高亮器；其它语言同款外观但只做 HTML 转义。
    """
    label = CODE_LANGS.get(lang, lang.upper())
    if lang in PY_LANGS:
        hl, state = _hl_py_line, None
    elif lang in C_LANGS:
        hl, state = _hl_c_line, False
    else:
        hl, state = None, None
    rows = []
    for idx, ln in enumerate(raw.split("\n"), 1):
        if hl is None:
            seg, state = _esc(ln), None
        else:
            seg, state = hl(ln, state)
        rows.append(f'<div class="cqq-line"><span class="cqq-ln">{idx}</span>'
                    f'<span class="cqq-src">{seg}</span></div>')
    return (f'<div class="cqq-block"><div class="cqq-bar">'
            f'<span class="cqq-dots"><i></i><i></i><i></i></span>'
            f'<span class="cqq-lang">{_esc(label)}</span>'
            f'<button type="button" class="cqq-copy" onclick="cqqCopy(this)">复制</button>'
            f'</div><div class="cqq-code">{"".join(rows)}</div>'
            f'<textarea class="cqq-raw" hidden>{_esc(raw)}</textarea></div>')


def text_excerpt(text, limit=20):
    """卡片摘要：去掉 Markdown 标记（尤其是图片/链接），压成一行短文本。"""
    s = _norm_text(text or "")
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", "[图]", s)          # 图片不要露出 base64
    s = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", s)           # 链接只留文字
    s = re.sub(r"[`*_~>#]", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:limit] + ("…" if len(s) > limit else "")


def _list_html(items):
    """把 [(level, html)] 渲染成合法嵌套的 `<ul>`。

    箭头/星号列表按行首缩进分级（每 2 个空格一级，最多 3 级）；每个 `<li>`
    都正确闭合，子列表放在上一个 `<li>` 内部，避免出现 `<ul>` 直接套 `<ul>`
    这种浏览器会自己乱猜的结构。
    """
    if not items:
        return ""

    def build(idx, level):
        html = "<ul>"
        while idx < len(items):
            lv, txt = items[idx]
            lv = min(int(lv), level + 1)      # 一次最多深入一级
            if lv > level:
                sub, idx = build(idx, level + 1)
                html += sub
                continue
            if lv < level:
                break
            html += "<li>" + txt
            idx += 1
            if idx < len(items) and min(int(items[idx][0]), level + 1) > level:
                sub, idx = build(idx, level + 1)
                html += sub
            html += "</li>"
        html += "</ul>"
        return html, idx

    return build(0, 0)[0]


def md_render(text, mention=None):
    """洛谷风格 Markdown 渲染
    支持：#标题、$$跨行块公式、::::info[标题]{open}折叠框、::cute-table、
    表格、列表、代码块、分隔线、行内公式
    """
    if not text:
        return ""
    text = _norm_text(text)
    lines = text.split("\n")
    out = []
    i = 0
    n = len(lines)

    def flush_para(para):
        if para:
            out.append("<p>" + "<br>".join(_inline_md(x.strip(), mention) for x in para if x.strip()) + "</p>")

    while i < n:
        line = lines[i]
        stripped = line.strip()

        # 代码块 ``` 或 ```lang（cqq / cpp 等按 IDE 风格高亮）
        if stripped.startswith("```"):
            info = stripped[3:].strip().lower()
            buf = []
            i += 1
            while i < n and not lines[i].strip().startswith("```"):
                buf.append(lines[i])
                i += 1
            raw = "\n".join(buf)
            if info and info not in PLAIN_CODE_LANGS:
                out.append(code_block_html(info, raw))
            else:
                out.append("<pre><code>" + _esc(raw) + "</code></pre>")
            i += 1
            continue

        # info 折叠框 ::::info[标题]{open} ... ::::
        # 支持嵌套（深度计数）与不写 {open}（默认折叠）两种写法；
        # 收尾允许 3~4 个以上冒号，避免「多写/少写一个冒号」就整页转圈。
        m = re.match(r"^:{4,}info\[([^\]]*)\](?:\{([A-Za-z,]*)\})?\s*$", stripped, re.I)
        if m:
            title = m.group(1)
            opened = "open" in (m.group(2) or "").lower()
            buf = []
            depth = 1
            i += 1
            while i < n:
                cur = lines[i].strip()
                if re.match(r"^:{4,}info\[[^\]]*\](?:\{[A-Za-z,]*\})?\s*$", cur, re.I):
                    depth += 1
                elif re.fullmatch(r":{3,}\s*", cur):
                    depth -= 1
                    if depth == 0:
                        break
                buf.append(lines[i])
                i += 1
            out.append('<details%s class="lg-info"><summary>' % (" open" if opened else "")
                       + _inline_md(title, mention) + '</summary>'
                       + md_render("\n".join(buf), mention=mention) + '</details>')
            i += 1
            continue

        # 落单的 ::::（折叠框收尾没配对）：直接吃掉，不要当作正文显示
        if re.fullmatch(r":{3,}\s*", stripped):
            i += 1
            continue

        # 跨行块公式 $$ ... $$（含单独成行的 $$）
        if stripped.startswith("$$"):
            if stripped == "$$":
                buf = []
                i += 1
                while i < n and lines[i].strip() != "$$":
                    buf.append(lines[i])
                    i += 1
                formula = "\n".join(buf)
                i += 1
            else:
                formula = stripped.strip("$")
                i += 1
            out.append('<div class="math-block">$$' + _esc(formula) + '$$</div>')
            continue

        # 可爱表格容器 ::cute-table{tuack} ... ::（大括号里的参数只作样式后缀，可为空）
        m = re.match(r"^::cute-table(?:\{([^}]*)\})?\s*$", stripped)
        if m:
            variant = re.sub(r"[^A-Za-z0-9_-]+", "", (m.group(1) or ""))
            start = i + 1
            j = start
            while j < n and not re.fullmatch(r"::+\s*", lines[j].strip()):
                j += 1
            if j < n:
                buf = lines[start:j]
                i = j + 1
            else:
                # 忘了写收尾 ::：只吃紧随其后的那张表（含中间夹的空行），不吞后面正文
                k = start
                while k < n:
                    cur = lines[k].strip()
                    if cur.startswith("|"):
                        k += 1
                        continue
                    if cur == "":
                        t = k + 1
                        while t < n and lines[t].strip() == "":
                            t += 1
                        if t < n and lines[t].strip().startswith("|"):
                            k = t
                            continue
                    break
                buf = lines[start:k]
                i = k
            cls = "cute-table" + (" cute-" + variant if variant else "")
            out.append(f'<div class="{cls}">{md_render(chr(10).join(buf), mention=mention)}</div>')
            continue

        # 分隔线 ----------- 或 ---
        if re.fullmatch(r"-{3,}", stripped):
            out.append("<hr>")
            i += 1
            continue

        # 标题
        m = re.match(r"^(#{1,6})\s+(.*)$", stripped)
        if m:
            lv = len(m.group(1))
            out.append(f"<h{lv}>{_inline_md(m.group(2), mention)}</h{lv}>")
            i += 1
            continue

        # 列表（连续 - 或 * 行合并成一个 ul；中间只隔空行的也合并；按缩进支持嵌套）
        if re.match(r"^[-*]\s+", stripped):
            items = []
            while i < n:
                raw = lines[i]
                cur = raw.strip()
                if re.match(r"^[-*]\s+", cur):
                    indent = len(raw) - len(raw.lstrip(" \t"))
                    items.append((min(3, indent // 2),
                                  _inline_md(re.sub(r"^[-*]\s+", "", cur), mention)))
                    i += 1
                elif cur == "":
                    # 向前看：空行后如果还是列表项，跳过空行继续合并
                    j = i + 1
                    while j < n and lines[j].strip() == "":
                        j += 1
                    if j < n and re.match(r"^[-*]\s+", lines[j].strip()):
                        i = j
                    else:
                        break
                else:
                    break
            out.append(_list_html(items))
            continue

        # 表格（连续 | 行；允许行间夹空行，避免每行被拆成独立的小表格）
        if stripped.startswith("|"):
            rows = []
            while i < n:
                cur = lines[i].strip()
                if cur.startswith("|"):
                    rows.append(cur)
                    i += 1
                elif cur == "":
                    # 向前看：空行后仍是表格行就合并进同一张表，否则把空行留给主循环
                    j = i + 1
                    while j < n and lines[j].strip() == "":
                        j += 1
                    if j < n and lines[j].strip().startswith("|"):
                        i = j
                    else:
                        break
                else:
                    break
            # 去掉 Markdown 对齐分隔行 |:--:|---:|
            body_rows = [r for r in rows if not (set(r) <= set("|-: "))]
            trows = []
            for k, r in enumerate(body_rows):
                cells = [c.strip() for c in r.strip("|").split("|")]
                tag = "th" if k == 0 else "td"
                trows.append("<tr>" + "".join(f"<{tag}>{_inline_md(c, mention)}</{tag}>" for c in cells) + "</tr>")
            out.append('<table class="md-table">' + "".join(trows) + "</table>")
            continue

        # 空行：段落分隔
        if stripped == "":
            i += 1
            continue

        # 普通文本：连续非空行合并为一段
        para = []
        start_i = i
        while i < n and lines[i].strip() and not self_is_block(lines[i].strip()):
            para.append(lines[i])
            i += 1
        if i == start_i:
            # 兜底：这一行被 self_is_block() 认成块级标记，却没有对应的块解析器
            # （例如多写了一个 ::::、写了不认识的 :::xxx 容器）。当普通文本吃掉它，
            # 保证 i 一定前进——否则 md_render 会原地打转，整页「一直渲染」。
            para.append(lines[i])
            i += 1
        flush_para(para)

    return "".join(out)


def self_is_block(s):
    """判断某行是否属于独立块（用于段落合并时提前断开）"""
    return (s.startswith("```") or s.startswith("$$") or s.startswith("::::")
            or s.startswith("::cute-table") or bool(re.fullmatch(r"-{3,}", s))
            or bool(re.match(r"^#{1,6}\s+", s)) or bool(re.match(r"^[-*]\s+", s))
            or s.startswith("|"))


# ---------- 讨论区 ----------
# 讨论版块：站务版仅管理员可发帖；帖子默认不置顶，需管理员手动置顶。
DISCUSSION_BOARDS = (
    ("academic", "学术版"),
    ("problem", "题目版"),
    ("notice", "站务版"),
)
DISCUSSION_BOARD_LABELS = dict(DISCUSSION_BOARDS)


def create_post(uid, username, board, problem_id, title, content, is_admin=False):
    board = board if board in DISCUSSION_BOARD_LABELS else "academic"
    if board == "notice" and not is_admin:
        return None, "只有管理员可以在站务版发帖"
    pid = int(problem_id or 0) if board == "problem" else 0
    if board == "problem" and pid <= 0:
        return None, "题目版必须选择题目编号"
    title, content = (title or "").strip(), (content or "").strip()
    if not title or not content:
        return None, "标题和内容不能为空"
    if len(title) > MAX_TITLE_LEN:
        return None, "标题不能超过 %d 个字符" % MAX_TITLE_LEN
    if len(content) > MAX_BODY_LEN:
        return None, "正文不能超过 %d 个字符" % MAX_BODY_LEN
    conn = db()
    cur = conn.execute("""INSERT INTO discussions (uid,username,board,problem_id,title,content)
        VALUES (?,?,?,?,?,?)""", (uid, username, board, pid, title, content))
    conn.commit()
    conn.close()
    new_id = cur.lastrowid
    notify_mentions(content, f"{username} 在讨论《{title}》中提到了你", f"/discuss/{new_id}",
                    actor_uid=uid, actor_name=username)
    return new_id, ""


def list_posts(board=None, problem_id=None, limit=100):
    conn = db()
    conds, vals = [], []
    if board in DISCUSSION_BOARD_LABELS:
        conds.append("board=?"); vals.append(board)
    if problem_id:
        conds.append("problem_id=?"); vals.append(int(problem_id))
    where = (" WHERE " + " AND ".join(conds)) if conds else ""
    rows = conn.execute("SELECT d.*,(SELECT COUNT(*) FROM discussion_replies r WHERE r.post_id=d.id) AS replies "
                        "FROM discussions d" + where + " ORDER BY COALESCE(d.pinned,0) DESC, d.id DESC LIMIT ?",
                        vals + [limit]).fetchall()
    conn.close()
    return rows


def set_post_pinned(pid, on, actor_name=""):
    """置顶 / 撤销置顶（讨论管理员操作）。"""
    conn = db()
    row = conn.execute("SELECT id,title FROM discussions WHERE id=?", (int(pid or 0),)).fetchone()
    if not row:
        conn.close()
        return False, "讨论不存在"
    conn.execute("UPDATE discussions SET pinned=?,pinned_at=? WHERE id=?",
                 (1 if on else 0, _now_str() if on else "", row["id"]))
    conn.commit()
    conn.close()
    return True, ("已置顶" if on else "已撤销置顶")


def get_post(pid):
    conn = db()
    row = conn.execute("SELECT * FROM discussions WHERE id=?", (pid,)).fetchone()
    conn.close()
    return row


def can_pin_post(actor, post):
    """置顶权限：讨论管理可置顶任意帖子；站务版任意管理员也可手动置顶。"""
    if not actor or not post:
        return False
    if has_perm(actor, "discuss"):
        return True
    return post["board"] == "notice" and user_level(actor) != "user"


def can_delete_post(actor, post):
    """删除权限。

    * 发帖者本人恒可删除自己的帖子（任何版块，含站务版）；
    * 普通版块：讨论管理可以删；
    * 站务版：不允许同级管理员互删，只有管理级别严格高于发帖者的管理员能删。

    「提交管理」是删除**提交记录**的权限，与讨论区无关，不在这里放行。
    """
    if not actor or not post:
        return False
    auid = int(actor.get("uid") or 0)
    if auid == 1 or auid == int(post["uid"] or 0):
        return True
    if post["board"] != "notice":
        return has_perm(actor, "discuss")
    return can_manage(actor, post["uid"])


def can_edit_post(actor, post):
    """修改站务版帖子内容的权限。

    站务公告发布后可能需要更新（补充通知、修正笔误）。高级管理与超级管理员
    可以修改任意站务版帖子（包括他人发布的）；普通管理员、讨论管理以及普通
    用户都不能改，避免出现「低级别管理员改写高级管理公告」的越权。
    """
    if not actor or not post:
        return False
    if post["board"] != "notice":
        return False
    return user_level(actor) in ("senior", "super")


def update_post(pid, title, content, actor=None):
    """修改站务版帖子标题/正文（仅高级管理/超管可调用）。"""
    post = get_post(pid)
    if not post:
        return False, "讨论不存在"
    if actor is not None and not can_edit_post(actor, post):
        return False, "无权限修改该帖子"
    title, content = (title or "").strip(), (content or "").strip()
    if not title or not content:
        return False, "标题和内容不能为空"
    if len(title) > MAX_TITLE_LEN:
        return False, "标题不能超过 %d 个字符" % MAX_TITLE_LEN
    if len(content) > MAX_BODY_LEN:
        return False, "正文不能超过 %d 个字符" % MAX_BODY_LEN
    conn = db()
    conn.execute("UPDATE discussions SET title=?,content=? WHERE id=?",
                 (title, content, int(pid)))
    conn.commit()
    conn.close()
    return True, ""


def can_change_post_board(actor, post):
    """修改版块（学术/题目/站务）的权限，与置顶一致：讨论管理，或站务版上的任意管理员。"""
    if not actor or not post:
        return False
    if has_perm(actor, "discuss"):
        return True
    return post["board"] == "notice" and user_level(actor) != "user"


def set_post_board(pid, board, problem_id=0, actor=None):
    """把讨论改到另一个版块（学术 / 题目 / 站务），并通知作者。

    题目版必须绑定一个存在的题目；改到学术/站务时把 problem_id 清 0。
    置顶状态保持不变，避免一次改版块把不相关的置顶信息也重置掉。
    """
    pid = int(pid or 0)
    board = (board or "").strip()
    if board not in DISCUSSION_BOARD_LABELS:
        return False, "未知的版块"
    post = get_post(pid)
    if not post:
        return False, "讨论不存在"
    if actor is not None and not can_change_post_board(actor, post):
        return False, "无权限修改该讨论的版块"
    new_pid = 0
    if board == "problem":
        try:
            new_pid = int(problem_id or 0)
        except (TypeError, ValueError):
            new_pid = 0
        if new_pid <= 0:
            return False, "改为题目版时必须填写题目编号"
        conn = db()
        exists = conn.execute("SELECT 1 FROM problems WHERE id=?", (new_pid,)).fetchone()
        conn.close()
        if not exists:
            return False, "题目 #%d 不存在" % new_pid
    if post["board"] == board and int(post["problem_id"] or 0) == new_pid:
        return True, ""
    conn = db()
    conn.execute("UPDATE discussions SET board=?, problem_id=? WHERE id=?", (board, new_pid, pid))
    conn.commit()
    conn.close()
    label_old = DISCUSSION_BOARD_LABELS.get(post["board"], "学术版")
    label_new = DISCUSSION_BOARD_LABELS.get(board, "学术版")
    notify(post["uid"], "discussion",
           f"讨论《{post['title']}》的版块已由「{label_old}」改为「{label_new}」",
           body=(f"处理人：{actor['username']}" if actor else ""), link=f"/discuss/{pid}")
    return True, ""


# ---------- 讨论回复（评论）删除 ----------
def get_reply(rid):
    conn = db()
    row = conn.execute("SELECT * FROM discussion_replies WHERE id=?", (int(rid or 0),)).fetchone()
    conn.close()
    return row


def can_delete_reply(actor, reply, post=None):
    """删评论：评论作者本人恒可删自己的评论；讨论管理员可删任意评论。

    高级管理与超级管理员不受管理链限制，可删除任意评论。
    限制：普通管理员不能删比自己级别高的用户的评论（管理链规则）。
    「提交管理」不涉及讨论区。
    """
    if not actor or not reply:
        return False
    auid = int(actor.get("uid") or 0)
    if auid == 1 or auid == int(reply["uid"] or 0):
        return True
    if user_level(actor) in ("senior", "super"):
        return True
    if not has_perm(actor, "discuss"):
        return False
    return can_manage(actor, reply["uid"])


def delete_reply(rid, actor_uid=0, actor_name=""):
    """删除一条讨论回复（不删主帖）。"""
    rid = int(rid or 0)
    reply = get_reply(rid)
    if not reply:
        return False, "评论不存在", 0
    post_id = int(reply["post_id"] or 0)
    if actor_uid:
        actor = user_row(int(actor_uid))
        if not can_delete_reply(actor, reply):
            return False, "无权限删除该评论", post_id
    conn = db()
    conn.execute("DELETE FROM discussion_replies WHERE id=?", (rid,))
    conn.commit()
    conn.close()
    notify(reply["uid"], "discussion", "你的讨论回复已被删除",
           body=(f"处理人：{actor_name}" if actor_name else ""), link=f"/discuss/{post_id}")
    return True, "", post_id


def list_notices(limit=5):
    return list_posts("notice", limit=limit)


# ---------- 名人名言（首页随机展示，后台可维护）----------
_QUOTE_CACHE = {"ts": 0.0, "rows": []}


def list_quotes():
    conn = db()
    rows = conn.execute("SELECT * FROM quotes ORDER BY id DESC").fetchall()
    conn.close()
    return [dict(r) for r in rows]


def add_quote(text, author="", by_uid=0):
    text = (text or "").strip()
    author = (author or "").strip()
    if not text:
        return None, "名言内容不能为空"
    if len(text) > 500:
        return None, "名言不能超过 500 个字符"
    if len(author) > 60:
        return None, "署名不能超过 60 个字符"
    conn = db()
    cur = conn.execute("INSERT INTO quotes (text,author,created_by) VALUES (?,?,?)",
                       (text, author, int(by_uid or 0)))
    conn.commit()
    conn.close()
    _QUOTE_CACHE["ts"] = 0.0
    return cur.lastrowid, ""


def delete_quote(qid):
    conn = db()
    conn.execute("DELETE FROM quotes WHERE id=?", (int(qid or 0),))
    conn.commit()
    conn.close()
    _QUOTE_CACHE["ts"] = 0.0
    return True, "已删除"


def random_quote():
    """随机取一条名言（30 秒缓存，避免首页每刷一次打一次库）。"""
    import time as _t
    now = _t.time()
    if now - _QUOTE_CACHE["ts"] >= 30 or not _QUOTE_CACHE["rows"]:
        conn = db()
        rows = [dict(r) for r in conn.execute("SELECT text,author FROM quotes").fetchall()]
        conn.close()
        _QUOTE_CACHE["ts"] = now
        _QUOTE_CACHE["rows"] = rows
    rows = _QUOTE_CACHE["rows"]
    if not rows:
        return None
    import random as _r
    return _r.choice(rows)


# ---------- Rating 排名 ----------
def rating_rank(limit=100, offset=0):
    conn = db()
    rows = conn.execute(
        "SELECT uid,username,nickname,rating,rating_max FROM users "
        "WHERE is_banned=0 ORDER BY COALESCE(rating,1500) DESC, uid ASC LIMIT ? OFFSET ?",
        (int(limit), int(offset))).fetchall()
    total = conn.execute("SELECT COUNT(*) FROM users WHERE is_banned=0").fetchone()[0]
    conn.close()
    return [dict(r) for r in rows], total


def list_replies(pid):
    conn = db()
    rows = conn.execute("SELECT * FROM discussion_replies WHERE post_id=? ORDER BY id", (pid,)).fetchall()
    conn.close()
    return rows


def add_reply(pid, uid, username, content):
    content = (content or "").strip()
    if not content:
        return False, "回复内容不能为空"
    if len(content) > MAX_BODY_LEN:
        return False, "回复不能超过 %d 个字符" % MAX_BODY_LEN
    conn = db()
    conn.execute("INSERT INTO discussion_replies (post_id,uid,username,content) VALUES (?,?,?,?)",
                 (pid, uid, username, content))
    conn.commit()
    conn.close()
    post = get_post(pid)
    # 通知 @ 提及的人，以及被回复的帖主
    extra = [post["uid"]] if post else []
    notify_mentions(content, f"{username} 回复了讨论《{post['title'] if post else pid}》",
                    f"/discuss/{pid}", actor_uid=uid, actor_name=username, extra=extra)
    return True, ""


def delete_post(pid, actor_uid=None, actor_name=""):
    """删除讨论：先校验权限，再给帖主与参与回复的人发通知，最后删除数据。"""
    post = get_post(pid)
    if not post:
        return False, "讨论不存在"
    if actor_uid:
        actor = user_row(int(actor_uid))
        if not can_delete_post(actor, post):
            if post["board"] == "notice":
                return False, "站务版帖子仅允许发帖者本人或管理级别高于发帖者的管理员删除"
            return False, "无权限删除该讨论"
    conn = db()
    uids = {post["uid"]}
    for r in conn.execute("SELECT DISTINCT uid FROM discussion_replies WHERE post_id=?", (pid,)).fetchall():
        uids.add(r["uid"])
    conn.close()
    for u in uids:
        notify(u, "discussion", f"讨论《{post['title']}》已被删除",
               body=(f"处理人：{actor_name}" if actor_name else ""), link="/discuss")
    conn = db()
    conn.execute("DELETE FROM discussion_replies WHERE post_id=?", (pid,))
    conn.execute("DELETE FROM discussions WHERE id=?", (pid,))
    conn.commit()
    conn.close()
    return True, ""


# ---------- 专栏文章 ----------
ARTICLE_CATEGORIES = (
    ("personal", "个人记录"), ("solution", "题解"), ("algorithm", "算法·理论"),
    ("engineering", "科技·工程"), ("travel", "游记"),
)
ARTICLE_CATEGORY_LABELS = dict(ARTICLE_CATEGORIES)


def create_article(uid, username, category, problem_id, title, content, domain="public"):
    category = category if category in ARTICLE_CATEGORY_LABELS else "personal"
    pid = int(problem_id or 0) if category == "solution" else 0
    if category == "solution" and pid <= 0:
        return None, "题解必须指定题目编号"
    title, content = (title or "").strip(), (content or "").strip()
    if not title or not content:
        return None, "标题和内容不能为空"
    if len(title) > MAX_TITLE_LEN:
        return None, "标题不能超过 %d 个字符" % MAX_TITLE_LEN
    if len(content) > MAX_ARTICLE_LEN:
        return None, "正文不能超过 %d 个字符" % MAX_ARTICLE_LEN
    dom = normalize_domain(domain)
    # 题解默认「审核中」，不再把空状态当成已通过；其它专栏文章仍为未审核（仅链接可见）
    conn = db()
    audit = "pending" if category == "solution" else ""
    cur = conn.execute("""INSERT INTO articles (uid,username,category,problem_id,title,content,audit_status,domain)
        VALUES (?,?,?,?,?,?,?,?)""", (uid, username, category, pid, title, content, audit, dom))
    conn.commit()
    conn.close()
    aid = cur.lastrowid
    notify_mentions(content, f"{username} 在文章《{title}》中提到了你", f"/article/{aid}",
                    actor_uid=uid, actor_name=username)
    return aid, ""


def update_article(aid, category, problem_id, title, content, domain=None):
    category = category if category in ARTICLE_CATEGORY_LABELS else "personal"
    pid = int(problem_id or 0) if category == "solution" else 0
    if category == "solution" and pid <= 0:
        return False, "题解必须指定题目编号"
    title, content = (title or "").strip(), (content or "").strip()
    if not title or not content:
        return False, "标题和内容不能为空"
    if len(title) > MAX_TITLE_LEN:
        return False, "标题不能超过 %d 个字符" % MAX_TITLE_LEN
    if len(content) > MAX_ARTICLE_LEN:
        return False, "正文不能超过 %d 个字符" % MAX_ARTICLE_LEN
    conn = db()
    # 内容改了就回到待审核：题解不再因为「空状态」被当成已通过
    audit = "pending" if category == "solution" else ""
    conn.execute("""UPDATE articles SET category=?,problem_id=?,title=?,content=?,audit_status=?,
        audit_uid=0,audit_note='',audited_at='',updated_at=datetime('now','localtime') WHERE id=?""",
                 (category, pid, title, content, audit, aid))
    if domain is not None:
        conn.execute("UPDATE articles SET domain=? WHERE id=?", (normalize_domain(domain), aid))
    conn.commit()
    conn.close()
    return True, ""


def list_articles(uid=None, category=None, limit=1000):
    conn = db()
    conds, vals = [], []
    if uid is not None:
        conds.append("uid=?"); vals.append(int(uid))
    if category in ARTICLE_CATEGORY_LABELS:
        conds.append("category=?"); vals.append(category)
    where = (" WHERE " + " AND ".join(conds)) if conds else ""
    rows = conn.execute("SELECT * FROM articles" + where + " ORDER BY id DESC LIMIT ?",
                        vals + [limit]).fetchall()
    conn.close()
    return rows


def get_article(aid):
    conn = db()
    row = conn.execute("SELECT * FROM articles WHERE id=?", (aid,)).fetchone()
    conn.close()
    return row


AUDIT_LABELS = {"pending": "审核中", "approved": "已推荐", "rejected": "已驳回", "": "未审核"}


def set_article_domain(aid, domain):
    conn = db()
    conn.execute("UPDATE articles SET domain=? WHERE id=?", (normalize_domain(domain), aid))
    conn.commit()
    conn.close()
    return normalize_domain(domain)


def article_audit_state(a):
    """'' 未审核 / pending 审核中 / approved 已通过（推荐展示） / rejected 已驳回"""
    return (a["audit_status"] or "") if a else ""


def article_can_view(a, viewer):
    """可见性：
    - 隐藏域：只有作者与内容管理员能看（和题目/比赛的隐藏域一致）；
    - 已驳回：只有作者与审核员能看；
    - 其余（含未审核 / 审核中）：**任何人都可以凭链接访问**，只是不会出现在专栏区列表里。
    """
    if not a:
        return False
    dom = (a["domain"] if "domain" in a.keys() else "public") or "public"
    uid = viewer["uid"] if viewer else 0
    privileged = bool(viewer and (uid == 1 or has_any_perm(viewer)))
    if dom == "hidden":
        return bool(viewer) and (uid == a["uid"] or privileged)
    if (a["audit_status"] or "") == "rejected":
        return bool(viewer) and (uid == a["uid"] or has_perm(viewer, "solution") or privileged)
    return True


def article_listable(a, viewer, show_all=False):
    """是否出现在专栏区列表：公开域 + 已通过审核；作者本人/管理员筛选时可见全部。"""
    if not a:
        return False
    dom = (a["domain"] if "domain" in a.keys() else "public") or "public"
    uid = viewer["uid"] if viewer else 0
    if dom == "hidden" and not (viewer and (uid == a["uid"] or uid == 1 or has_any_perm(viewer))):
        return False
    if show_all:
        return article_can_view(a, viewer)
    return (a["audit_status"] or "") == "approved" and article_can_view(a, viewer)


def list_solutions(pid, viewer=None):
    """某题已通过审核的题解，按人气（浏览量）降序。"""
    conn = db()
    rows = conn.execute("""SELECT * FROM articles WHERE category='solution' AND problem_id=?
        AND audit_status='approved'
        ORDER BY views DESC, id DESC""", (pid,)).fetchall()
    conn.close()
    out = [r for r in rows]
    mine = []
    if viewer:
        conn = db()
        mine = conn.execute("""SELECT * FROM articles WHERE category='solution' AND problem_id=?
            AND uid=? AND audit_status IN ('pending','rejected') ORDER BY id DESC""",
                            (pid, viewer["uid"])).fetchall()
        conn.close()
    return out + mine


def list_pending_articles(limit=200):
    """待审核队列：所有「审核中」的专栏与题解（审核在工单里做，这里只做总览）。"""
    conn = db()
    rows = conn.execute("""SELECT * FROM articles WHERE audit_status='pending' ORDER BY id""").fetchall()
    conn.close()
    return rows[:limit]


def list_pending_solutions(limit=200):
    """兼容旧调用：只看题解的待审核队列。"""
    conn = db()
    rows = conn.execute("""SELECT * FROM articles WHERE category='solution' AND audit_status='pending'
        ORDER BY id""").fetchall()
    conn.close()
    return rows[:limit]


def audit_article(aid, status, reviewer, note=""):
    """专栏 / 题解审核：status ∈ approved/rejected。通过/驳回都会通知作者。"""
    if status not in ("approved", "rejected"):
        return False, "未知的审核结果"
    a = get_article(aid)
    if not a:
        return False, "文章不存在"
    if int(reviewer.get("uid") or 0) == int(a["uid"]):
        return False, "不能审核自己发布的文章，请由其他审核员处理"
    if not has_perm(reviewer, "solution"):
        return False, "缺少题解审核权限"
    conn = db()
    conn.execute("""UPDATE articles SET audit_status=?,audit_uid=?,audit_note=?,audited_at=?
        WHERE id=?""", (status, reviewer["uid"], (note or "").strip()[:500], _now_str(), aid))
    conn.commit()
    conn.close()
    label = ARTICLE_CATEGORY_LABELS.get(a["category"], "文章")
    if status == "approved":
        notify(a["uid"], "solution", f"{label}《{a['title']}》已通过审核",
               body=f"审核员：{reviewer['username']}" + (f"；评语：{note}" if note else "")
                    + "；已推荐展示。",
               link=f"/article/{aid}", actor_uid=reviewer["uid"], actor_name=reviewer["username"])
    else:
        notify(a["uid"], "solution", f"{label}《{a['title']}》未通过审核",
               body=(f"审核员：{reviewer['username']}；理由：{note or '未填写'}"),
               link=f"/article/{aid}", actor_uid=reviewer["uid"], actor_name=reviewer["username"])
    return True, ""


def audit_article_by_ticket(tid, aid, status, reviewer, note=""):
    """在工单里处理专栏/题解审核：写审核结果、回复工单、结单（作者会自动收到通知）。"""
    ok, err = audit_article(aid, status, reviewer, note)
    if not ok:
        return False, err, ""
    add_ticket_reply(tid, reviewer["uid"], reviewer["username"],
                     ("审核通过，内容已推荐展示。" if status == "approved"
                      else f"审核驳回：{note or '未填写理由'}"), is_admin=True)
    set_ticket_status(tid, "done" if status == "approved" else "rejected",
                      actor=reviewer,
                      note=("专栏审核通过" if status == "approved" else "专栏审核驳回"))
    return True, "", status


def article_open_audit_ticket(aid):
    """该文章当前处理中的审核工单号；没有返回 0。"""
    conn = db()
    row = conn.execute("""SELECT id FROM tickets WHERE kind='article' AND article_id=?
        AND status IN ('open','processing') ORDER BY id DESC LIMIT 1""", (aid,)).fetchone()
    conn.close()
    return int(row["id"]) if row else 0


def _article_audit_body(a):
    """专栏审核工单的正文（申请与补建共用同一套文案）。"""
    label = ARTICLE_CATEGORY_LABELS.get(a["category"], a["category"])
    return (f"申请审核{label}《{a['title']}》。\n\n"
            f"- 文章链接：/article/{a['id']}\n"
            f"- 分类：{label}\n"
            f"- 作者：{a['username']}\n\n"
            f"审核通过后会进入"
            f"{'题目页的题解区' if a['category'] == 'solution' else '专栏区'}推荐展示。")


def backfill_article_audit_tickets():
    """补建丢失的专栏审核工单：文章「审核中」但队列里没有待处理工单时补一条。

    历史上真丢过（服务器上两篇文章是 pending，却一条工单都没有，管理员在面板里
    根本看不到，作者只能干等）。启动时跑一次，幂等：已有 open/processing 工单就跳过。
    """
    conn = db()
    rows = conn.execute("""SELECT a.id,a.uid,a.username,a.title,a.category
        FROM articles a WHERE COALESCE(a.audit_status,'')='pending'
        AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.kind='article' AND t.article_id=a.id
                        AND t.status IN ('open','processing')) ORDER BY a.id""").fetchall()
    conn.close()
    n = 0
    for a in rows:
        tid, err = create_ticket(a["uid"], a["username"], "article",
                                 "专栏审核 #%d《%s》" % (a["id"], a["title"]),
                                 _article_audit_body(a), article_id=a["id"])
        if tid:
            n += 1
        else:
            print("[article] 补建审核工单失败 #%s：%s" % (a["id"], err), flush=True)
    return n


def request_article_audit(aid, user):
    """作者（或管理员）为专栏/题解申请审核：状态置为审核中，并生成一条工单。

    审核改在工单里做：管理员会收到工单通知，处理结果也会通知作者，
    避免「在专栏区直接点通过」时没人盯着、内容一多就乱。
    """
    a = get_article(aid)
    if not a:
        return 0, "文章不存在"
    if user["uid"] != a["uid"] and not has_any_perm(user):
        return 0, "只能为自己的文章申请审核"
    if (a["audit_status"] or "") == "approved":
        return 0, "这篇已经通过审核了"
    exist = article_open_audit_ticket(aid)
    if exist:
        return 0, f"已经在工单 #{exist} 里等着审核了，请耐心等待"
    conn = db()
    conn.execute("UPDATE articles SET audit_status='pending' WHERE id=?", (aid,))
    conn.commit()
    conn.close()
    body = _article_audit_body(a)
    tid, err = create_ticket(user["uid"], user["username"], "article",
                             f"专栏审核 #{aid}《{a['title']}》", body, article_id=aid)
    if not tid:
        # 建工单失败，状态回滚
        conn = db()
        conn.execute("UPDATE articles SET audit_status='' WHERE id=?", (aid,))
        conn.commit()
        conn.close()
        return 0, err
    return tid, ""


def bump_article_views(aid):
    conn = db()
    conn.execute("UPDATE articles SET views=views+1 WHERE id=?", (aid,))
    conn.commit()
    conn.close()
    return True


def delete_article(aid):
    conn = db()
    conn.execute("DELETE FROM articles WHERE id=?", (aid,))
    conn.commit()
    conn.close()
    return True


def delete_submission(sid):
    """删除一条提交（数据库记录 + 代码目录）。"""
    sid = int(sid or 0)
    conn = db()
    s = conn.execute("SELECT id,uid,username FROM submissions WHERE id=?", (sid,)).fetchone()
    if not s:
        conn.close()
        return False, "提交不存在"
    conn.execute("DELETE FROM submissions WHERE id=?", (sid,))
    conn.execute("UPDATE hacks SET sid=0 WHERE sid=?", (sid,))
    conn.commit()
    conn.close()
    # 代码目录只是附属物：删不掉（权限 / 被占用 / 宿主安全策略拦截）不能影响
    # 「记录已删除」这个事实，更不能让整个请求 500。残留目录在重测时会被重建。
    try:
        shutil.rmtree(USERS_DIR / f"{s['uid']}_{s['username']}" / "submissions" / str(sid),
                      ignore_errors=True)
    except Exception:
        pass
    return True, f"已删除提交 #{sid}"


def delete_ticket(tid, actor_name=""):
    """删除工单（连同回复）。管理员在工单详情/列表/批量操作里使用。"""
    tid = int(tid or 0)
    conn = db()
    t = conn.execute("SELECT id,uid,title FROM tickets WHERE id=?", (tid,)).fetchone()
    if not t:
        conn.close()
        return False, "工单不存在"
    conn.execute("DELETE FROM ticket_replies WHERE ticket_id=?", (tid,))
    # 被删除的母工单下的子工单提升为顶级工单，避免留下悬空的 parent_id
    conn.execute("UPDATE tickets SET parent_id=0 WHERE parent_id=?", (tid,))
    conn.execute("DELETE FROM tickets WHERE id=?", (tid,))
    conn.commit()
    conn.close()
    if t["uid"]:
        notify(t["uid"], "ticket", f"工单 #{tid}《{t['title']}》已被删除",
               body=(f"处理人：{actor_name}" if actor_name else ""), link="/tickets")
    return True, f"已删除工单 #{tid}"


def bulk_delete(kind, ids, actor_uid=0, actor_name=""):
    """批量删除：discussion / article / ticket / submission。返回 (成功数, 失败信息列表)。"""
    ok, fail = 0, []
    for i in ids:
        try:
            i = int(i)
        except (TypeError, ValueError):
            continue
        if kind == "discussion":
            good, msg = delete_post(i, actor_uid=actor_uid, actor_name=actor_name)
            ok += 1 if good else 0
            if not good:
                fail.append(msg)
        elif kind == "article":
            good, msg = delete_article(i), ""
            ok += 1 if good else 0
        elif kind == "ticket":
            good, msg = delete_ticket(i, actor_name=actor_name)
            ok += 1 if good else 0
            if not good:
                fail.append(msg)
        elif kind == "submission":
            good, msg = delete_submission(i)
            ok += 1 if good else 0
            if not good:
                fail.append(msg)
        else:
            fail.append(f"不支持的类型 {kind}")
            break
    return ok, fail


# ---------- 工单 ----------
TICKET_TYPES = (
    ("consult", "一般咨询", True),
    ("feedback", "建议/反馈", True),
    ("problem", "题目完善", True),
    ("article", "专栏 / 题解审核", False),
    ("solution", "申请/撤销题解", False),
    ("contest", "申请比赛", False),
    ("publish", "申请进入主题库", False),
    ("perm", "权限变更", False),
    ("deactivate", "申请注销", False),
)
TICKET_TYPE_LABELS = {k: v for k, v, _ in TICKET_TYPES}
TICKET_PUBLIC = {k: public for k, _, public in TICKET_TYPES}

# 「题目完善」工单：需要选择相关题号，并指明完善事项类别
PROBLEM_IMPROVE_ITEMS = (
    ("statement", "题面修缮（表述 / 格式 / 勘误）"),
    ("data", "要求配置 / 加强数据"),
    ("spj", "要求配置 / 加强交互逻辑或 SPJ"),
    ("other", "其它题目相关事项"),
)
PROBLEM_IMPROVE_LABELS = dict(PROBLEM_IMPROVE_ITEMS)
TICKET_PROBLEM_KINDS = ("problem", "solution", "publish")   # 可关联题目的工单类型

# 工单状态：区分「处理完毕关闭」与「无意义/不予处理关闭」
TICKET_STATUSES = (
    ("open", "待处理"),
    ("processing", "处理中"),
    ("done", "已完成"),
    ("closed", "已关闭"),
    ("rejected", "已驳回"),
)
TICKET_STATUS_LABELS = dict(TICKET_STATUSES)
TICKET_OPEN_STATUSES = ("open", "processing")   # 视为「正在处理中」的状态
TICKET_CLOSED_STATUSES = ("done", "closed", "rejected")

PERM_TARGETS = tuple((k, lbl) for k, lbl, _ in PERMISSIONS) + (("mute", "禁言状态"),)
PERM_ACTIONS = (("grant", "申请获得"), ("revoke", "申请解除"))


def ticket_status_label(status):
    return TICKET_STATUS_LABELS.get(status or "open", status or "待处理")


def ticket_status_badge(status):
    """状态徽章的 CSS 类（由 oj_server.CSS 提供配色）。"""
    s = status or "open"
    return {"open": "t-open", "processing": "t-processing", "done": "t-done",
            "closed": "t-closed", "rejected": "t-rejected"}.get(s, "t-open")


def unfinished_ticket_count(uid, kind=None):
    """未结束（待处理/处理中）的工单数；kind 指定时只统计该类型。"""
    conn = db()
    sql = "SELECT COUNT(*) FROM tickets WHERE uid=? AND status IN ('open','processing')"
    args = [uid]
    if kind:
        sql += " AND kind=?"
        args.append(kind)
    n = conn.execute(sql, args).fetchone()[0]
    conn.close()
    return n


def parse_perm_items(raw, default_target="", default_action=""):
    """把「perm_items」解析成 [(target, action), ...]。

    前端既可以提交多行 `perm_items`（如 `problem:grant`、`mute:revoke`），也可以只提交
    旧式的 perm_target / perm_action 两个字段；两种写法都能用。
    """
    items = []
    if isinstance(raw, (list, tuple)):
        seq = raw
    else:
        seq = [x for x in re.split(r"[,;\n]+", str(raw or "")) if x.strip()]
    for it in seq:
        if isinstance(it, (list, tuple)) and len(it) >= 2:
            t, a = str(it[0]).strip(), str(it[1]).strip()
        else:
            parts = str(it).strip().split(":")
            if len(parts) < 2:
                continue
            t, a = parts[0].strip(), parts[1].strip()
        if a == "unmute":
            t, a = "mute", "revoke"
        if t not in dict(PERM_TARGETS) or a not in ("grant", "revoke"):
            continue
        if (t, a) not in items:
            items.append((t, a))
    if not items and default_target in dict(PERM_TARGETS):
        a = default_action if default_action in ("grant", "revoke") else "grant"
        items = [(default_target, a)]
    return items


def perm_items_of(t):
    """读取工单上的多项权限申请；老工单退回 perm_target/perm_action。"""
    raw = (t["perm_items"] if "perm_items" in t.keys() else "") or ""
    items = parse_perm_items(raw) if raw else []
    if not items:
        items = parse_perm_items("", t["perm_target"] or "", t["perm_action"] or "grant")
    return items


def create_ticket(uid, username, kind, title, content, problem_id=0, contest_id=0,
                  perm_target="", perm_action="", improve_item="", article_id=0, mute_days=0,
                  perm_items=""):
    kind = kind if kind in TICKET_TYPE_LABELS else "consult"
    title, content = (title or "").strip(), (content or "").strip()
    if not title or not content:
        return None, "标题和内容不能为空"
    if len(title) > MAX_TITLE_LEN:
        return None, "标题不能超过 %d 个字符" % MAX_TITLE_LEN
    if len(content) > MAX_BODY_LEN:
        return None, "正文不能超过 %d 个字符" % MAX_BODY_LEN
    conn = db()
    u = conn.execute("SELECT is_muted,mute_until,is_admin FROM users WHERE uid=?", (uid,)).fetchone()
    conn.close()
    muted = bool(u and u["is_muted"])
    if muted and (u["mute_until"] or "").strip() and _now_str() > u["mute_until"]:
        muted = False   # 已到期
    if muted:
        if kind != "perm":
            return None, "你当前处于禁言状态，只能提交「权限变更」工单（用于申请权限或申请解除禁言）"
        # 禁言期间同一时间只允许一个处理中的权限变更工单（其它工单不阻塞申诉）
        if unfinished_ticket_count(uid, kind="perm") > 0:
            return None, "禁言期间同时只能有一个处理中的工单，请等待当前工单处理完毕"
    items = []
    if kind == "perm":
        # 每个用户每天最多 1 个权限变更工单；一次可以申请多项（获得 / 解除可混合）
        conn = db()
        today_n = conn.execute(
            "SELECT COUNT(*) FROM tickets WHERE uid=? AND kind='perm' "
            "AND date(created_at)=date('now','localtime')", (uid,)).fetchone()[0]
        conn.close()
        if today_n >= 1:
            return None, "每个用户每天只能提交 1 个权限变更工单，请明天再来"
        items = parse_perm_items(perm_items, perm_target, perm_action)
        if not items:
            return None, "请至少选择一项要申请获得或解除的权限"
        if muted and ("mute", "grant") in items:
            return None, "你已处于禁言状态，无需再次申请禁言"
        perm_target, perm_action = items[0]
    else:
        perm_target, perm_action, items = "", "", []

    # 关联项按类型规范化：题目类工单只带题号、比赛类工单只带比赛号，其余一律清空。
    # 这样即便前端误提交/伪造，申请比赛工单也不会关联题目。
    pid = int(problem_id or 0)
    cid = int(contest_id or 0)
    if kind == "contest":
        pid = 0
    elif kind in TICKET_PROBLEM_KINDS:
        cid = 0
    else:
        pid, cid = 0, 0
    improve_item = (improve_item if improve_item in PROBLEM_IMPROVE_LABELS else "other") \
        if kind == "problem" else ""
    aid_rel = int(article_id or 0) if kind == "article" else 0
    if kind == "perm" and perm_target == "mute" and perm_action == "grant":
        try:
            md = int(mute_days or 0)
        except (TypeError, ValueError):
            md = 7
        mute_days = max(0, min(30, md))   # 0 = 永久
    else:
        mute_days = 0

    conn = db()
    if kind == "problem":
        if pid <= 0:
            conn.close()
            return None, "「题目完善」工单必须选择相关题目"
        if not conn.execute("SELECT 1 FROM problems WHERE id=?", (pid,)).fetchone():
            conn.close()
            return None, "相关题目不存在，请重新选择"
    if kind == "publish":
        if pid <= 0:
            conn.close()
            return None, "「申请进入主题库」必须选择题目"
        prow = conn.execute("SELECT owner_uid,domain FROM problems WHERE id=?", (pid,)).fetchone()
        if not prow:
            conn.close()
            return None, "相关题目不存在，请重新选择"
        if int(prow["owner_uid"] or 0) != int(uid):
            conn.close()
            return None, "只能申请公开自己创建的题目"
        if normalize_domain(prow["domain"]) == "public":
            conn.close()
            return None, "该题目已经是公开状态，无需申请"
    if kind == "article":
        pid, cid = 0, 0
        if aid_rel <= 0:
            conn.close()
            return None, "「专栏 / 题解审核」工单必须指定文章"
        if not conn.execute("SELECT 1 FROM articles WHERE id=?", (aid_rel,)).fetchone():
            conn.close()
            return None, "要审核的文章不存在"
    cur = conn.execute("""INSERT INTO tickets (uid,username,kind,problem_id,contest_id,title,content,
        perm_target,perm_action,perm_items,improve_item,article_id,mute_days)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                       (uid, username, kind, pid, cid, title, content,
                        perm_target, perm_action,
                        json.dumps([{"target": t_, "action": a_} for t_, a_ in items], ensure_ascii=False),
                        improve_item, aid_rel, mute_days))
    conn.commit()
    conn.close()
    tid = cur.lastrowid
    notify_mentions(content, f"{username} 在工单 #%d 中提到了你" % tid, f"/ticket/{tid}",
                    actor_uid=uid, actor_name=username)
    # 通知工单管理员有新的待处理工单
    conn = db()
    mgrs = conn.execute("SELECT uid FROM users WHERE (perm_ticket=1 OR uid=? OR is_admin=1) "
                        "AND is_banned=0 AND uid!=?",
                        (ADMIN_UID, uid)).fetchall()
    conn.close()
    for m in mgrs:
        notify(m["uid"], "ticket", f"新工单 #{tid}：{title}",
               body=f"{username} · {TICKET_TYPE_LABELS[kind]}", link=f"/ticket/{tid}",
               actor_uid=uid, actor_name=username)
    return tid, ""


def can_see_ticket(t, uid, is_manager=False):
    if not t:
        return False
    if is_manager or TICKET_PUBLIC.get(t["kind"], False):
        return True
    return bool(uid and uid == t["uid"])


def can_manage_tickets(user):
    """工单管理权（含用户管理）。题解审核员等其它管理权限不能看隐藏工单。"""
    return has_perm(user, "ticket")


def list_tickets(uid=None, is_admin=False):
    conn = db()
    rows = conn.execute("""SELECT t.*,(SELECT COUNT(*) FROM ticket_replies r WHERE r.ticket_id=t.id) AS replies
        FROM tickets t ORDER BY t.id DESC""").fetchall()
    conn.close()
    return [r for r in rows if can_see_ticket(r, uid, is_admin)]


def get_ticket(tid):
    conn = db()
    row = conn.execute("SELECT * FROM tickets WHERE id=?", (tid,)).fetchone()
    conn.close()
    return row


def ticket_author_edit_available(t):
    """发布者今天是否还能修改这张工单：每张工单每天限改一次。

    以工单上的 author_edited_at 为准（管理员改状态/回复不会占用这个额度）。
    旧库刚迁移时该列为空，视为今天尚未修改。
    """
    if not t:
        return False
    try:
        last = (t["author_edited_at"] or "").strip()
    except (KeyError, IndexError, TypeError):
        last = ""
    return last[:10] != _now_str()[:10]


def update_ticket_by_author(tid, uid, title, content):
    """发布者修改自己的工单标题/正文，每张工单每天最多一次。"""
    tid, uid = int(tid or 0), int(uid or 0)
    title, content = (title or "").strip(), (content or "").strip()
    if not title or not content:
        return False, "标题和内容不能为空"
    if len(title) > MAX_TITLE_LEN:
        return False, "标题不能超过 %d 个字符" % MAX_TITLE_LEN
    if len(content) > MAX_BODY_LEN:
        return False, "正文不能超过 %d 个字符" % MAX_BODY_LEN
    conn = db()
    t = conn.execute("SELECT uid,author_edited_at FROM tickets WHERE id=?", (tid,)).fetchone()
    if not t:
        conn.close()
        return False, "工单不存在"
    if int(t["uid"] or 0) != uid:
        conn.close()
        return False, "只能修改自己发布的工单"
    # 用带条件的 UPDATE 保证并发下也只能成功一次：跨天或从未编辑过才放行。
    cur = conn.execute("""UPDATE tickets SET title=?,content=?,
            author_edited_at=datetime('now','localtime'),
            updated_at=datetime('now','localtime')
        WHERE id=? AND uid=?
          AND (COALESCE(author_edited_at,'')=''
               OR date(author_edited_at) <> date('now','localtime'))""",
                       (title, content, tid, uid))
    conn.commit()
    conn.close()
    if cur.rowcount == 0:
        return False, "每张工单每天只能修改一次，请明天再来"
    return True, ""


def _ticket_root_id(conn, tid):
    """沿 parent_id 找到工单所在树的根工单号（防环）。"""
    cur = int(tid or 0)
    seen = set()
    while cur and cur not in seen:
        seen.add(cur)
        row = conn.execute("SELECT parent_id FROM tickets WHERE id=?", (cur,)).fetchone()
        if not row:
            break
        nxt = int(row["parent_id"] or 0)
        if not nxt:
            break
        cur = nxt
    return cur


def _ticket_family_ids(conn, tid):
    """工单所在整棵树的 id：根工单 + 所有层级的子工单。"""
    root = _ticket_root_id(conn, tid)
    if not root:
        return []
    out, seen, stack = [], set(), [root]
    while stack:
        cur = stack.pop()
        if cur in seen:
            continue
        seen.add(cur)
        out.append(cur)
        stack.extend(int(r["id"]) for r in
                     conn.execute("SELECT id FROM tickets WHERE parent_id=?", (cur,)).fetchall())
    return out


def ticket_family_ids(tid):
    conn = db()
    try:
        return _ticket_family_ids(conn, tid)
    finally:
        conn.close()


def ticket_parent(t):
    """工单的母工单；没有母工单返回 None。"""
    try:
        pid = int(t["parent_id"] or 0)
    except (KeyError, IndexError, TypeError):
        pid = 0
    return get_ticket(pid) if pid > 0 else None


def ticket_children(tid):
    conn = db()
    rows = conn.execute("SELECT * FROM tickets WHERE parent_id=? ORDER BY id",
                        (int(tid or 0),)).fetchall()
    conn.close()
    return rows


def link_child_ticket(parent_tid, child_tid, actor=None):
    """把 child_tid 关联为 parent_tid 的子工单，并同步整棵工单树的状态。"""
    parent_tid, child_tid = int(parent_tid or 0), int(child_tid or 0)
    if parent_tid <= 0 or child_tid <= 0:
        return False, "请填写有效的工单号"
    if parent_tid == child_tid:
        return False, "不能把工单关联到自己"
    conn = db()
    p = conn.execute("SELECT * FROM tickets WHERE id=?", (parent_tid,)).fetchone()
    c = conn.execute("SELECT * FROM tickets WHERE id=?", (child_tid,)).fetchone()
    if not p or not c:
        conn.close()
        return False, "工单不存在"
    if int(c["parent_id"] or 0):
        conn.close()
        return False, "该工单已经有母工单，不能重复关联"
    if _ticket_root_id(conn, parent_tid) == child_tid:
        conn.close()
        return False, "不能把母工单关联到它自己的子工单下"
    conn.execute("UPDATE tickets SET parent_id=?, updated_at=datetime('now','localtime') WHERE id=?",
                 (parent_tid, child_tid))
    # 关联后整棵树统一使用母工单当前的状态
    status = p["status"] or "open"
    family = _ticket_family_ids(conn, parent_tid)
    conn.execute("UPDATE tickets SET status=?, updated_at=datetime('now','localtime') WHERE id IN (%s)"
                 % ",".join("?" * len(family)), [status] + family)
    conn.commit()
    conn.close()
    who = actor["username"] if actor else "管理员"
    actor_uid = int(actor["uid"]) if actor else 0
    for row, other in ((p, child_tid), (c, parent_tid)):
        notify(row["uid"], "ticket", f"工单 #{row['id']} 已与工单 #{other} 关联",
               body=f"{who} 将两个工单关联为母/子工单，状态与关单留言会保持同步。",
               link=f"/ticket/{row['id']}", actor_uid=actor_uid, actor_name=who)
    return True, ""


def unlink_child_ticket(parent_tid, child_tid, actor=None):
    """解除子工单关联（只断开关系，不删除任何工单）。"""
    parent_tid, child_tid = int(parent_tid or 0), int(child_tid or 0)
    conn = db()
    c = conn.execute("SELECT id,parent_id FROM tickets WHERE id=?", (child_tid,)).fetchone()
    if not c or int(c["parent_id"] or 0) != parent_tid:
        conn.close()
        return False, "该工单不是当前工单的子工单"
    conn.execute("UPDATE tickets SET parent_id=0, updated_at=datetime('now','localtime') WHERE id=?",
                 (child_tid,))
    conn.commit()
    conn.close()
    return True, ""


def list_ticket_replies(tid):
    conn = db()
    rows = conn.execute("SELECT * FROM ticket_replies WHERE ticket_id=? ORDER BY id", (tid,)).fetchall()
    conn.close()
    return rows


def add_ticket_reply(tid, uid, username, content, is_admin=False):
    content = (content or "").strip()
    if not content:
        return False, "回复内容不能为空"
    if len(content) > MAX_BODY_LEN:
        return False, "回复不能超过 %d 个字符" % MAX_BODY_LEN
    conn = db()
    conn.execute("""INSERT INTO ticket_replies (ticket_id,uid,username,is_admin,content)
        VALUES (?,?,?,?,?)""", (tid, uid, username, 1 if is_admin else 0, content))
    t = conn.execute("SELECT status,uid,title FROM tickets WHERE id=?", (tid,)).fetchone()
    # 管理员回复待处理工单 → 自动转为「处理中」；已结束的工单不自动重开。
    # 母/子工单属于同一棵树，状态一起同步。
    new_status = t["status"] if t else "open"
    if t and is_admin and t["status"] == "open":
        new_status = "processing"
    sync_ids = _ticket_family_ids(conn, tid) if (t and is_admin and t["status"] == "open") else [tid]
    conn.execute("UPDATE tickets SET status=?, updated_at=datetime('now','localtime') WHERE id IN (%s)"
                 % ",".join("?" * len(sync_ids)), [new_status] + sync_ids)
    conn.commit()
    conn.close()
    if t:
        notify(t["uid"], "ticket", f"工单 #{tid} 有新回复",
               body=f"{username}：{content[:80]}", link=f"/ticket/{tid}",
               actor_uid=uid, actor_name=username)
    notify_mentions(content, f"工单 #{tid} 的回复中提到了你", f"/ticket/{tid}",
                    actor_uid=uid, actor_name=username)
    return True, ""


def set_ticket_status(tid, status, actor=None, note=""):
    """设定工单状态；母/子工单整棵树同步状态，关单留言同步写到每个工单。"""
    if status not in TICKET_STATUS_LABELS:
        status = "open"
    note = (note or "").strip()
    if len(note) > MAX_BODY_LEN:
        note = note[:MAX_BODY_LEN]
    conn = db()
    t = conn.execute("SELECT id,uid,title,status FROM tickets WHERE id=?", (tid,)).fetchone()
    if not t:
        conn.close()
        return False, "工单不存在"
    family = _ticket_family_ids(conn, tid)
    rows = conn.execute("SELECT id,uid,title,status FROM tickets WHERE id IN (%s) ORDER BY id"
                        % ",".join("?" * len(family)), family).fetchall()
    conn.execute("UPDATE tickets SET status=?, updated_at=datetime('now','localtime') WHERE id IN (%s)"
                 % ",".join("?" * len(family)), [status] + family)
    closing = status in TICKET_CLOSED_STATUSES
    who = actor["username"] if actor else "管理员"
    actor_uid = int(actor["uid"]) if actor else 0
    if note and closing:
        # 关单留言同步写入整棵树：母工单与所有子工单都能看到同一条处理信息
        for r in rows:
            latest = conn.execute(
                "SELECT content FROM ticket_replies WHERE ticket_id=? ORDER BY id DESC LIMIT 1",
                (r["id"],)).fetchone()
            if latest and latest["content"] == note:
                continue
            conn.execute("""INSERT INTO ticket_replies (ticket_id,uid,username,is_admin,content)
                VALUES (?,?,?,?,?)""",
                (r["id"], actor_uid, who, 1 if actor else 0, note))
    conn.commit()
    conn.close()
    # 通知每个受影响工单的作者（同一用户只提醒一次，避免重复刷屏）
    targets = {}
    for r in rows:
        if (r["status"] or "open") != status or (note and closing):
            uid = int(r["uid"] or 0)
            if uid and uid not in targets:
                targets[uid] = int(r["id"])
    for uid, rep_tid in targets.items():
        notify(uid, "ticket", f"工单 #{rep_tid} 状态变更为「{ticket_status_label(status)}」",
               body=(note or f"处理人：{who}"), link=f"/ticket/{rep_tid}",
               actor_uid=actor_uid, actor_name=who)
    return True, ""


def approve_perm_ticket(tid, actor):
    """处理权限变更工单：逐个执行申请项（可同时授予与解除，也可申请/解除禁言）。"""
    t = get_ticket(tid)
    if not t or t["kind"] != "perm":
        return False, "工单不存在或不是权限变更工单"
    if int(actor.get("uid") or 0) == int(t["uid"]):
        return False, "不能审批自己提交的权限变更工单，请由其他管理员处理"
    if (t["status"] or "") not in ("open", "processing"):
        return False, "该工单已经处理完毕，不能重复审批"
    conn = db()
    u = conn.execute("SELECT * FROM users WHERE uid=?", (t["uid"],)).fetchone()
    conn.close()
    if not u:
        return False, "申请人不存在"
    items = perm_items_of(t)
    if not items:
        return False, "工单未指定有效的权限项"
    is_super = int(actor.get("uid") or 0) == 1
    done_msgs, fails = [], []
    cur_perms = get_perms(t["uid"])
    chain_ok = is_super or can_manage(actor, t["uid"])
    for target, action in items:
        if not chain_ok:
            fails.append("管理链限制：只能审批级别低于你的用户的权限变更")
            break
        if target == "mute":
            if action == "revoke" or action == "unmute":
                unmute_user(t["uid"], by_uid=actor.get("uid") or 0)
                done_msgs.append("已解除该用户的禁言")
            else:
                try:
                    days = max(0, min(30, int(_uval(t, "mute_days", 0) or 0)))
                except (TypeError, ValueError):
                    days = 7
                ok, err = mute_user(t["uid"], days=days,
                                    reason=f"本人申请禁言（工单 #{tid}）", by_uid=actor["uid"])
                if not ok:
                    fails.append(err)
                else:
                    done_msgs.append("已按本人申请禁言%s" % ("永久" if days <= 0 else str(days) + " 天"))
            continue
        label = dict(PERM_TARGETS)[target]
        # backup / grant 只有超管能动；其他人需要「分配权限」或已拥有该项
        if target in SUPER_ONLY_PERMS and not is_super:
            fails.append("「%s」只有超级管理员可以授予或撤销" % label)
            continue
        if not is_super and not (has_perm(actor, "grant") or has_perm(actor, target)):
            fails.append("你没有授予/解除「%s」的资格" % label)
            continue
        give = (action == "grant")
        cur_perms[target] = give
        _ok, _msg = set_perms(t["uid"], cur_perms, actor_uid=actor.get("uid") or 0) or (True, "")
        if _ok is False:
            fails.append(_msg)
            continue
        done_msgs.append("已%s「%s」权限" % ("授予" if give else "解除", label))
        notify(t["uid"], "system", f"权限变更：{label} 已{'授予' if give else '解除'}",
               body=f"处理人：{actor['username']}", link=f"/ticket/{tid}",
               actor_uid=actor["uid"], actor_name=actor["username"])
    if not done_msgs:
        return False, "；".join(fails) or "没有可执行的申请项"
    msg = "；".join(done_msgs) + "。"
    if fails:
        msg += " 未执行：" + "；".join(fails) + "。"
    add_ticket_reply(tid, actor["uid"], actor["username"], msg, is_admin=True)
    set_ticket_status(tid, "done" if not fails else "processing", actor=actor, note=msg)
    return True, msg


def approve_publish_ticket(tid, actor):
    """通过「申请进入主题库」工单：把题目从隐藏 / 仅链接提到主题库（domain=public）。"""
    t = get_ticket(tid)
    if not t or t["kind"] != "publish":
        return False, "工单不存在或不是「申请进入主题库」工单"
    if (t["status"] or "") not in ("open", "processing"):
        return False, "该工单已经处理完毕，不能重复审批"
    pid = int(t["problem_id"] or 0)
    conn = db()
    prow = conn.execute("SELECT id FROM problems WHERE id=?", (pid,)).fetchone() if pid > 0 else None
    conn.close()
    if not prow:
        return False, "相关题目不存在"
    from .problems import can_edit_problem     # 延迟导入，避免模块循环
    ok_edit, why_edit = can_edit_problem(actor, pid)
    if not ok_edit:
        return False, why_edit
    set_problem_domain(pid, "public")
    msg = "已通过申请，题目 #%d 已进入主题库。" % pid
    add_ticket_reply(tid, actor["uid"], actor["username"], msg, is_admin=True)
    set_ticket_status(tid, "done", actor=actor, note=msg)
    notify(t["uid"], "system", "题目进入主题库申请已通过",
           body=f"题目 #{pid} 已进入主题库。处理人：{actor['username']}",
           link=f"/problem/{pid}", actor_uid=actor["uid"], actor_name=actor["username"])
    return True, msg


# ---------- 练习统计（近 N 天）----------
def practice_stats(uid, days=180):
    """返回 (按日期的 AC 数 dict, 各难度已通过题号 dict)。"""
    from datetime import date, timedelta
    conn = db()
    since = (date.today() - timedelta(days=days - 1)).isoformat()
    daily = {}
    for r in conn.execute("""SELECT substr(created_at,1,10) d, COUNT(*) n FROM submissions
        WHERE uid=? AND status='AC' AND created_at>=? GROUP BY d""", (uid, since)).fetchall():
        daily[r["d"]] = r["n"]
    passed = {}
    rows = conn.execute("""SELECT DISTINCT p.id,p.title,p.difficulty FROM submissions s
        JOIN problems p ON s.problem_id=p.id WHERE s.uid=? AND s.status='AC' ORDER BY p.id""", (uid,)).fetchall()
    for r in rows:
        passed.setdefault(normalize_difficulty(r["difficulty"]), []).append((r["id"], r["title"]))
    conn.close()
    return daily, passed


# ---------- 题单（训练清单）----------
def create_list(uid, username, title, description="", domain="public"):
    title = (title or "").strip()
    if not title:
        return None, "题单标题不能为空"
    conn = db()
    cur = conn.execute("""INSERT INTO problem_lists (owner_uid,owner_name,title,description,domain)
        VALUES (?,?,?,?,?)""",
        (uid, username, title, (description or "").strip(), normalize_domain(domain)))
    conn.commit()
    conn.close()
    return cur.lastrowid, ""


def update_list(lid, title, description="", domain="public"):
    title = (title or "").strip()
    if not title:
        return False, "题单标题不能为空"
    conn = db()
    conn.execute("""UPDATE problem_lists SET title=?,description=?,domain=?,
        updated_at=datetime('now','localtime') WHERE id=?""",
        (title, (description or "").strip(), normalize_domain(domain), lid))
    conn.commit()
    conn.close()
    return True, ""


def delete_list(lid):
    conn = db()
    conn.execute("DELETE FROM problem_list_items WHERE list_id=?", (lid,))
    conn.execute("DELETE FROM problem_lists WHERE id=?", (lid,))
    conn.commit()
    conn.close()


def get_list(lid):
    conn = db()
    row = conn.execute("""SELECT l.*,
            COALESCE(u.rating,1500) AS owner_rating,
            COALESCE(u.is_admin,0) AS owner_is_admin,
            COALESCE(u.is_senior,0) AS owner_is_senior
        FROM problem_lists l LEFT JOIN users u ON u.uid=l.owner_uid
        WHERE l.id=?""", (lid,)).fetchone()
    conn.close()
    return row


def list_lists(owner_uid=None, viewer=None):
    conn = db()
    sql = """SELECT l.*,
            COALESCE(u.rating,1500) AS owner_rating,
            COALESCE(u.is_admin,0) AS owner_is_admin,
            COALESCE(u.is_senior,0) AS owner_is_senior,
            (SELECT COUNT(*) FROM problem_list_items i WHERE i.list_id=l.id) AS n_items
        FROM problem_lists l LEFT JOIN users u ON u.uid=l.owner_uid"""
    args = []
    if owner_uid:
        sql += " WHERE l.owner_uid=?"
        args.append(owner_uid)
    sql += " ORDER BY l.updated_at DESC, l.id DESC"
    rows = conn.execute(sql, args).fetchall()
    conn.close()
    return [r for r in rows if can_see(viewer, r["domain"])]


def list_items(lid):
    conn = db()
    rows = conn.execute("""SELECT i.*,p.title,p.difficulty,p.tags,p.domain FROM problem_list_items i
        LEFT JOIN problems p ON p.id=i.problem_id WHERE i.list_id=?
        ORDER BY i.sort_order, i.id""", (lid,)).fetchall()
    conn.close()
    return rows


# 普通用户每题单最多放这么多题（管理员/题管不限）；洛谷也是 50
MAX_LIST_ITEMS = 50


def count_list_items(lid):
    conn = db()
    n = conn.execute("SELECT COUNT(*) FROM problem_list_items WHERE list_id=?", (lid,)).fetchone()[0]
    conn.close()
    return n


def add_list_problem(lid, pid, note="", limit=None):
    conn = db()
    p = conn.execute("SELECT id FROM problems WHERE id=?", (pid,)).fetchone()
    if not p:
        conn.close()
        return False, "题目不存在"
    if conn.execute("SELECT 1 FROM problem_list_items WHERE list_id=? AND problem_id=?",
                    (lid, pid)).fetchone():
        conn.close()
        return False, "该题已在题单中"
    if limit:
        n = conn.execute("SELECT COUNT(*) FROM problem_list_items WHERE list_id=?",
                         (lid,)).fetchone()[0]
        if n >= int(limit):
            conn.close()
            return False, f"每题单最多 {int(limit)} 道题，请分成多个题单"
    nxt = conn.execute("SELECT COALESCE(MAX(sort_order),0)+1 FROM problem_list_items WHERE list_id=?",
                       (lid,)).fetchone()[0]
    conn.execute("INSERT INTO problem_list_items (list_id,problem_id,note,sort_order) VALUES (?,?,?,?)",
                 (lid, pid, (note or "").strip(), nxt))
    conn.execute("UPDATE problem_lists SET updated_at=datetime('now','localtime') WHERE id=?", (lid,))
    conn.commit()
    conn.close()
    return True, ""


def remove_list_problem(lid, pid):
    conn = db()
    conn.execute("DELETE FROM problem_list_items WHERE list_id=? AND problem_id=?", (lid, pid))
    conn.execute("UPDATE problem_lists SET updated_at=datetime('now','localtime') WHERE id=?", (lid,))
    conn.commit()
    conn.close()


def reorder_list_items(lid, ordered_pids):
    """按给定的题号顺序重排题单（只认这个题单里现有的题，其它忽略）。"""
    conn = db()
    have = {r[0] for r in conn.execute(
        "SELECT problem_id FROM problem_list_items WHERE list_id=?", (lid,)).fetchall()}
    seq = [int(x) for x in ordered_pids if str(x).strip().isdigit() and int(x) in have]
    seen, order = set(), []
    for pid in seq:                     # 去重，保持首次出现的位置
        if pid not in seen:
            seen.add(pid)
            order.append(pid)
    for pid in sorted(have - seen):     # 没传的按原顺序补在后面
        order.append(pid)
    for i, pid in enumerate(order):
        conn.execute("UPDATE problem_list_items SET sort_order=? WHERE list_id=? AND problem_id=?",
                     (i + 1, lid, pid))
    conn.execute("UPDATE problem_lists SET updated_at=datetime('now','localtime') WHERE id=?", (lid,))
    conn.commit()
    conn.close()
    return len(order)


def user_ac_pids(uid):
    if not uid:
        return set()
    conn = db()
    rows = conn.execute("SELECT DISTINCT problem_id FROM submissions WHERE uid=? AND status='AC'",
                        (uid,)).fetchall()
    conn.close()
    return {r["problem_id"] for r in rows}


def user_tried_pids(uid):
    """提交过但未通过的题号（用于题单列表区分「未尝试」与「提交未通过」）。

    评测中的和主动取消的不算尝试过，避免把还没出结果的提交标成 ✗。
    """
    if not uid:
        return set()
    conn = db()
    rows = conn.execute(
        "SELECT DISTINCT problem_id FROM submissions "
        "WHERE uid=? AND COALESCE(status,'') NOT IN ('AC','PENDING','CANCELLED')",
        (uid,)).fetchall()
    conn.close()
    return {r["problem_id"] for r in rows}


