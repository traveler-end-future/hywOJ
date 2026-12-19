# AGENTS.md

## 项目概览
- hywOJ v3：Node.js 22（ESM，无 Web 框架、自建 `Router`）+ `better-sqlite3` 后端；React 19 + Vite SPA 前端；单端口（默认 8000），非 `/api/*` 请求回退到 `web/dist/index.html`。
- 后端入口 `server/src/index.js`：初始化数据库、注册全部 `register*Routes`、处理 `/paint-api/*`、`/api/ws`、静态文件、限流与 Cap 人机验证。**新增路由模块必须在 `index.js` 注册。**
- 业务逻辑在 `server/src/core/`，HTTP 路由在 `server/src/routes/`；权限定义在 `server/src/permissions.js`。
- `server/src/core/runner.js` 是无数据库依赖的评测核心，独立评测节点 `server/src/judge-node.js` 直接复用它（节点机不安装 `better-sqlite3`、无前端/数据库）。不要把 `db.js` 或站点模块引入 `runner.js`。
- 前端路由集中在 `web/src/App.jsx`（按页面懒加载）；`web/src/api.js` 封装 `/api` 请求；全站共用 `web/src/ws.js` 的单条 WebSocket。
- `data/`（含 `data/oj.db`）与 `run/` 是运行时数据，已被 `.gitignore` 排除；不要提交或随意删除。

## 常用命令
```bash
cd server && npm install && npm start    # 启动后端 :8000
cd server && npm run dev                 # node --watch 后端
cd web && npm install && npm run dev     # Vite 开发服务器，代理 /api -> :8000
cd web && npm run build                  # vite build + precompress 生成 .br/.gz
```

- 必须使用 Node.js 22；项目可能自带 `.node/bin/node`（`start.sh` 会优先使用）。
- 生产 systemd 单元 `hywoj.service` 直接运行 `node server/src/index.js`，**不会自动构建前端**；改前端后必须执行 `cd web && npm run build`。
- `bash start.sh` 每次启动都会重新 `npm install` 并构建前端；`bash install.sh` 是一次性安装并覆盖 systemd 单元。Windows 用 `start.cmd`（`--build` 才重建前端）。
- 没有 lint/typecheck 脚本。提交前检查：
```bash
for f in $(find server/src -name '*.js'); do node --check "$f"; done
cd web && npm run build
```
- 测试用 Node 内置测试运行器：
```bash
cd server && npm test                              # 全部
cd server && node --test test/xxx.test.js          # 单个文件
cd server && node --test --test-name-pattern='...' test/xxx.test.js
```

## 重要约束与坑
- **测试直接读写真实的 `data/oj.db`**（`DB_PATH` 固定，无独立测试库）。部分测试会向库中插入并清理临时用户/题目/设置；运行前先备份数据库，不要在生产数据上直接跑全套测试。
- 数据库迁移：表结构在 `server/src/db.js` 的 `SCHEMA`，新列加入 `MIGRATIONS`（启动时按 `PRAGMA table_info` 幂等 `ALTER TABLE`）。直接导入 `db` 的测试/脚本需先调用 `initDb()`。
- 权限权威来源是 `users.perm_mask` 的 `2^n` 位掩码（见 `server/src/permissions.js`）；旧的 `perm_*` 与 `is_senior` 只是兼容镜像。路由中用 `hasPerm(user, 'xxx')` / `needPerm`，不要新增基于旧布尔列的判断。超级管理员位是 `1`，隐式拥有全部权限。新增权限位需同步 `PERMISSIONS`/掩码与 README。
- 安全边界：非 GET 的 `/api` 请求校验 `Origin`；管理接口必须做权限校验；内容归属转移的表名/列名白名单在 `server/src/core/ownership.js`，禁止接受前端传入任意表名；静态资源只能经 `server/src/static.js` 的白名单根目录解析，勿绕过路径校验。
- 评测沙箱：Linux 上强制使用 bubblewrap（`server/src/sandbox.js`）；缺少 `toolchain/ojruns` 时 fail-closed（返回 126）。`HYWOJ_ALLOW_UNSANDBOXED=1` 仅限本地开发，勿用于公网。工具链需 `g++`、`gcc`、`python3`；首次部署/改动 `toolchain/` 后执行：
```bash
gcc -O2 -o toolchain/ojruns toolchain/ojruns.c
sh toolchain/build_cqq.sh
```
- 前端构建产物由 `web/scripts/precompress.mjs` 预压缩为 `.br`/`.gz`，服务端会优先直接发送这些文件。
- 站点文案、错误提示与主要注释使用中文，保持一致。`install.cmd` / `start.cmd` 需保持 ANSI/GBK 编码（勿存成 UTF-8），其余源码按 `.gitattributes` 使用 LF（`.bat`/`.cmd` 为 CRLF）。
