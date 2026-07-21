from __future__ import annotations

from importlib import metadata
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .media_extractor import resolve_tool
from .task_manager import TaskManager
from .transcriber import SUPPORTED_MODELS, TranscriptionError, is_model_ready, prepare_model


BASE_DIR = Path(__file__).resolve().parents[1]
OUTPUT_ROOT = BASE_DIR / "output"
SAFE_REQUEST_HEADER_NAMES = {
    "accept",
    "accept-language",
    "origin",
    "referer",
    "user-agent",
}

app = FastAPI(title="xiaoe-media-probe local service", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^chrome-extension://[a-zA-Z0-9]+$",
    allow_methods=["GET", "POST"],
    allow_headers=["content-type"],
)

task_manager = TaskManager(OUTPUT_ROOT)


@app.middleware("http")
async def local_only(request: Request, call_next):
    if request.client and request.client.host not in {"127.0.0.1", "::1", "localhost"}:
        return JSONResponse(status_code=403, content={"detail": "服务仅允许本机访问。"})
    return await call_next(request)


class PlaylistSummary(BaseModel):
    has_end_list: bool
    has_ext_x_key: bool
    encryption_methods: list[str] = Field(default_factory=list)
    has_key_uri: bool = False
    has_key_format: bool = False
    has_method_aes128: bool = False
    has_method_sample_aes: bool = False
    segment_count: int = 0
    total_duration_seconds: float | None = None


class CreateTaskRequest(BaseModel):
    course_title: str = Field(min_length=1, max_length=200)
    playlist_url: str = Field(min_length=1)
    media_url: str | None = Field(default=None, min_length=1)
    media_kind: Literal["hls", "mp4", "segments"] = "hls"
    segment_urls: list[str] = Field(default_factory=list)
    request_headers: dict[str, str] = Field(default_factory=dict)
    playlist_summary: PlaylistSummary
    model: Literal["tiny", "base", "small", "medium", "large-v3"] = "base"
    language: str = "zh-CN"
    device: str = "cpu"
    compute_type: str = "int8"
    processing_mode: Literal["test_2min", "full"] | None = None
    output_mode: Literal["transcript", "audio_only"] = "transcript"
    test_duration_seconds: int | None = Field(default=None, ge=1, le=3600)


@app.get("/api/health")
def health() -> dict[str, Any]:
    OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)
    return {
        "status": "ok",
        "service": "xiaoe-media-probe-local",
        "version": app.version,
        "local_only": True,
        "cors": "chrome-extension",
        "output_dir_writable": _is_writable(OUTPUT_ROOT),
        "ffmpeg_available": bool(resolve_tool("ffmpeg")),
        "ffprobe_available": bool(resolve_tool("ffprobe")),
        "dependencies": {
            "fastapi": _package_version("fastapi"),
            "uvicorn": _package_version("uvicorn"),
            "faster_whisper": _package_version("faster-whisper"),
        },
    }


@app.get("/api/models/{model_name}/status")
def get_model_status(model_name: str) -> dict[str, Any]:
    if model_name not in SUPPORTED_MODELS:
        raise HTTPException(status_code=400, detail="不支持的模型。")
    ready, message = is_model_ready(model_name)
    return {"model": model_name, "ready": ready, "message": message}


@app.post("/api/models/{model_name}/prepare")
def prepare_model_endpoint(model_name: str) -> dict[str, Any]:
    try:
        result = prepare_model(model_name)
        return result
    except TranscriptionError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/tasks")
def create_task(request: CreateTaskRequest) -> dict[str, Any]:
    if _has_protected_media_signal(request.playlist_summary):
        raise HTTPException(status_code=400, detail="播放清单声明了加密，不支持处理受保护媒体。")
    if request.media_kind == "hls" and not request.playlist_summary.has_end_list:
        raise HTTPException(status_code=400, detail="播放清单未确认完整，拒绝处理。")
    segment_urls = _filter_segment_urls(request.segment_urls)
    if request.media_kind == "segments" and len(segment_urls) < 2:
        raise HTTPException(status_code=400, detail="媒体分片数量不足，无法兜底处理。")
    if request.media_kind == "segments" and (
        request.processing_mode == "full" or request.test_duration_seconds is None
    ):
        raise HTTPException(
            status_code=400,
            detail="完整模式不能使用已播放媒体分片，必须捕获完整播放清单或 MP4 媒体入口。",
        )

    model_ready, model_message = (
        (True, "") if request.output_mode == "audio_only" else is_model_ready(request.model)
    )
    if not model_ready:
        raise HTTPException(
            status_code=409,
            detail=f"Whisper 模型 {request.model} 尚未准备好，请先准备模型后重试：{model_message}",
        )

    task = task_manager.create_task(
        course_title=request.course_title,
        playlist_url=request.media_url or request.playlist_url,
        playlist_summary=request.playlist_summary.model_dump(),
        model=request.model,
        language=request.language,
        device=request.device,
        compute_type=request.compute_type,
        test_duration_seconds=request.test_duration_seconds,
        media_kind=request.media_kind,
        request_headers=_filter_request_headers(request.request_headers),
        segment_urls=segment_urls,
        output_mode=request.output_mode,
    )
    return task.public_dict()


@app.get("/api/tasks/{task_id}")
def get_task(task_id: str) -> dict[str, Any]:
    task = task_manager.get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在。")
    return task.public_dict()


@app.get("/api/tasks/{task_id}/files")
def get_task_files(task_id: str) -> dict[str, str]:
    files = task_manager.list_files(task_id)
    if files is None:
        raise HTTPException(status_code=404, detail="任务不存在。")
    return files


@app.post("/api/tasks/{task_id}/cancel")
def cancel_task(task_id: str) -> dict[str, Any]:
    task = task_manager.cancel_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在。")
    return task.public_dict()


def _has_protected_media_signal(summary: PlaylistSummary) -> bool:
    methods = {method.strip().upper() for method in summary.encryption_methods if method}
    methods.discard("NONE")
    return bool(
        summary.has_ext_x_key
        or summary.has_key_uri
        or summary.has_key_format
        or summary.has_method_aes128
        or summary.has_method_sample_aes
        or methods
    )


def _filter_request_headers(headers: dict[str, str]) -> dict[str, str]:
    result: dict[str, str] = {}
    for key, value in (headers or {}).items():
        name = key.strip().lower()
        if name not in SAFE_REQUEST_HEADER_NAMES:
            continue
        text = str(value).strip()
        if not text or "\r" in text or "\n" in text:
            continue
        result[name] = text[:1000]
    return result


def _filter_segment_urls(urls: list[str]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for value in urls[:120]:
        text = str(value).strip()
        if not text or "\r" in text or "\n" in text:
            continue
        parsed = urlparse(text)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            continue
        if text in seen:
            continue
        seen.add(text)
        result.append(text)
    return result


def _package_version(name: str) -> str:
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        return "not-installed"


def _is_writable(path: Path) -> bool:
    try:
        probe = path / ".write_test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return True
    except OSError:
        return False
