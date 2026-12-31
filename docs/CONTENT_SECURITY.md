# 内容安全接入说明（1.0.0 审核整改）

这次审核未通过的原因是「图片处理」功能需要接入微信内容安全 API。整改后，**用户选中的图片必须先通过微信官方内容安全检测，才能进入预览、压缩或保存流程**；检测未通过或服务异常时一律不放行。

## 用户实际看到什么

1. 选图（相册 / 相机 / 微信聊天导入）后，按钮显示「安全检测中…」。
2. 每张图先上传一份临时检测副本，再调用微信 `security.mediaCheckAsync`（2.0，异步）。
3. 客户端轮询结果（约 800ms 一次，最长 45 秒）：
   - `pass`：图片才被加入列表，显示缩略图、预览、压缩、保存；
   - `risky` / `review`：不加入列表，只提示「图片含违规信息，无法处理。」；
   - 超时、网络或服务异常：不加入列表，提示「安全检测未完成，请稍后重试」。
4. 检测副本在微信返回结果后由回调云函数从云存储删除；压缩仍然在手机本机完成，压缩结果不会上传。

> 检测接口是异步的：微信结果会推送到消息接收云函数，客户端只查询结论，不直接相信客户端传来的任何状态。

## 云函数（`cloudfunctions/`）

### 1. `contentCheck`（小程序端调用）

- 权限：`cloudfunctions/contentCheck/config.json` 声明 `security.mediaCheckAsync` openapi 权限。
- `action: 'submit'`：
  - 参数 `fileID`：客户端上传到云存储 `content-check/...` 的临时检测副本；
  - 用 `cloud.getTempFileURL` 换取微信检测服务器可下载的 HTTPS URL；
  - 以小程序用户 `OPENID` 调用 `cloud.openapi.security.mediaCheckAsync({ openid, scene: 1, version: 2, mediaUrl, mediaType: 2 })`；
  - 将 `traceId / openid / fileID / status: 'pending'` 写入云数据库集合 `content_checks`，返回 `traceId`。
- `action: 'query'`：
  - 按 `traceId + openid` 查询 `content_checks`；
  - 只返回 `pending / pass / blocked / error` 之一，不返回命中标签或具体分类。

### 2. `contentCheckCallback`（微信消息推送调用，禁止小程序端直接调用）

- 接收微信「云函数消息推送」中的 `wxa_media_check` 事件。
- 解析 `event.trace_id`、`event.errcode`、`event.result.suggest`：
  - `errcode === 0 && suggest === 'pass'` → `pass`；
  - `errcode === 0 && (suggest === 'risky' || suggest === 'review')` → `blocked`；
  - 其他（含下载失败等）→ `error`。
- 更新 `content_checks` 对应记录，并调用 `cloud.deleteFile` 删除临时检测副本。
- 建议在云开发控制台给此函数配置安全规则，禁止小程序端调用（`invoke: false`），它只作为消息推送接收函数。

## 数据库

集合名：`content_checks`。

| 字段 | 说明 |
|---|---|
| `traceId` | `mediaCheckAsync` 唯一请求标识 |
| `openid` | 提交检测的小程序用户，用于查询隔离 |
| `fileID` | 临时检测副本的云存储 fileID（用于回调后删除） |
| `status` | `pending` / `pass` / `blocked` / `error` |
| `platformSuggest` | 微信回调的原始 `suggest` 枚举，仅服务端保存 |
| `createdAt` / `updatedAt` | 云数据库 serverDate |
| `fileDeleted` | 临时检测副本是否已经删除 |

**权限建议：仅云函数/管理端可读可写，小程序客户端不可直接读写该集合**（客户端只通过 `contentCheck` 云函数查询）。首次 `submit` 时云函数会尝试自动创建集合，但建议提前在云开发控制台手动创建并设置权限。

## 部署步骤（微信开发者工具）

1. 用微信开发者工具打开 `H:\小程序`，进入「云开发」，创建或选择一个云环境。当前 `app.js` 的 `wx.cloud.init({ traceUser: false })` 使用默认云环境；若有多个环境，改成 `wx.cloud.init({ env: '<你的环境ID>', traceUser: false })`。
2. 云开发 → 数据库 → 新建集合 `content_checks`，权限设为仅管理端可读写（或自定义为禁止客户端读写）。
3. 右键 `cloudfunctions/contentCheck` → **上传并部署：云端安装依赖**。
4. 右键 `cloudfunctions/contentCheckCallback` → **上传并部署：云端安装依赖**。
5. 云开发控制台 → 设置 → 其他设置 → 消息推送：
   - 推送模式选择「云函数」；
   - 新增一条：消息类型 `event`，事件类型 `wxa_media_check`，选择云函数 `contentCheckCallback`，启用。
   - 同一个 `<event, wxa_media_check>` 只能推到一个环境的一个云函数。
6. 确认 `content_checks` 已出现数据：在模拟器/真机选择一张正常图片，应看到云函数日志出现 `traceId`，随后客户端通过检测；再确认 `contentCheckCallback` 被触发、记录状态变为 `pass`。
7. 若要验证拒绝路径：使用一张平台会判定为违规的测试图（不要用真人隐私照片）；界面应只提示「图片含违规信息，无法处理。」

## 代码位置

- `app.js`：云开发初始化。
- `utils/content-security.js`：上传检测副本、提交检测、轮询结果、失败关闭；超时/异常会 reject，页面按未通过处理。
- `pages/index/index.js`：选图后先做内容安全检测，通过才进入 `images`；`onCompress`、`onPreviewImage`、`onSave` 对 `safetyStatus !== 'passed'` 的图片直接拒绝。
- `cloudfunctions/contentCheck/`：提交与查询云函数。
- `cloudfunctions/contentCheckCallback/`：微信 `wxa_media_check` 消息推送回调云函数。

## 隐私与数据

- 选图后，为完成微信要求的内容安全检测，**一张临时检测副本会上传到微信云开发存储**；它只用于调用微信官方检测接口，检测结果返回后即删除。
- 压缩仍在手机本机进行，压缩后的图片不上传；没有自建后端、没有登录、没有其他云存储用途。
- 已把用户可见隐私文案改为「压缩在本机完成 · 上传仅用于安全检测」。提审前还要在微信公众平台的「用户隐私保护指引」中同步说明：选中的照片/视频信息会用于图片压缩与内容安全检测。

## 已知限制

- 单张图片要 ≤ 10MB 才能提交 `mediaCheckAsync`；超过时检测会失败并按未通过处理，建议压缩源图或更换图片。
- 微信异步结果官方口径为最长 30 分钟推送；客户端等待 45 秒后会提示稍后重试，已提交的检测副本仍会由回调云函数在结果送达时删除。
- 未在无云环境的机器上验证 `mediaCheckAsync` 真实回执；必须实际部署云函数、配置消息推送并在真机选中图片验证后再提交审核。`npm test` 已覆盖内容安全通过/拒绝/超时/服务异常时的前端行为（mock 模式）。
