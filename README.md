# 爱来摆来 · 本地办公工具箱

一款原生微信小程序**办公工具箱**，主打 **本地处理、简单可信、可持续扩展**。

日常办公里总有很多零碎的小需求：处理一张图片、转换一份文档、整理一段文字、合并几个 PDF……爱来摆来希望把这些随手要用的小工具收进一个小程序里，打开就能用，尽量在本机完成，少登录、少打扰。

当前版本先把第一个工具「图片压缩」做好：选择一张 JPG / PNG 图片，调节质量，在本机完成压缩并对比保存，图片不上传。它不是只为某一个功能而写的单页工具，而是后续办公工具的统一入口——以后加入文档处理、文本工具、格式转换、PDF 处理、批量处理等能力时，会沿用同一套设计语言、隐私承诺和交互习惯。

> 当前可用：图片压缩。规划方向：文档转换、文本处理、PDF 工具、格式转换、批量处理等（尚未上线，以后续版本为准）。

<p>
  <img src="docs/preview-home.png" width="230" alt="办公工具箱首页" />
  <img src="docs/preview-compression.png" width="230" alt="选择图片并调节质量" />
  <img src="docs/preview-result.png" width="230" alt="查看压缩结果" />
</p>

> 预览图是微信开发者工具模拟器（iPhone 12/13 Pro）的实测截图；示例照片与压缩数值仅用于演示，真机字体、原生导航栏可能略有差异。

> 为什么最后选了 TDesign、踩过什么坑、怎么验证的，见详细复盘：[EXPERIENCE.md](EXPERIENCE.md)。

## 视觉效果

- 使用 [TDesign Miniprogram](https://github.com/Tencent/tdesign-miniprogram) `1.18.1`（MIT）重做界面：浅灰蓝底色、白色圆角卡片、蓝色主操作、绿色结果反馈，整体更轻、更干净。
- 组件：`t-button`（主按钮 / 浅色按钮 / loading）、`t-icon`、`t-tag`、`t-segmented`（原图 / 压缩后切换）、`t-notice-bar`（未变小时的警告）。
- 质量滑杆继续使用原生 `<slider>`，保留拖动中的 `bindchanging` 与松手后的 `bindchange`；结果数据卡、功能提示和底部保存条按 TDesign 的视觉语言自绘。
- 结果如实展示：图片没有变小时切换为橙色警告态，不会显示虚假的节省比例。
- 为兼容 TDesign，`app.json` 已按官方要求移除 `"style": "v2"`，**不要加回**，否则组件样式会错乱。

## 已实现

- 从相册、相机或微信聊天记录选择一张图片（支持 JPG、PNG）
- 「从微信聊天导入」调用原生 `wx.chooseMessageFile`，只取聊天里的图片文件，仍然在本机处理、不会上传
- 调节压缩质量（20–100，步进 5，默认 70）
- 调用微信原生 `wx.compressImage` 在本机压缩
- 展示原图尺寸、格式、大小，以及压缩后大小、节省体积和压缩比例
- 使用分段控件切换查看原图和压缩后图片，轻触图片可全屏预览
- 保存压缩结果到系统相册，处理取消、失败和相册权限被拒绝的情况

## 本地运行

1. 用微信开发者工具导入本项目目录。
2. 如果缺少 `node_modules`，在项目目录执行 `npm install`。
3. 如果修改了 TDesign 组件或重新执行“构建 npm”，请再运行 `npm run prune:tdesign`（见下文）。
4. 编译后进入「图片压缩」页面：点击「选择图片」→ 调节质量 → 「开始压缩」→ 查看对比并保存。

## TDesign 依赖与包体积

- `package.json` 固定依赖 `tdesign-miniprogram@1.18.1`。微信开发者工具执行“构建 npm”后，默认会把整包约 1.5 MB 放进 `miniprogram_npm`。
- 本项目只使用 `button / icon / loading / tag / segmented / notice-bar` 及公共依赖，已用 `npm run prune:tdesign` 清理，`miniprogram_npm` 约 **369 KB**（含 76 KB 构建元数据），主包余量充足。
- 如果重新“构建 npm”，请再执行一次 `npm run prune:tdesign`；如果页面新增了 `t-xxx` 组件，需要同步把它加进 `scripts/prune-tdesign.mjs` 的 `KEEP_COMPONENTS`。
- TDesign 许可证副本在 `licenses/tdesign-miniprogram.LICENSE`。
- `t-icon` 的图标字体由 TDesign 官方 CDN 加载，首次显示图标需要网络；图片压缩与保存功能本身不依赖网络，图片不会上传。
- `project.config.json` 的 `packOptions.ignore` 已排除本地其他资料目录、`node_modules`、`tests`、`docs` 等，仅影响打包，不会删除这些文件。

## 逻辑测试

```powershell
npm test
```

共 22 项，覆盖图片信息格式化、压缩比例计算、选择取消/失败、从微信聊天导入、格式校验、质量步进、压缩、对比预览、分段控件切换、保存相册和权限拒绝等场景。

## 发布前

- 在微信公众平台完善「用户隐私保护指引」，声明选择图片、相机和保存到相册的用途。
- 在真机上验证相册/相机授权弹窗、保存结果、图标字体加载，以及不同 JPG/PNG 图片的压缩效果。
- PNG 或本来就压缩过的图片可能不会变小，页面会如实提示，不会显示虚假的节省比例。
