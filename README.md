# xiaoe-media-probe

一个本地加载使用的 Chrome Manifest V3 扩展原型，用于在用户已正常登录、已购买、且课程方允许生成个人逐字稿的课程播放页中，判断页面是否暴露可用于后续音频获取验证的普通媒体入口。

本项目只做本地网络请求探测和报告生成，不实现媒体下载、不实现音频转写、不保存账号信息，也不绕过加密、DRM、访问控制或课程平台保护机制。

## 加载扩展

1. 打开 Chrome，进入 `chrome://extensions/`。
2. 打开右上角“开发者模式”。
3. 点击“加载已解压的扩展程序”。
4. 选择本项目目录：`xiaoe-media-probe`。
5. 固定扩展图标，方便在课程页面打开 Popup。

修改代码后，请在 `chrome://extensions/` 中点击本扩展卡片上的刷新按钮，再重新测试。

## 开始探测

1. 在 Chrome 中正常登录并打开课程播放页。
2. 点击扩展图标。
3. 点击“开始探测”。
4. 按 Popup 提示刷新当前课程页面。
5. 页面刷新后点击播放，保持播放 10 至 20 秒。
6. 回到扩展 Popup，点击“停止探测”。

扩展会在本地收集这一阶段由 Chrome DevTools Protocol `Network` 事件暴露的请求元数据，并自动打开报告页。

## 生成逐字稿 MVP

本项目现在包含一个本地服务原型：`local-service/`。扩展只在确认真实 HLS 播放清单满足以下条件后，才会把真实播放清单 URL 临时发送给本地服务：

- `bodyRead === true`
- `isValidHls === true`
- `hasEndList === true`
- `hasExtXKey === false`
- 未检测到 `AES-128`、`SAMPLE-AES`、`KEYFORMAT` 或密钥 `URI`

如检测到播放清单级加密声明，扩展会停止任务并提示不支持处理受保护媒体。

### 自动启动本地服务

扩展支持通过 Chrome Native Messaging 自动启动本地服务。首次使用需要安装一次本地启动桥：

1. 在 `chrome://extensions/` 中复制本扩展的 ID。
2. 在项目根目录运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-native-host.ps1 -ExtensionId <你的扩展ID>
```

安装脚本只写入当前用户的 HKCU 注册表，不需要管理员权限。安装后，点击 Popup 中的“开始生成逐字稿”时，扩展会先检查 `http://127.0.0.1:8765/api/health`；如果服务未启动，会自动通过 Native Host 启动本地 FastAPI 服务。

如需移除自动启动桥：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall-native-host.ps1
```

手动兜底启动方式仍可用：

```powershell
.\start-transcript-service.bat
```

### 使用流程

1. 安装 Native Host 启动桥。
2. 重新加载 Chrome 扩展。
3. 打开课程页但先不要播放。
4. 点击 Popup 中的“开始生成逐字稿”。
5. 按提示刷新课程页面并播放 5 至 10 秒。
6. 扩展捕获完整未声明加密的清单后，会自动创建本地任务。
7. 首轮建议保留“仅处理前 2 分钟”。
8. 等待状态变为“已完成”，在 Popup 中查看输出目录。

输出文件包括：

- `source_audio.m4a`
- `transcript_raw.txt`
- `transcript_timestamps.txt`
- `subtitles.srt`
- `segments.json`
- `run_info.json`

逐字稿默认按普通话中文识别，并统一输出为简体中文。时间戳片段会合并相邻短句，尽量按同一意群输出，而不是几个字切一段。

`run_info.json` 不保存真实播放清单 URL。

## 覆盖的请求类型

扩展会记录探测期间所有 Network 请求，不只关注 Media 类型。报告会保留 `Resource Type`，包括常见的：

- `XHR`
- `Fetch`
- `Media`
- `Other`

## 候选与正文分析范围

高可信媒体候选只包括：

- `Content-Type` 包含 `application/vnd.apple.mpegurl`
- `Content-Type` 包含 `application/x-mpegURL`
- URL 路径包含 `.m3u8`
- `Content-Type` 包含 `video/mp2t`
- URL 路径包含 `.ts`
- `Content-Type` 为 `application/json` 且 URL 包含 `base_info` 或 `get_lookback_list`

普通 `.js`、`.css`、字体、图片、统计埋点请求不会因为正文中出现 `key`、`drm`、`m3u8`、`encrypt` 等字符串而列为媒体候选，也不会影响最终结论。

扩展会尝试读取真实 `.m3u8` 播放清单正文，并只保存分析摘要，不保存完整正文、签名 URL、密钥 URI 或授权信息。

播放清单分析包括：

- 是否存在 `#EXTM3U`
- 是否存在 `#EXT-X-VERSION`
- 是否存在 `#EXT-X-TARGETDURATION`
- 是否存在 `#EXT-X-ENDLIST`
- 是否存在 `#EXT-X-KEY`
- 是否声明 `METHOD=AES-128` 或 `METHOD=SAMPLE-AES`
- 是否存在 `KEYFORMAT`
- 是否存在 `URI=`
- 分片数量
- 依据 `#EXTINF` 求和得到的估算总时长
- 是否包含相对 `.ts` 分片路径
- 是否包含完整外部 URL

## TS 分片统计

报告会继续识别 `.ts` 分片，并新增统计：

- 捕获到的最小分片编号
- 捕获到的最大分片编号
- 分片请求时间间隔
- 分片 URL 的共同路径模式
- 是否含有 `sign`、`time`、`uuid`、`token` 等疑似短期会话参数

## 加密声明处理

如果真实 HLS 播放清单包含 `#EXT-X-KEY`，报告只显示“播放清单声明了加密”和加密方法名称，例如 `AES-128` 或 `SAMPLE-AES`。扩展不会输出密钥地址，不会请求密钥，也不会尝试解密。

## 报告结论

报告最终结论为以下三类之一：

- `发现完整 HLS 播放清单，未检测到播放清单级加密声明，可进入授权范围内的音频获取验证。`
- `发现完整 HLS 播放清单，并检测到加密声明，不进入自动下载或解密阶段。`
- `发现媒体分片，但无法读取或确认播放清单正文。`

## 隐私与本地处理

- 所有处理只发生在本地浏览器中。
- 不采集请求头。
- 不保存 Cookie、Authorization 或账号信息。
- 不保存响应正文。
- 导出的 URL 会对疑似签名、Token、密钥、授权、时间戳、UUID 等查询参数进行脱敏。
- 真实播放清单 URL 只在“生成逐字稿”任务期间通过内存传递给 `127.0.0.1:8765`，不会写入扩展 storage、报告 JSON、日志或输出文件。

## 第一版限制

- 不下载媒体。
- 不在扩展内下载媒体或合并 TS 分片。
- Chrome 扩展端不调用 FFmpeg、不转写音频；这些工作只由本机 `127.0.0.1` 服务执行。
- 不处理、保存、解密或绕过任何受保护内容。
- Manifest V3 service worker 可能受浏览器生命周期影响，建议单次探测保持在 10 至 20 秒内。
- 若 Chrome 提示已有其他调试器附加到页面，请关闭 DevTools 或其他调试扩展后重试。
