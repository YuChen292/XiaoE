from __future__ import annotations

import threading
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from .exporters import write_run_info, write_transcript_files
from .media_extractor import MediaExtractionError, extract_audio, get_media_duration
from .security import ensure_child_path, safe_course_dir_name, sanitize_error
from .transcriber import TranscriptionError, transcribe_audio
from .utils import utc_now_iso


class TaskError(RuntimeError):
    pass


@dataclass
class TranscriptTask:
    task_id: str
    course_title: str
    playlist_url: str
    playlist_summary: dict[str, Any]
    model: str
    language: str
    device: str
    compute_type: str
    output_dir: Path
    test_duration_seconds: int | None = None
    processing_mode: str = "test_2min"
    status: str = "queued"
    stage: str = "排队中"
    error: str = ""
    created_at: str = field(default_factory=utc_now_iso)
    updated_at: str = field(default_factory=utc_now_iso)
    audio_done: bool = False
    transcript_done: bool = False
    files: dict[str, str] = field(default_factory=dict)
    cancel_requested: bool = False
    cancel_event: threading.Event = field(default_factory=threading.Event, repr=False)
    current_step: str = "queued"
    progress_percent: float | None = None
    processed_seconds: float | None = None
    total_seconds: float | None = None

    def public_dict(self) -> dict[str, Any]:
        return {
            "task_id": self.task_id,
            "course_title": self.course_title,
            "status": self.status,
            "stage": self.stage,
            "error": self.error,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "audio_done": self.audio_done,
            "transcript_done": self.transcript_done,
            "output_dir": str(self.output_dir),
            "files": self.files,
            "processing_mode": self.processing_mode,
            "progress_percent": self.progress_percent,
            "current_step": self.current_step,
            "processed_seconds": self.processed_seconds,
            "total_seconds": self.total_seconds,
        }

    def clear_playlist_url(self) -> None:
        self.playlist_url = ""


class TaskManager:
    def __init__(self, output_root: Path) -> None:
        self.output_root = output_root
        self.output_root.mkdir(parents=True, exist_ok=True)
        self._tasks: dict[str, TranscriptTask] = {}
        self._lock = threading.Lock()

    def create_task(
        self,
        course_title: str,
        playlist_url: str,
        playlist_summary: dict[str, Any],
        model: str,
        language: str,
        device: str,
        compute_type: str,
        test_duration_seconds: int | None,
    ) -> TranscriptTask:
        self._validate_playlist_summary(playlist_summary)
        task_id = uuid.uuid4().hex
        output_dir = self._make_output_dir(course_title)
        task = TranscriptTask(
            task_id=task_id,
            course_title=course_title,
            playlist_url=playlist_url,
            playlist_summary=playlist_summary,
            model=model,
            language=language,
            device=device,
            compute_type=compute_type,
            output_dir=output_dir,
            test_duration_seconds=test_duration_seconds,
            processing_mode="test_2min" if test_duration_seconds else "full",
        )
        with self._lock:
            self._tasks[task_id] = task

        thread = threading.Thread(target=self._run_task, args=(task,), daemon=True)
        thread.start()
        return task

    def get_task(self, task_id: str) -> TranscriptTask | None:
        with self._lock:
            return self._tasks.get(task_id)

    def cancel_task(self, task_id: str) -> TranscriptTask | None:
        task = self.get_task(task_id)
        if not task:
            return None
        task.cancel_requested = True
        task.cancel_event.set()
        task.clear_playlist_url()
        if task.status in {"queued", "running"}:
            self._set_status(task, "cancelled", "正在停止", current_step="cancelling")
        return task

    def list_files(self, task_id: str) -> dict[str, str] | None:
        task = self.get_task(task_id)
        if not task:
            return None
        return task.files

    def _run_task(self, task: TranscriptTask) -> None:
        try:
            if task.cancel_requested:
                raise TaskError("任务已停止。")

            planned_duration = self._planned_duration(task)
            self._set_progress(task, "audio_extraction", "正在提取音频", 0.0, planned_duration)
            audio_path = ensure_child_path(task.output_dir, task.output_dir / "source_audio.m4a")
            extract_audio(
                task.playlist_url,
                audio_path,
                task.test_duration_seconds,
                total_duration_seconds=task.playlist_summary.get("total_duration_seconds"),
                progress_callback=lambda processed, total: self._set_progress(
                    task,
                    "audio_extraction",
                    "正在提取音频",
                    processed,
                    total,
                ),
                cancel_check=task.cancel_event.is_set,
            )
            actual_audio_duration = get_media_duration(audio_path)
            task.audio_done = True
            task.files["source_audio"] = str(audio_path)
            task.clear_playlist_url()

            if task.cancel_requested:
                raise TaskError("任务已停止。")

            self._set_status(task, "running", "正在生成逐字稿")
            transcription = transcribe_audio(
                audio_path,
                model_name=task.model,
                language=task.language,
                device=task.device,
                compute_type=task.compute_type,
                status_callback=lambda stage: self._set_status(
                    task,
                    "running",
                    stage,
                    current_step="transcription",
                ),
                audio_duration=actual_audio_duration,
                progress_callback=lambda processed, total: self._set_progress(
                    task,
                    "transcription",
                    "正在生成逐字稿",
                    processed,
                    total,
                ),
                cancel_check=task.cancel_event.is_set,
            )
            task.files.update(write_transcript_files(task.output_dir, transcription.segments))
            task.transcript_done = True

            run_info = {
                "course_title": task.course_title,
                "course_total_duration_seconds": task.playlist_summary.get("total_duration_seconds"),
                "test_mode": task.test_duration_seconds is not None,
                "processing_mode": task.processing_mode,
                "progress_supported": True,
                "processed_test_duration_seconds": task.test_duration_seconds,
                "actual_audio_duration_seconds": actual_audio_duration,
                "model": task.model,
                "language": task.language,
                "runtime_device": transcription.runtime_device,
                "runtime_compute_type": transcription.runtime_compute_type,
                "gpu_fallback_reason": transcription.gpu_fallback_reason,
                "playlist_has_end_list": task.playlist_summary.get("has_end_list"),
                "playlist_has_ext_x_key": task.playlist_summary.get("has_ext_x_key"),
                "segment_count": task.playlist_summary.get("segment_count"),
                "created_at": task.created_at,
                "completed_at": utc_now_iso(),
            }
            task.files["run_info"] = write_run_info(task.output_dir, run_info)
            self._set_progress(task, "completed", "已完成", task.total_seconds or 1.0, task.total_seconds or 1.0)
            self._set_status(task, "completed", "已完成", current_step="completed")
        except (MediaExtractionError, TranscriptionError, TaskError) as exc:
            task.clear_playlist_url()
            self._set_status(
                task,
                "cancelled" if task.cancel_requested else "failed",
                "已停止" if task.cancel_requested else "失败",
                sanitize_error(str(exc)),
            )
        except Exception as exc:
            task.clear_playlist_url()
            self._set_status(task, "failed", "失败", sanitize_error(f"任务执行失败：{exc}"))
        finally:
            task.clear_playlist_url()

    def _make_output_dir(self, course_title: str) -> Path:
        prefix = datetime.now().strftime("%Y.%m.%d")
        base_name = f"{prefix}_{safe_course_dir_name(course_title)}"
        candidate = self.output_root / base_name
        index = 1
        while candidate.exists():
            index += 1
            candidate = self.output_root / f"{base_name}_{index}"
        candidate.mkdir(parents=True, exist_ok=False)
        return candidate

    def _set_status(
        self,
        task: TranscriptTask,
        status: str,
        stage: str,
        error: str = "",
        current_step: str | None = None,
    ) -> None:
        task.status = status
        task.stage = stage
        task.error = error
        if current_step:
            task.current_step = current_step
        task.updated_at = utc_now_iso()

    def _set_progress(
        self,
        task: TranscriptTask,
        current_step: str,
        stage: str,
        processed_seconds: float | None,
        total_seconds: float | None,
    ) -> None:
        task.status = "running"
        task.stage = stage
        task.current_step = current_step
        task.processed_seconds = _round_seconds(processed_seconds)
        task.total_seconds = _round_seconds(total_seconds)
        if total_seconds and total_seconds > 0 and processed_seconds is not None:
            task.progress_percent = round(max(0.0, min(100.0, processed_seconds / total_seconds * 100)), 1)
        else:
            task.progress_percent = None
        task.updated_at = utc_now_iso()

    @staticmethod
    def _planned_duration(task: TranscriptTask) -> float | None:
        if task.test_duration_seconds:
            return float(task.test_duration_seconds)
        value = task.playlist_summary.get("total_duration_seconds")
        try:
            return float(value) if value else None
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _validate_playlist_summary(summary: dict[str, Any]) -> None:
        if not summary.get("has_end_list"):
            raise TaskError("播放清单未确认包含 #EXT-X-ENDLIST，拒绝处理。")
        if summary.get("has_ext_x_key"):
            raise TaskError("播放清单声明了加密，不支持处理受保护媒体。")


def _round_seconds(value: float | None) -> float | None:
    if value is None:
        return None
    return round(max(0.0, float(value)), 3)
