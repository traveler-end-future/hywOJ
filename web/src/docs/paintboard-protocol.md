# hywOJ 冬日绘版 · 协议文档

本文档描述 hywOJ 冬日绘版的客户端协议，章节结构参考 LGS Paintboard 2026 API 文档。绘版后端由 Node.js 实现，直接运行在 hywOJ 主服务进程内，前端通过同源路径 `/paint-api/` 访问，因此浏览器侧无需关心部署细节。

## 1. 基本信息

| 项目 | 值 |
| --- | --- |
| 画布尺寸 | 2500 × 500 像素 |
| 色彩模式 | 24 位全彩（RGB24，无 Alpha） |
| 坐标原点 | 左上角，`x ∈ [0, 2499]`，`y ∈ [0, 499]` |
| 字节序 | 小端（little-endian），除特别说明外 |
| 消息上限 | 单条 WebSocket 消息 128 KB（131072 字节），超限以 1009 关闭 |
| 鉴权方式 | Access Key → PaintKey（Token），连接后以认证帧绑定 Token |
| 绘画冷却 | 每个 Token 成功绘画后冷却 **1 秒**，冷却期内返回 `0xEE` |

## 2. 鉴权流程

1. 登录 hywOJ 后调用 `GET /api/paint/my-key` 获取本账号唯一的 **Access Key**（每个账号仅一个，超级管理员可在管理面板签发/撤销）。
2. 用 UID + Access Key 调用 `POST /paint-api/api/auth/gettoken` 换取 **PaintKey（Token）**。后端直接查询主库校验 Access Key，无需内部回调。
3. 建立 WebSocket 连接后，先发送一次**认证帧 `0xFD`**（见 4.2）把 Token 绑定到该连接；之后的绘画包不再携带 Token。Token 无效或已被撤销时，绘画结果返回对应状态码。

> 说明：LGS 官方绘版「仅支持 API 绘画」。hywOJ 绘版既提供页面绘画，也开放下列协议，第三方脚本可直接使用。

## 3. HTTP 接口

以下接口由 hywOJ 主服务在同源路径 `/paint-api/` 下直接提供。

### 3.1 获取画板 `GET /paint-api/api/paintboard/getboard`

返回整块画布的**PNG 图片**（无损压缩，体积远小于原始 RGB24）。

- 响应头：

| 头 | 说明 |
| --- | --- |
| `Content-Type` | `image/png` |
| `X-Width` | 画布宽度，固定 `2500` |
| `X-Height` | 画布高度，固定 `500` |
| `ETag` | `"rev-<tick>"`，画板版本号 |
| `Vary` | `If-None-Match` |

- 响应体：标准 PNG（8 位真彩色 RGB、非隔行），尺寸 `2500 × 500`。浏览器可用 `createImageBitmap` 解码后绘制到同尺寸 canvas，再经 `getImageData` 还原逐像素数据。
- 条件请求：携带 `If-None-Match: "rev-<tick>"`，若版本未变返回 `304 Not Modified`（无响应体）。
- 说明：早期版本返回 `2500 × 500 × 3 = 3,750,000` 字节的裸 RGB24（或 `?enc=zstd` 的 zstd 帧）；现已统一改为 PNG，无需客户端再做压缩协商。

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

hywOJ 主站接口（非代理），需登录。返回 `{ "access_key": "...", "uid": 12345 }`。Access Key 为 **UUID 字符串**格式（`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`）；早期版本签发的 base64url Key 在服务启动时会自动作废并换发为 UUID，旧 Key 不再可用。

### 3.4 管理接口（需「绘版管理」权限）

以下为主站 `/api/admin/paint/*` 接口，拥有「绘版管理」权限（`bit11 = 2048`，超级管理员隐式拥有）的管理员可用，在管理面板「冬日绘版」页签操作，不经过 `/paint-api/`：

| 接口 | 说明 |
| --- | --- |
| `GET /api/admin/paint/status` | 运行状态与数据文件占用 |
| `POST /api/admin/paint/enable` / `disable` | 启用 / 关闭画板（数据保留） |
| `POST /api/admin/paint/reset` | 清零画布与 Token 并重建默认图案 |
| `POST /api/admin/paint/keys/batch` | `{ "uids": [1,2,3] }` 批量获取/签发 Access Key，最多 200 个；已有有效 Key 原样复用，新签发的为 UUID |
| `POST /api/admin/paint/pixels` | `{ "pixels": [[x,y,r,g,b], ...] }` 管理端批量绘制接口，**无 Token、无冷却**，一次最多 10000 像素；写入后同样向所有连接广播 `0xFA`（管理面板页面改用 WS 管理连接直接发送 `0xFE` 帧） |
| `POST /api/admin/paint/image` | `{ "url": "...", "scale": 1, "x": 0, "y": 0 }` 服务端抓取外部图床图片并绘制到画板，仅支持 **PNG / JPEG**，最多 20MB、每边 12000 像素、1600 万像素；无 Token、无冷却，详见 3.5 |

### 3.5 投放外部图床图片 `POST /api/admin/paint/image`

需要登录并拥有「绘版管理」权限，且画板已启用。请求体（JSON）：

```json
{
  "url": "https://example.com/image.png",
  "scale": 1,
  "x": 100,
  "y": 50
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `url` | 是 | 外部图片地址，仅支持 `http://` / `https://`，只接受成品 PNG / JPEG（不支持 SVG / WebP / GIF） |
| `scale` | 否 | 缩放倍数，默认 `1`（原始尺寸）；与 `width` / `height` 同时给出时优先 `width` / `height` |
| `width` / `height` | 否 | 指定目标宽度或高度（按原图比例计算另一边），会受画板尺寸自动等比收缩约束 |
| `x` / `y` | 否 | 左上角坐标；省略时居中，超出画板时自动夹紧到画板范围内 |

行为说明：

- 图片按双线性插值缩放到目标尺寸，超出 `2500 × 500` 时自动等比缩小；半透明像素与当前画板颜色做 Alpha 混合，完全透明像素跳过。
- 与画板已有颜色相同的像素不会重复绘制，写入的像素会立即向所有绘版连接广播 `0xFA`。
- 服务端抓图带 20 秒超时、最多 5 次重定向、20MB 体积上限，并在 DNS 解析与每次重定向后校验目标地址，**禁止访问回环、内网、链路本地、保留组播等非公网地址**，防止 SSRF。
- 成功响应示例：

```json
{
  "url": "https://example.com/image.png",
  "format": "png",
  "source": { "width": 640, "height": 480 },
  "x": 930, "y": 10, "width": 640, "height": 480,
  "painted": 123456,
  "total": 307200
}
```

## 4. WebSocket 协议

### 4.1 连接

- 地址：`ws(s)://<host>/paint-api/api/paintboard/ws`
- 无查询参数。连接建立后服务端周期性发送 `0xFC` Ping，客户端须回复 `0xFB` Pong。跨站 `Origin` 的握手会被拒绝（`403`）。
- 同一连接可连续发送多个包（字节流顺序拼接），服务端逐包解析。
- **单包大小上限 128 KB（131072 字节）**：服务端按此值限制单条 WebSocket 消息，超过时以关闭码 `1009` 断开连接。实际协议包远小于此上限（认证 21 字节、绘画 8 字节、事件 7 字节、结果 3 字节）。
- 为节省带宽，协议采用**连接级鉴权**：Token 只发送一次并绑定到连接，之后每个绘画包**不再重复携带 Token 和 UID**。绘画包 8 字节、事件 7 字节、结果 3 字节。

### 4.2 客户端 → 服务端

**认证 `0xFD`**（共 21 字节，连接后发送一次；重连后需重新发送）

| 偏移 | 长度 | 类型 | 字段 |
| --- | --- | --- | --- |
| 0 | 1 | u8 | 操作码 `0xFD` |
| 1 | 4 | u32 LE | UID |
| 5 | 16 | bytes | Token（UUID 原始 16 字节） |

认证成功前发送的绘画包返回 `0xED`（INVALID_TOKEN）。

> 管理员连接：若 WebSocket 握手携带的同源会话 Cookie 拥有「绘版管理」权限（`bit11`），该连接会被直接标记为管理员连接，可跳过 `0xFD` 认证帧直接发送 `0xFE` 绘画包，且不受 1 秒冷却限制（仍返回 `0xFF` 结果帧并广播 `0xFA`）。握手会校验 `Origin`，跨站连接返回 `403`。
>
> 管理面板「导入本地图片」在浏览器本地解码并缩放图片（不上传原图、不调用服务端抓图接口），按每帧最多 2000 像素拆成多条 `0xFE` 绘画帧，经上述管理员连接逐块写入画板。

**绘画 `0xFE`**（共 8 字节）

| 偏移 | 长度 | 类型 | 字段 |
| --- | --- | --- | --- |
| 0 | 1 | u8 | 操作码 `0xFE` |
| 1 | 3 | u24 LE | 坐标打包值 `packed = (y << 12) ∣ x`（x 12 位、y 9 位） |
| 4 | 1 | u8 | R |
| 5 | 1 | u8 | G |
| 6 | 1 | u8 | B |
| 7 | 1 | u8 | 请求 ID（单字节，0–255 循环，结果帧原样回显） |

**Pong `0xFB`**（共 1 字节）：仅操作码。

### 4.3 服务端 → 客户端

一条 WebSocket 消息中可连续拼接多个包，按字节流顺序解析直到读完。

**绘画事件 `0xFA`**（共 7 字节，广播给所有连接）

| 偏移 | 长度 | 类型 | 字段 |
| --- | --- | --- | --- |
| 0 | 1 | u8 | 操作码 `0xFA` |
| 1 | 3 | u24 LE | 坐标打包值 `packed = (y << 12) ∣ x` |
| 4 | 1 | u8 | R |
| 5 | 1 | u8 | G |
| 6 | 1 | u8 | B |

**绘画结果 `0xFF`**（共 3 字节，仅回给发起绘画的连接）

| 偏移 | 长度 | 类型 | 字段 |
| --- | --- | --- | --- |
| 0 | 1 | u8 | 操作码 `0xFF` |
| 1 | 1 | u8 | 请求 ID（对应绘画包） |
| 2 | 1 | u8 | 状态码（见第 5 节） |

**Ping `0xFC`**（共 1 字节）：仅操作码，客户端须回 `0xFB`。

## 5. 状态码

绘画结果 `0xFF` 中的状态码：

| 值 | 名称 | 含义 |
| --- | --- | --- |
| `0xEF` | OK | 绘画成功 |
| `0xEE` | COOLING | Token 冷却中（距上次成功绘画不足 1 秒） |
| `0xED` | INVALID_TOKEN | 未认证或 Token 无效 / 已撤销 |
| `0xEC` | BAD_REQ | 坐标越界或包格式错误 |

> `0xEB`（FORBIDDEN）、`0xEA`（SERVER_ERR）为预留状态码。

## 6. 关闭码

| 码 | 含义 |
| --- | --- |
| 1009 | 消息超过 128 KB（"Message too big"） |
| 1011 | 服务端处理消息出错（"Server error processing message"） |

## 7. 绘画规则

- 每个 Token 每成功修改 1 个像素后进入 **1 秒冷却**，冷却期内的绘画请求返回 `0xEE`，不会被写入也不会广播。
- 未发送认证帧 `0xFD`（或 Token 无效）的连接无法绘画，返回 `0xED`；只读浏览画板无需认证。
- 禁止绘制违反法律或社会公德的内容；违者将被清除并封禁相关账号/IP。
- 组队请分享 Access Key 而非 Token，以免泄露账号权限。
- 画布长期运行，管理员关闭绘版只停止服务、不清空数据；清零数据需在管理面板显式操作。
