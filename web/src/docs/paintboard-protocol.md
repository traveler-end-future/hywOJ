# hywOJ 冬日绘版 · 协议文档

本文档描述 hywOJ 冬日绘版的客户端协议，章节结构参考 LGS Paintboard 2026 API 文档。绘版后端为 ikapb（Rust），前端通过同源反向代理 `/paint-api/` 访问，因此浏览器侧无需关心后端真实端口。

## 1. 基本信息

| 项目 | 值 |
| --- | --- |
| 画布尺寸 | 2500 × 500 像素 |
| 色彩模式 | 24 位全彩（RGB24，无 Alpha） |
| 坐标原点 | 左上角，`x ∈ [0, 2499]`，`y ∈ [0, 499]` |
| 字节序 | 小端（little-endian），除特别说明外 |
| 消息上限 | 单条 WebSocket 消息 128 KB（131072 字节），超限以 1009 关闭 |
| 鉴权方式 | Access Key → PaintKey（Token），绘画请求携带 Token |

## 2. 鉴权流程

1. 登录 hywOJ 后调用 `GET /api/paint/my-key` 获取本账号唯一的 **Access Key**（每个账号仅一个，超级管理员可在管理面板签发/撤销）。
2. 用 UID + Access Key 调用 `POST /paint-api/api/auth/gettoken` 换取 **PaintKey（Token）**。后端会回调 hywOJ 的 `/api/paint/verify` 校验 Access Key 是否有效。
3. 建立 WebSocket 连接，在绘画包中携带该 Token。Token 无效或已被撤销时，绘画结果返回对应状态码。

> 说明：LGS 官方绘版「仅支持 API 绘画」。hywOJ 绘版既提供页面绘画，也开放下列协议，第三方脚本可直接使用。

## 3. HTTP 接口

以下接口经同源代理 `/paint-api/` 转发到绘版后端（页面直接访问时省略该前缀亦可，取决于部署）。

### 3.1 获取画板 `GET /paint-api/api/paintboard/getboard`

返回整块画布的像素数据。

- 响应头：

| 头 | 说明 |
| --- | --- |
| `Content-Type` | `application/octet-stream` |
| `X-Width` | 画布宽度，固定 `2500` |
| `X-Height` | 画布高度，固定 `500` |
| `X-Pixel-Format` | 固定 `RGB24` |
| `ETag` | `"rev-<tick>"`，画板版本号 |
| `X-Encoded` | 仅 `?enc=zstd` 时出现，值 `zstd` |

- 响应体：`2500 × 500 × 3 = 3,750,000` 字节，按行优先排列，每像素 3 字节 `R G B`。索引 `idx = (y * 2500 + x) * 3`。
- 条件请求：携带 `If-None-Match: "rev-<tick>"`，若版本未变返回 `304 Not Modified`（无响应体）。
- 压缩：加查询参数 `?enc=zstd` 时响应体为 zstd 帧，并附加 `X-Encoded: zstd`。

### 3.2 获取 Token `POST /paint-api/api/auth/gettoken`

请求体（JSON）：

```json
{ "uid": 12345, "access_key": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" }
```

成功响应（HTTP 200）：

```json
{ "code": 200, "data": { "token": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" } }
```

失败响应（HTTP 403）：

```json
{ "code": 403, "data": { "error": "INVALID_ACCESS_KEY" } }
```

`error` 可能值：`MISSING_ACCESS_KEY`、`INVALID_ACCESS_KEY`、`BANNED_UID`、`UNKNOWN_ERROR`。

### 3.3 账号 Access Key `GET /api/paint/my-key`

hywOJ 主站接口（非代理），需登录。返回 `{ "access_key": "...", "uid": 12345 }`。

## 4. WebSocket 协议

### 4.1 连接

- 地址：`ws(s)://<host>/paint-api/api/paintboard/ws`
- 查询参数（均可省略）：

| 参数 | 取值 | 说明 |
| --- | --- | --- |
| `enc` | `zstd` | 请求服务端发送 zstd 压缩的 tick 帧（0xF7） |
| `dict` | 字典 ID（整数） | 配合 `enc=zstd` 使用；单独传 `dict` 不会启用压缩 |
| `readonly` | `1` | 只读模式，只接收画板事件 |
| `writeonly` | `1` | 只写模式，不接收画板事件；与 `readonly` 互斥 |
| `watch_ips` | IP 地址 | 可重复，仅推送来自这些 IP 的绘画事件 |

- 连接建立后服务端会周期性发送 `0xFC` Ping；客户端须回复 `0xFB` Pong，超时将被关闭（1001）。
- 协商 `enc=zstd` 时，服务端在开始推送前先发一帧 `0xF6` 字典帧。

### 4.2 客户端 → 服务端

**绘画 `0xFE`**（共 31 字节）

| 偏移 | 长度 | 类型 | 字段 |
| --- | --- | --- | --- |
| 0 | 1 | u8 | 操作码 `0xFE` |
| 1 | 2 | u16 LE | x 坐标 |
| 3 | 2 | u16 LE | y 坐标 |
| 5 | 1 | u8 | R |
| 6 | 1 | u8 | G |
| 7 | 1 | u8 | B |
| 8 | 3 | u8×3 | UID 低 3 字节（小端） |
| 11 | 16 | bytes | Token（UUID 原始 16 字节） |
| 27 | 4 | u32 LE | 请求 ID（原样回显） |

**Pong `0xFB`**（共 1 字节）：仅操作码。

### 4.3 服务端 → 客户端

一条 WebSocket 消息中可连续拼接多个包，按字节流顺序解析直到读完。

**绘画事件 `0xFA`**（共 8 字节）

| 偏移 | 长度 | 类型 | 字段 |
| --- | --- | --- | --- |
| 0 | 1 | u8 | 操作码 `0xFA` |
| 1 | 2 | u16 LE | x 坐标 |
| 3 | 2 | u16 LE | y 坐标 |
| 5 | 1 | u8 | R |
| 6 | 1 | u8 | G |
| 7 | 1 | u8 | B |

**绘画结果 `0xFF`**（共 6 字节）

| 偏移 | 长度 | 类型 | 字段 |
| --- | --- | --- | --- |
| 0 | 1 | u8 | 操作码 `0xFF` |
| 1 | 4 | u32 LE | 请求 ID（对应绘画包） |
| 5 | 1 | u8 | 状态码（见第 5 节） |

**Ping `0xFC`**（共 1 字节）：仅操作码，客户端须回 `0xFB`。

**字典帧 `0xF6`**（长度可变）

| 偏移 | 长度 | 类型 | 字段 |
| --- | --- | --- | --- |
| 0 | 1 | u8 | 操作码 `0xF6` |
| 1 | 4 | u32 LE | 字典 ID |
| 5 | 4 | u32 LE | 字典字节数 N |
| 9 | N | bytes | 字典数据 |

**压缩 tick 帧 `0xF7`**（长度可变）

| 偏移 | 长度 | 类型 | 字段 |
| --- | --- | --- | --- |
| 0 | 1 | u8 | 操作码 `0xF7` |
| 1 | 8 | u64 LE | tick 序号 |
| 9 | 2 | u16 LE | 分片序号 |
| 11 | 2 | u16 LE | 分片总数 |
| 13 | 4 | u32 LE | 解压后原始长度 |
| 17 | 1 | u8 | 标志位 |
| 18 | ... | bytes | zstd 压缩数据（解压后为若干 `0xFA` 事件拼接） |

## 5. 状态码

绘画结果 `0xFF` 中的状态码：

| 值 | 名称 | 含义 |
| --- | --- | --- |
| `0xEF` | OK | 绘画成功 |
| `0xEE` | COOLING | Token 冷却中 |
| `0xED` | INVALID_TOKEN | Token 无效 |
| `0xEC` | BAD_REQ | 请求格式错误 |
| `0xEB` | FORBIDDEN | 无权限 |
| `0xEA` | SERVER_ERR | 服务器内部错误 |
| `0xE9` | RATE_LIMITED | 触发频率限制 |

## 6. 关闭码

| 码 | 含义 |
| --- | --- |
| 1001 | Ping 超时（"Ping timeout"） |
| 1002 | 协议违规（"Protocol violation"） |
| 1008 | 单 IP 连接数超限（"IP connection limit exceeded"） |
| 1009 | 消息超过 128 KB（"Message too big"） |
| 1011 | 服务端处理消息出错（"Server error processing message"） |

## 7. 绘画规则

- 每个 PaintKey 每成功修改 1 个像素后进入冷却，冷却时长由服务端配置决定（当前默认 0，即无冷却）。
- 禁止绘制违反法律或社会公德的内容；违者将被清除并封禁相关账号/IP。
- 组队请分享 Access Key 而非 Token，以免泄露账号权限。
- 画布长期运行，管理员关闭绘版只停止进程、不清空数据；清零数据需在管理面板显式操作。
