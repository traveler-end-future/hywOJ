# hywOJ v3

一个完整的在线评测系统（OJ）。**后端是 Node.js 22 LTS，前端是 Vite + React 单页应用**，前后端分离但单端口部署，页面切换带淡入 / 滑动 / 模糊转场动画。

系统包含：题库与测试数据、7 种比赛赛制、Virtual Participant（VP）、Hack、Rating 与咕值、讨论区、专栏与题解审核、工单体系、团队、全局搜索、私信与拉黑、通知、完整管理面板（站点设置与友情链接可后台配置）、评测沙箱、数据快照导入导出、在线更新与重启、编号前移，以及基于 ikapb 的「❄ 冬日绘版」像素画板等完整功能。

---

## 1. 一键安装与启动

### Windows

```bat
install.cmd
start.cmd
```

浏览器打开 <http://127.0.0.1:8000/>。

> 系统里同时装有其它版本的 Node.js 时，`start.*` 会优先使用 `install.*` 安装在项目本地 `.node/` 中的 Node 22；若未安装本地版本且系统 Node 不是 22，请先运行 `install.*`。

> **`install.*` 只需执行一次。** 之后每次 `start.*` 都会自动执行 `npm install`（含 devDependencies）、前端 `npm run build` 与冬日绘版 `cargo build --release`；因此 `git pull` 更新代码后直接启动即可，无需重新 installer。

### Linux / macOS

```bash
bash install.sh
bash start.sh
```

`install.*` 会：

1. 在项目本地 `.node/` 安装 **Node.js 22 LTS**（无需管理员权限，不改系统 Node）；
2. 在项目本地 `.rust/` 安装 **Rust 稳定版工具链**（无需 sudo / 管理员权限）；
3. 在 `server/` 与 `web/` 执行 `npm install`；
4. 构建前端到 `web/dist/`，并以 `--release` 编译冬日绘版后端到 `paintboard/target/release/`。

**下载镜像**：安装脚本默认使用国内镜像加速（Node/npm 走 npmmirror，Rust 工具链与 crates.io 走 rsproxy），无需额外配置。如需改用官方源，运行时加 `--official` 参数或设置环境变量 `HYWOJ_MIRROR=0`：

```bat
install.cmd --official
```

```bash
HYWOJ_MIRROR=0 bash install.sh    # 或 bash install.sh --official
```

也可单独覆盖某个源：`HYWOJ_NODE_DIST`、`HYWOJ_NPM_REGISTRY`、`HYWOJ_RUSTUP_BASE`、`HYWOJ_CARGO_INDEX`。

`start.*` 启动 Node 服务；冬日绘版后端（默认 8775 端口）改为由 Node 按后台开关按需拉起与管理，不再由启动脚本直接启动。`npm run dev` 可用于开发模式。

> 首次注册的账号（UID 1）自动成为超级管理员，存储掩码为 `1`（bit0），无需标记其余权限位即拥有全部管理权限。

---

## 2. 技术架构

```
浏览器 ──HTTP──> Node.js 22 (server/src/index.js)
                    ├── /api/* JSON API（自建 Router，无框架依赖）
                    ├── /paint-api/* 反向代理到 Rust 画板（含 WebSocket）
                    ├── better-sqlite3（沿用既有 data/oj.db schema）
                    ├── bubblewrap 沙箱（server/src/sandbox.js）
                    └── 静态托管 web/dist（React SPA）

冬日绘版后端（paintboard/，Rust + Tokio）独立运行在 127.0.0.1:8775，
由 Node 反向代理对外提供，前端不需要直接暴露 8775 端口。
```

| 目录 | 职责 |
| --- | --- |
| `server/src/` | Node 后端入口、数据库、会话、路由、业务核心 |
| `server/src/core/` | 用户、题目、评测、比赛、内容、私信、咕值/Rating、维护模块 |
| `server/src/routes/` | 按功能分组的 `/api/*` 路由 |
| `server/src/permissions.js` | **2^n 位掩码权限定义** |
| `web/src/` | Vite + React 19 SPA、Framer Motion 转场 |
| `web/src/pages/Paintboard.jsx` | ❄ 冬日绘版前端（Canvas + WebSocket + Access Key） |
| `paintboard/` | ikapb Rust 画板后端（画布 2500 × 500、像素协议、快照） |
| `paintboard/static/default-logo.png` | 画板初始图案（500 × 100，等比缩放铺满画布并居中） |
| `server/src/routes/paint.js` | Access Key 签发 / 本地校验、画板启停 / 清零 / 状态接口 |
| `server/src/core/paint-process.js` | 画板子进程管理（pid、启停、清零、内存估算） |
| `toolchain/` | 评测用的 ++C 编译器源码与预编译 exe、ojruns 沙箱入口 |
| `static/` | 兼容旧链接的 CodeMirror / KaTeX 静态资源 |
| `data/` | 运行时数据（SQLite、题目、用户目录），不进仓库 |
| `run/` | 评测临时目录、分片上传、快照，不进仓库 |

单端口部署：非 `/api/` 请求一律返回 SPA 的 `index.html`；`/api/` 返回 JSON；`/healthz` 返回健康检查。

---

## 3. 权限系统：2^n 位掩码

权限不再是分散的 `perm_*` 布尔列，而是用户表中的一个整数 `perm_mask`。每个权限独占一个二进制位，判定用按位与：

```js
(user.perm_mask & PERM_BITS.problem) !== 0
```

| 位 | 数值 | 权限 | 说明 |
| --- | --- | --- | --- |
| 0 | 1 | 超级管理员 | 隐式拥有全部管理权限，**只需这一位，后面的位无需标记** |
| 1 | 2 | 题目管理 | 建题 / 改题 / 删题 / 测试数据 / 题目域 |
| 2 | 4 | 比赛管理 | 创建 / 修改 / 删除比赛、比赛域与榜单 |
| 3 | 8 | 讨论管理 | 站务公告、删帖、置顶、改版 |
| 4 | 16 | 工单&用户管理 | 处理工单、封禁、禁言、处罚 |
| 5 | 32 | 题解审核 | 审核通过 / 驳回题解 |
| 6 | 64 | 重测管理 | 单条 / 批量重测、暂停与强制停止 |
| 7 | 128 | 提交管理 | 删除提交记录 |
| 8 | 256 | 备份权限 | 生成 / 下载全站快照 |
| 9 | 512 | 分配权限 | 分配普通管理权限 |
| 10 | 1024 | 高级管理 | 管理链加权、导入数据与彻底删号（仅超管可授） |

- `bit0`（值 `1`）是超级管理员位：置位后 `hasPerm()` 对所有权限返回真，`effectiveMask()` 返回全掩码 `2047`，但数据库里**只需存 `1`**，其余位保持 0 也可以。
- 首个注册的账号自动写入 `perm_mask = 1`，即超级管理员；不需要把 11 个位全部标上。
- `1 / 256 / 512 / 1024` 只能由超级管理员授予或撤销；其他管理员改动会被静默忽略。UID 1 的掩码本身不可修改。
- 有效掩码 = 超管时为 `2047`（`2^11 - 1`），否则为存储掩码；管理链排位由 `popcount(有效掩码 & 1022)` 与高级管理位共同决定。
- 旧数据自动迁移：首次启动按标记文件做一次性迁移，把改造前的位整体左移一位（`1→2`、`2→4`…），并给 UID 1 / `is_admin` 账号补上超级管理员位；旧 `perm_*` 列继续作为兼容镜像同步。
- API：`GET /api/permissions`、`GET /api/admin/users/:uid/perms`（返回 `mask` 有效值与 `stored_mask` 存储值）、`POST /api/admin/users/:uid/perms`（可提交 `{mask: 1}` 或布尔键）。
- 管理面板的权限弹窗按 `2^n` 显示每一位；超管只需勾选「超级管理员」，掩码显示以 `stored_mask` 为准。

---

## 4. 功能清单

### 4.1 用户与权限

- 注册 / 登录 / 会话 / Cookie / IP 与 UID 段封禁 / 注册开关
- 用户名校验、密码修改、昵称与主页文本、30 天冷却自助改名（同步所有署名与磁盘目录）
- 自助注销申请（生成工单，不直接删数据）
- 管理链、权限位掩码、高级管理、处罚与信用分、封禁显示名
- 批量 UID 操作（封禁 / 解封 / 彻底删除）、批量改名、重置密码、查询同 IP 用户

### 4.2 题目与评测

- 题目 CRUD、题面 Markdown + KaTeX、标签（可搜索选择/手动输入）、难度、域名（public / link / private）
- 测试数据：逐个编辑、ZIP 批量导入、样例与评分配置、时限 / 内存 / 单题分值；普通用户受「整题总时限 ≤ 60s」约束（管理员不受限）
- 提交代码长度 10 ~ 65536 字符，最短防误提、最长防拖慢评测队列
- 题面附件上传 / 下载 / 计数、题目锁、题解通道开关
- 提交、判题队列、多线程 Worker、暂停 / 强制停止 / 取消单条
- C++14 / Python 3 / ++C 三种语言，编译安全校验、代码落地到用户目录
- bubblewrap 沙箱：CPU 计时、VmHWM 内存采样、异常取证日志、fail-closed（无沙箱默认拒绝评测）
- 沙箱自检、异常列表、批量重测任务（按全站 / 题目 / 比赛 / 用户 / 状态）

### 4.3 比赛

- 七种赛制：IOI、OI、ICPC、乐多、AtCoder、Codeforces、IOI（严格）
- 实时 / 隐藏 / 封榜榜单、罚时、递减计分、CF 分值衰减、逐测试点最高分
- 比赛域名、题目分值、VP 虚拟参赛与重置、Hack 与增减分
- Rating Elo 结算、评级标题 / 颜色、历史记录、自动结算
- 咕值五项指标（信用 / 社区 / 比赛 / 练习 / 成就）与排名、用户名颜色
- 比赛期间题解保护（含进行中的 VP）

### 4.4 内容社区

- 讨论区：学术版 / 题目版 / 站务版；站务版仅管理员可发帖、默认不置顶、需手动置顶；作者可删自己的帖子与评论，讨论管理员可删任意帖子/评论并改版（改到题目版填题号），操作后留在管理面板
- `@用户名` 通知：正文中提及的用户按等级 / Rating 上色并链接到个人主页
- 专栏：题解 / 游记 / 其他，审核状态、访问统计、域名控制；列表长文预览在截断处渐隐并给出「查看完整文章」
- 工单：权限变更（可一次多项）、题目完善、公开申请、文章审核、自请禁言、注销、母/子工单；母工单列出全部子工单、子工单回链母工单，整棵树的状态与关单留言同步，关联/解除时双方作者收到提醒；发布者每天可修改自己工单的标题/正文一次（管理员改状态/回复不占额度）
- 站务版帖子可由高级管理 / 超级管理员编辑（普通管理员不可改，避免低级别改写高级公告）；高级管理 / 超级管理员删评论不受管理链限制
- 权限工单审批直接写入位掩码；公开工单审批把题目转为 public
- 题单：创建 / 修改 / 删除 / 条目增删与排序 / 公开或私有
- 团队：每个用户最多创建一个，开放加入或仅限邀请；团长 / 团队管理员维护成员（设为管理员 / 移除），关联团队题库、题单、比赛；团队比赛可一键提交工单申请成为公开赛，关联资源与题目/比赛各自的三档可见性保持一致
- 全局搜索：按用户名 / 昵称 / UID、专栏标题与正文、题号 / 标题 / 标签、比赛、讨论关键字检索，结果按可见性过滤
- 私信：会话、未读数、拉黑关系、发送权限校验、通知

### 4.5 管理与运维

- 管理面板：概览、用户、提交与重测、讨论管理（置顶 / 改版 / 删除）、题解审核、沙箱、快照、更新、编号前移、站点设置
- 提交管理（独立权限）与重测解耦：结果页「删除此提交」、管理面板批量删提交，同时容错清理代码目录；「重测」只看重测权限，两者互不附带，提交管理无权干涉讨论区
- 数据快照：后台打包 `data/` 为 `hywoj_data_YYYY-MM-DD.zip`；支持本地分片上传导入与服务器快照就地导入，导入前后校验 + 旧数据模块级替换
- 在线更新：`git fetch` + `reset --hard`，强制对齐远端，自动原地重载（无需 sudo / systemctl）
- 重启服务：独立入口，带口令确认
- 全站编号前移：用户 / 题目 / 比赛 / 提交 / 讨论 / 文章 / 工单 / 标签 / 题单 ID 压紧为 1..N，并同步引用与磁盘目录
- 沙箱基准与自检、评测队列状态、异常日志
- 分片上传（4 MB/片）、Markdown 预览接口
- 每 IP 令牌桶限流：默认 10 请求/秒，超出返回 429 与 `Retry-After: 1`；静态资源、健康检查、上传与绘版代理不计入。可用 `HYWOJ_RATE_LIMIT`（0 关闭）与 `HYWOJ_RATE_BURST` 调整

### 4.6 ❄ 冬日绘版（ikapb 像素画板）

侧边栏「❄ 冬日绘版」进入，是基于 [ikapb](https://github.com/Ikaleio/ikapb/tree/2026) 的 Rust + Tokio 高性能像素画板，已完整部署在本项目内：

- 画布尺寸 **2500 × 500**（横版），全新初始化时把 `paintboard/static/default-logo.png` 等比缩放铺满画布、水平与垂直居中绘制；该图案只是初始像素，任何人都可以在上面覆盖绘画。恢复已有数据时**不会**重绘初始图案，避免覆盖用户作品。画布方向变更时会自动丢弃旧快照 / WAL（保留 Access Key 数据），重新绘制初始图案。
- 二进制协议实时同步：点击像素后由 WebSocket 广播给所有在线用户；前端支持调色板、自定义颜色、缩放（8% ~ 1200%）与 Shift + 拖拽平移。**单条 WebSocket 消息上限 128 KB**（`config/default.toml` 的 `websocket.max_message_bytes = 131072`），超限连接以 1009 关闭。
- **长期运行与生命周期管理**：画板无开放时间限制（event 起止均为 0），数据持久化到独立目录 `data/paintboard/`（快照 + WAL + tokens.db），与主库 `data/oj.db` 隔离。默认**关闭**，由超级管理员在管理面板 → 「冬日绘版 → 运行状态」中启用 / 关闭 / 清零：
  - **启用**：首次启用会初始化画板数据库并绘制初始图案；Node 拉起 Rust 子进程，端口就绪后开放访问。
  - **关闭**：仅停止 Rust 子进程，**不删除任何数据**；再次启用时从快照 / WAL 恢复原有绘画（含关闭期间的离线数据）。
  - **清零**：二次确认后停止进程、清空 `data/paintboard/`、重新初始化数据库与初始图案；若清零前处于启用状态会自动重启。
  - 侧边栏入口与画板页提示会根据启用状态显示；未启用时访问会提示联系管理员。
- Access Key 已改为**本地签发**，不再依赖洛谷接口：
  - 普通用户：在画板页点击「我的 Access Key」申请，**每人仅一个**，同一 UID 重复申请返回原值；前端自动复制到剪贴板。
  - 超级管理员：管理面板 → 「冬日绘版」分页可为任意 UID 签发**多个** Access Key，签发后自动复制到剪贴板，并支持撤销 / 复制。
  - Rust 后端通过 `HYWOJ_PAINT_VERIFY_TOKEN` 调用 Node 的 `/api/paint/verify` 校验 Key 与 UID，Key 存于 `data/oj.db` 的 `paint_access_keys` 表。

#### 内存占用估算

| 部分 | 计算 | 大小 |
| --- | --- | --- |
| 服务端像素缓冲 `Vec<AtomicU32>` | 2500 × 500 × 4 B | ≈ 4.8 MiB |
| 服务端 RGB24 影子缓冲 | 2500 × 500 × 3 B | ≈ 3.6 MiB |
| 取图 / 快照临时缓冲 | 2500 × 500 × 3 B | ≈ 3.6 MiB（每次请求） |
| 服务端常驻合计 | 上面两项 + 运行时 / 分片 / 缓存 | **约 20 MiB** |
| 浏览器画板缓冲 | 2500 × 500 × 3 B | ≈ 3.6 MiB |
| 浏览器 ImageData / 画布 | 2500 × 500 × 4 B | ≈ 4.8 MiB |
| 浏览器每个标签页合计 | 上面两项 | **约 9 MiB** |
| 磁盘快照 | 8 份 × 3.6 MiB | ≈ 29 MiB（WAL 与 tokens.db 另计） |

实际数值可在管理面板「运行状态」卡片实时查看（`GET /api/admin/paint/status`）。

---

## 5. 主要 API

所有接口以 `/api` 为前缀，JSON 请求 / 响应，会话使用 `HttpOnly` Cookie `oj_token`。

| 分组 | 示例 |
| --- | --- |
| 站点与账号 | `GET /api/site`、`POST /api/auth/register|login|logout`、`GET/PUT /api/me` |
| 权限 | `GET /api/permissions`、`GET/POST /api/admin/users/:uid/perms` |
| 题目 | `GET/POST /api/problems`、`GET/PUT/DELETE /api/problems/:pid`、测试点与附件接口 |
| 提交与评测 | `POST /api/submit`、`GET /api/submissions/:sid`、`POST /api/admin/rejudge/*` |
| 比赛 | `GET/POST /api/contests`、`/:cid/standings`、VP、Hack |
| 内容 | `/api/discussions`、`/api/articles`、`/api/tickets`、`/api/problem-lists` |
| 团队 | `GET/POST /api/teams`、`/api/teams/:id/{join,leave,members,problems,lists,contests}`、`/api/teams/:id/contests/:cid/apply-public` |
| 搜索 | `GET /api/search?q=关键字` |
| 私信 | `/api/messages`、`/api/blocks` |
| 维护 | `/api/admin/snapshots*`、`/api/admin/update*`、`/api/admin/shift-ids`、`/api/admin/sandbox*` |
| 新增功能 | `/api/me/guzhi`、`/api/guzhi`、`/api/me/rating-history`、`/api/admin/users/uid-bulk` |

健康检查：`GET /healthz`。

---

## 6. 配置

环境变量（均可不设）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HYWOJ_PORT` | `8000` | 监听端口 |
| `HYWOJ_PUBLIC` | `0` | 公共模式 |
| `HYWOJ_ALLOW_UNSANDBOXED` | `0` | 无沙箱评测（仅本地开发，勿用于公网） |
| `HYWOJ_JUDGE_WORKERS` | CPU 核数一半 | 评测并发数 |
| `HYWOJ_SUBMIT_GAP` | `5` | 两次提交最小间隔（秒） |
| `HYWOJ_MAX_UPLOAD_MB` | `1024` | 单片上传上限 |
| `HYWOJ_IMPORT_MAX_MB` | `0` | 快照上传上限（0 = 不限） |
| `HYWOJ_UPDATE_REPO` | 本仓库 | 在线更新仓库 |
| `HYWOJ_UPDATE_BRANCH` | `main` | 在线更新分支 |
| `HYWOJ_RESTART_CMD` | 空 | 外部重启命令；空则用 Node 原地重启 |
| `HYWOJ_UPDATE_AUTORELOAD` | `1` | 更新后是否自动重载 |
| `HYWOJ_PAINT_PORT` | `8775` | Rust 画板后端监听端口 |
| `paint_enabled`（settings 表） | `0` | 画板启用开关，由管理面板控制；不再使用环境变量 |
| `HYWOJ_PAINT_VERIFY_TOKEN` | `hywoj-paint-local` | Node 与 Rust 之间的 Access Key 校验令牌（两边必须一致） |

画板后端配置文件为 `paintboard/config/default.toml`，其中 `access_key_verify_token` 需与 `HYWOJ_PAINT_VERIFY_TOKEN` 一致，`default_image` 指定初始图案路径。

服务端本身只需 Node.js 22，无 Python 依赖。评测语言工具链另需 `g++`（C++14 提交）、`python3`（Python 3 提交）与 `bubblewrap`（Linux 沙箱），并执行 `toolchain/build_cqq.sh` 生成 `++g` 与 `ojruns`；细节见 [`toolchain/README.md`](toolchain/README.md)。Windows 下沙箱默认拒绝评测，本地开发可设 `HYWOJ_ALLOW_UNSANDBOXED=1`，但不要对外暴露。

---

## 7. 数据与兼容性

- 数据库路径 `data/oj.db`，由 `better-sqlite3` 直接读写；新增列通过幂等迁移补齐，既有库可直接沿用。
- `perm_mask` 是权限权威列；旧 `perm_*` 列镜像保留，历史数据首次启动自动折算。
- 快照包结构固定为 `data/oj.db` + `data/problems/` + `data/users/`。
- 导入前会校验 ZIP 路径安全与 SQLite 完整性；失败时保持现有数据不变。
- `data/`、`run/`、`node_modules/`、`web/dist/`、`.node/` 均在 `.gitignore` 中。

---

## 8. 安全约定

- 所有管理接口按位掩码校验，超管专属位不可被二次分配。
- 管理链要求严格高于目标用户；UID 1 不可被任何非超管操作。
- 跨站 POST 检查 `Origin`；Cookie `HttpOnly` + `SameSite=Lax`，HTTPS 反代下加 `Secure`。
- 在线更新只接受 `https://` / `ssh://` / `git@` / 本地绝对路径，拒绝以 `-` 开头的参数。
- 快照导入与在线更新均需中文口令确认。
- 评测在 Linux 下强制走 bubblewrap，异常会写入 `data/sandbox_anomalies.log`。

---

## 9. 开发

```bash
cd server && npm install && npm start   # 后端，默认 8000
cd web && npm install && npm run dev    # 前端开发服务器，代理 /api
```

提交前检查：

```bash
for f in $(find server/src -name '*.js'); do node --check "$f"; done
cd web && npm run build
```

运行、部署与 PR 均以 Node.js + React 版本为准。
