# xiaoe-media-probe local service

本地 FastAPI 服务用于接收 Chrome 扩展临时传入的、已经确认未声明播放清单级加密的 HLS 播放清单 URL，调用 FFmpeg 提取音频，再使用 `faster-whisper` 生成逐字稿。

服务只应监听 `127.0.0.1`。真实播放清单 URL 只在当前任务内保存在内存里，任务结束或失败后清除；日志和输出文件不保存真实签名 URL、Cookie、Authorization 或 Token。

## 环境

当前项目推荐使用 Python 3.12 虚拟环境：

```powershell
cd D:\Projects\Codex\xiaoe-media-probe\local-service
python -m venv .venv312
.\.venv312\Scripts\Activate.ps1
pip install -r requirements.txt
```

项目已经支持优先使用仓库内的便携 FFmpeg：

```text
D:\Projects\Codex\xiaoe-media-probe\tools\ffmpeg\...\bin\ffmpeg.exe
```

如果你想改用系统 FFmpeg，可以设置 `FFMPEG_PATH` 和 `FFPROBE_PATH`。

## 启动

```powershell
cd D:\Projects\Codex\xiaoe-media-probe\local-service
.\.venv312\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8765
```

健康检查：

```powershell
Invoke-RestMethod -Uri http://127.0.0.1:8765/api/health
```

## 模型准备

开发验收建议先使用 `base` 模型，并在扩展里勾选“开发验证仅处理前 2 分钟”。`tiny` 只适合检查流程是否跑通，不建议用来生成正式中文逐字稿。

检查模型是否可用：

```powershell
Invoke-RestMethod -Uri http://127.0.0.1:8765/api/models/base/status
```

为了避免 Hugging Face 大文件下载导致接口长时间不返回，`prepare` 接口默认不会联网下载模型。推荐先手动下载 `Systran/faster-whisper-tiny` 的完整文件，并放入：

```text
D:\Projects\Codex\xiaoe-media-probe\local-service\models\faster-whisper-tiny
```

至少应包含：

```text
model.bin
config.json
tokenizer.json
vocabulary.txt
```

放好后再次执行状态检查，看到 `ready: True` 再发起课程转写任务。本地 MVP 默认使用 `cpu/int8`，避免 Windows 上 `auto` 误选 CUDA 后因为缺少 `cublas64_12.dll` 导致推理失败。

如确实要让服务在线下载模型，需要先设置环境变量并重启服务：

```powershell
$env:HF_HUB_DISABLE_XET="1"
$env:XIAOE_ALLOW_MODEL_DOWNLOAD="1"
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8765/api/models/tiny/prepare
```

如果所在网络访问 Hugging Face 不稳定，可以配置可用的 Hugging Face 镜像后再启动服务，例如设置 `HF_ENDPOINT`。

## 接口

- `GET /api/health`
- `GET /api/models/{model_name}/status`
- `POST /api/models/{model_name}/prepare`
- `POST /api/tasks`
- `GET /api/tasks/{task_id}`
- `GET /api/tasks/{task_id}/files`
- `POST /api/tasks/{task_id}/cancel`

`POST /api/tasks` 会在创建任务前检查模型是否已准备好。若模型不可用，会返回 `409`，不会再让任务卡在“正在加载 Whisper 模型”。

## 首轮验收

1. 启动本地服务。
2. 检查 `tiny` 模型状态，确认 `ready: True`。
3. 重新加载 Chrome 扩展。
4. 打开课程页，勾选“开发验证仅处理前 2 分钟”。
5. 点击“开始生成逐字稿”。
6. 刷新课程页并播放 5 到 10 秒。
7. 等待输出目录中生成：

```text
source_audio.m4a
transcript_raw.txt
transcript_timestamps.txt
subtitles.srt
segments.json
run_info.json
```
