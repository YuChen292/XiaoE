from __future__ import annotations

from importlib import metadata
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .media_extractor import resolve_tool
from .task_manager import TaskManager
from .transcriber import SUPPORTED_MODELS, TranscriptionError, is_model_ready, prepare_model


BASE_DIR = Path(__file__).resolve().parents[1]
OUTPUT_ROOT = BASE_DIR / "output"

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
    playlist_summary: PlaylistSummary
    model: Literal["tiny", "base", "small", "medium", "large-v3"] = "base"
    language: str = "zh-CN"
    device: str = "auto"
    compute_type: str = "auto"
    processing_mode: Literal["test_2min", "full"] | None = None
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
    if not request.playlist_summary.has_end_list:
        raise HTTPException(status_code=400, detail="播放清单未确认完整，拒绝处理。")

    model_ready, model_message = is_model_ready(request.model)
    if not model_ready:
        raise HTTPException(
            status_code=409,
            detail=f"Whisper 模型 {request.model} 尚未准备好，请先准备模型后重试：{model_message}",
        )

    task = task_manager.create_task(
        course_title=request.course_title,
        playlist_url=request.playlist_url,
        playlist_summary=request.playlist_summary.model_dump(),
        model=request.model,
        language=request.language,
        device=request.device,
        compute_type=request.compute_type,
        test_duration_seconds=request.test_duration_seconds,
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
