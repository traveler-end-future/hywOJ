# hywOJ v3

一个完整的在线评测系统（OJ）。**后端是 Node.js 22 LTS，前端是 Vite + React 单页应用**，前后端分离但单端口部署，页面切换带淡入 / 滑动 / 模糊转场动画。

系统包含：题库与测试数据、7 种比赛赛制、Virtual Participant（VP）、Hack、Rating 与咕值、讨论区、专栏与题解审核、工单体系、私信与拉黑、通知、完整管理面板、bubblewrap 评测沙箱、数据快照导入导出、在线更新与重启、编号前移等完整功能。

---

## 1. 一键安装与启动

### Windows

```bat
install.cmd
start.cmd
```

浏览器打开 <http://127.0.0.1:8000/>。

### Linux / macOS

```bash
bash install.sh
bash start.sh
```

`install.*` 会：

1. 在项目本地 `.node/` 安装 **Node.js 22 LTS**（无需管理员权限，不改系统 Node）；
2. 在 `server/` 与 `web/` 执行 `npm install`；
3. 构建前端到 `web/dist/`。

`start.*` 启动 Node 服务；`npm run dev` 可用于开发模式。

> 首次注册的账号（UID 1）自动成为超级管理员，存储掩码为 `1`（bit0），无需标记其余权限位即拥有全部管理权限。

---

## 2. 技术架构

```
浏览器 ──HTTP──> Node.js 22 (server/src/index.js)
                    ├── /api/* JSON API（自建 Router，无框架依赖）
                    ├── better-sqlite3（沿用既有 data/oj.db schema）
                    ├── bubblewrap 沙箱（server/src/sandbox.js）
                    └── 静态托管 web/dist（React SPA）
```

| 目录 | 职责 |
| --- | --- |
| `server/src/` | Node 后端入口、数据库、会话、路由、业务核心 |
| `server/src/core/` | 用户、题目、评测、比赛、内容、私信、咕值/Rating、维护模块 |
| `server/src/routes/` | 按功能分组的 `/api/*` 路由 |
| `server/src/permissions.js` | **2^n 位掩码权限定义** |
| `web/src/` | Vite + React 19 SPA、Framer Motion 转场 |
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

- 题目 CRUD、题面 Markdown + KaTeX、标签、难度、域名（public / link / private）
- 测试数据：逐个编辑、ZIP 批量导入、样例与评分配置、时限 / 内存 / 单题分值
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

- 讨论区：学术版 / 题目版 / 站务版、置顶、改版、回复、@提及通知
- 专栏：题解 / 游记 / 其他，审核状态、访问统计、域名控制
- 工单：权限变更（可一次多项）、题目完善、公开申请、文章审核、自请禁言、注销、子工单
- 权限工单审批直接写入位掩码；公开工单审批把题目转为 public
- 题单：创建 / 修改 / 删除 / 条目增删与排序 / 公开或私有
- 私信：会话、未读数、拉黑关系、发送权限校验、通知

### 4.5 管理与运维

- 管理面板：概览、用户、提交、题解审核、沙箱、快照、更新、编号前移、站点设置
- 数据快照：后台打包 `data/` 为 `hywoj_data_YYYY-MM-DD.zip`；支持本地分片上传导入与服务器快照就地导入，导入前后校验 + 旧数据模块级替换
- 在线更新：`git fetch` + `reset --hard`，强制对齐远端，自动原地重载（无需 sudo / systemctl）
- 重启服务：独立入口，带口令确认
- 全站编号前移：用户 / 题目 / 比赛 / 提交 / 讨论 / 文章 / 工单 / 标签 / 题单 ID 压紧为 1..N，并同步引用与磁盘目录
- 沙箱基准与自检、评测队列状态、异常日志
- 分片上传（4 MB/片）、Markdown 预览接口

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
