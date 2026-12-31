# 内容安全接入说明（自建后端版）

这次审核未通过的原因是「图片处理」功能需要接入微信内容安全 API。整改后，**用户选中的图片必须先通过微信官方内容安全检测，才能进入预览、压缩或保存流程**；检测未通过或服务异常时一律不放行。

> 本版本使用 Tailscale 中已存在的 `wildyouth-api` 服务器（Node.js + nginx），**不使用微信云开发，也没有创建付费云环境**。后端代码在 `server/alay-api/`，公网地址是 `https://wildyouth.cn/alay-api/`。

## 用户实际看到什么

1. 选图（相册 / 相机 / 微信聊天导入）后，按钮显示「安全检测中…」。
2. 每张图先通过 `wx.uploadFile` 上传一份临时检测副本到 `https://wildyouth.cn/alay-api/upload`，随后由服务端调用微信 `security.mediaCheckAsync`（2.0，异步）。
3. 客户端通过 `wx.request` 轮询结果（约 800ms 一次，最长 45 秒）：
   - `pass`：图片才被加入列表，显示缩略图、预览、压缩、保存；
   - `risky` / `review`：不加入列表，只提示「图片含违规信息，无法处理。」；
   - 超时、网络或服务异常：不加入列表，提示「安全检测未完成，请稍后重试」。
4. 检测副本在微信通过消息推送返回结果后由服务端删除；压缩仍然在手机本机完成，压缩结果不会上传。

> 检测接口是异步的：微信结果会推送到消息接收地址，客户端只查询结论，不直接相信客户端传来的任何状态。

## 自建后端（`server/alay-api/`）

部署位置：`/opt/alay-api`，systemd 服务名 `alay-api`，监听 `127.0.0.1:18177`，nginx 通过 `/alay-api/` 反向代理到该端口。

### 接口

| 接口 | 调用方 | 说明 |
|---|---|---|
| `POST /alay-api/session` | 小程序 | 用 `wx.login` 的 code 调微信 `jscode2session` 换取 `openid`；后端用 HMAC 签发 2 小时会话 token |
| `POST /alay-api/upload` | 小程序（带 X-Alay-Token） | 接收 JPG/PNG 临时检测副本，识别真实文件头，上限 12 MB，返回随机 `fileToken` |
| `POST /alay-api/check/submit` | 小程序 | 服务端用 access_token 调 `POST https://api.weixin.qq.com/wxa/media_check_async`：`media_url` 指向临时副本，`media_type=2`（图片）、`version=2`、`scene=1`、`openid` 为用户本次登录 openid |
| `POST /alay-api/check/query` | 小程序 | 按 `traceId + openid` 返回 `pending / pass / blocked / error`，不返回任何命中标签或分类 |
| `GET /alay-api/file/:token` | 微信检测服务器 | 临时检测副本下载地址；token 为 48 位随机十六进制，不列目录、不缓存 |
| `GET / POST /alay-api/wechat/push` | 微信消息推送 | GET 校验 echostr；POST 接收 `wxa_media_check` 结果，支持明文、兼容模式或加密模式（AES） |
| `GET /alay-api/health` | 排查 | 健康检查，不返回任何密钥 |

### 数据与安全

- AppSecret、Session HMAC 密钥、消息推送 Token 和 EncodingAESKey 只放在服务器 `/opt/alay-api/.env`（权限 600，属主 ubuntu），**不入代码仓库、不写进小程序包**。
- 临时图片和检测状态存放在 `/opt/alay-api/data/`，由 nginx 后的 Node 服务本地读写；没有第三方云存储，也没有使用业务数据库。
- 每个 `traceId` 记录关联 `openid`，小程序查询时只能读取自己提交的检测记录。
- 微信结果推送处理后把状态写为 `pass / blocked / error`，并删除临时检测副本；服务每 30 分钟清理过期临时文件（临时副本约 2 小时、检测记录 7 天后清理）。
- `error` / 网络失败 / 超时一律按未通过处理，页面不会放行图片。

## 消息推送配置

在微信公众平台 → 开发管理 → 开发设置 → 消息推送：

- URL：`https://wildyouth.cn/alay-api/wechat/push`
- Token、EncodingAESKey：与服务器 `.env` 的 `WECHAT_PUSH_TOKEN`、`WECHAT_AES_KEY` 一致
- 消息加密方式：可选用 AES 安全模式（后端同时兼容明文）
- 事件类型：`wxa_media_check`
- 微信是异步推送，结果最长官方口径约 30 分钟；客户端轮询 45 秒超时后会提示稍后重试。

## 合法域名

微信公众平台 → 开发管理 → 开发设置 → 服务器域名：

- request 合法域名：`https://wildyouth.cn`
- uploadFile 合法域名：`https://wildyouth.cn`

这两处和「用户隐私保护指引」都需要在后台同步配置；小程序端 `utils/content-security.js` 的 `CONTENT_API_BASE` 指向 `https://wildyouth.cn/alay-api`。

## 当前部署（2026-12-31）

- 服务器：Tailscale `wildyouth-api`（100.67.40.70），Linux，Node.js 20，nginx 1.18。
- 代码：`/opt/alay-api/server.js`、`package.json`、`node_modules`；服务以 `ubuntu` 用户运行。
- 备份：修改 `/etc/nginx/sites-available/wild-youth` 前备份到 `/root/backups/wild-youth.before-alay-api.*`。
- 健康检查：`https://wildyouth.cn/alay-api/health` 返回 `{"ok":true,"service":"alay-api"}`。
- 已在开发者工具模拟器用真实 `wx.login` 与一张本地安全测试图跑通完整链路：图片上传 → 服务端提交微信 `mediaCheckAsync` → 微信加密消息推送 → 服务端保存 `pass` → 客户端查询通过 → 临时文件删除。
- 消息推送使用安全模式 + XML；微信服务器 GET 校验已通过，服务端对明文/加密合成回调的本地测试也通过。
- 微信公众平台「用户隐私保护指引」已补充：选中的照片/视频、摄像头、相册（仅写入）权限、选中的文件；用途均写明图片压缩/保存及提交微信内容安全接口进行合规检测，并已提交更新。

## 部署/排错命令

```bash
# 上传并安装依赖（本地在 H:\小程序）
npm install --prefix server/alay-api --omit=dev
scp server/alay-api/package.json server/alay-api/server.js root@100.67.40.70:/opt/alay-api/
ssh root@100.67.40.70 'cd /opt/alay-api && npm install --omit=dev'

# 服务状态
ssh root@100.67.40.70 'systemctl status alay-api --no-pager; journalctl -u alay-api -n 30 --no-pager'
ssh root@100.67.40.70 'nginx -t && systemctl reload nginx'

# 健康检查
curl https://wildyouth.cn/alay-api/health
```

## 已知限制

- 单张图片要 ≤ 10 MB 才能提交 `mediaCheckAsync`；后端允许上传到 12 MB，但超过微信限制时提交会失败并按未通过处理。
- 客户端等待 45 秒后会提示稍后重试，已提交的检测副本仍会在结果送达时由服务端删除。
- 本地 `npm test` 覆盖内容安全通过/拒绝/超时/服务异常时的前端行为（mock 模式）；已在模拟器验证真实微信回执的 `pass` 流程，正式提审前仍建议用真机再复验一次。
