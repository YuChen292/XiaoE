from __future__ import annotations

import os
import queue
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .security import sanitize_error


class MediaExtractionError(RuntimeError):
    pass


FFMPEG_PROTOCOL_WHITELIST = "file,http,https,tcp,tls,crypto,httpproxy"


@dataclass
class FFmpegResult:
    returncode: int
    stdout: str
    stderr: str


def ensure_ffmpeg_available() -> None:
    if not resolve_tool("ffmpeg"):
        raise MediaExtractionError("FFmpeg 未安装或不在 PATH 中。")


def extract_audio(
    playlist_url: str,
    output_audio_path: Path,
    test_duration_seconds: int | None = None,
    total_duration_seconds: float | None = None,
    request_headers: dict[str, str] | None = None,
    progress_callback: Callable[[float, float | None], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
) -> None:
    ensure_ffmpeg_available()
    output_audio_path.parent.mkdir(parents=True, exist_ok=True)
    target_duration = _target_duration(test_duration_seconds, total_duration_seconds)

    copy_args = [
        resolve_tool("ffmpeg") or "ffmpeg",
        "-hide_banner",
        "-nostats",
        "-progress",
        "pipe:1",
        "-y",
    ]
    copy_args.extend(_hls_input_options(playlist_url))
    _append_request_headers(copy_args, request_headers)
    copy_args.extend(["-i", playlist_url])
    if test_duration_seconds:
        copy_args.extend(["-t", str(test_duration_seconds)])
    copy_args.extend(["-vn", "-c:a", "copy", str(output_audio_path)])

    first = run_ffmpeg(copy_args, target_duration, progress_callback, cancel_check)
    if first.returncode != 0:
        if output_audio_path.exists():
            output_audio_path.unlink(missing_ok=True)
        transcode_args = [
            resolve_tool("ffmpeg") or "ffmpeg",
            "-hide_banner",
            "-nostats",
            "-progress",
            "pipe:1",
            "-y",
        ]
        transcode_args.extend(_hls_input_options(playlist_url))
        _append_request_headers(transcode_args, request_headers)
        transcode_args.extend(["-i", playlist_url])
        if test_duration_seconds:
            transcode_args.extend(["-t", str(test_duration_seconds)])
        transcode_args.extend(["-vn", "-c:a", "aac", "-b:a", "128k", str(output_audio_path)])
        second = run_ffmpeg(transcode_args, target_duration, progress_callback, cancel_check)
        if second.returncode != 0:
            error_text = sanitize_error((second.stderr or "") + "\n" + (first.stderr or ""))
            lowered = error_text.lower()
            if "403" in error_text or "forbidden" in lowered or "expired" in lowered:
                raise MediaExtractionError("当前播放清单访问凭据可能已过期，请重新打开课程页面并重新发起任务。")
            if "audio" in lowered and ("stream" in lowered or "map" in lowered):
                raise MediaExtractionError("未检测到可提取的音频轨道。")
            raise MediaExtractionError(f"FFmpeg 提取音频失败：{error_text}")

    if not output_audio_path.exists() or output_audio_path.stat().st_size <= 0:
        raise MediaExtractionError("音频提取失败：输出文件不存在或为空。")

    verify_media_file(output_audio_path)
    if progress_callback and target_duration:
        progress_callback(target_duration, target_duration)


def run_ffmpeg(
    args: list[str],
    target_duration: float | None = None,
    progress_callback: Callable[[float, float | None], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
) -> FFmpegResult:
    process = subprocess.Popen(
        args,
        shell=False,
        text=True,
        encoding="utf-8",
        errors="replace",
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    stdout_queue: queue.Queue[str] = queue.Queue()
    stderr_queue: queue.Queue[str] = queue.Queue()
    stdout_thread = threading.Thread(target=_read_stream, args=(process.stdout, stdout_queue), daemon=True)
    stderr_thread = threading.Thread(target=_read_stream, args=(process.stderr, stderr_queue), daemon=True)
    stdout_thread.start()
    stderr_thread.start()

    stdout_lines: list[str] = []
    stderr_lines: list[str] = []
    last_processed = 0.0

    try:
        while process.poll() is None:
            if cancel_check and cancel_check():
                _terminate_process(process)
                raise MediaExtractionError("任务已停止。")
            last_processed = _drain_progress(
                stdout_queue,
                stdout_lines,
                last_processed,
                target_duration,
                progress_callback,
            )
            _drain_queue(stderr_queue, stderr_lines)
            time.sleep(0.2)

        last_processed = _drain_progress(
            stdout_queue,
            stdout_lines,
            last_processed,
            target_duration,
            progress_callback,
        )
        _drain_queue(stderr_queue, stderr_lines)
        stdout_thread.join(timeout=1)
        stderr_thread.join(timeout=1)
        _drain_progress(stdout_queue, stdout_lines, last_processed, target_duration, progress_callback)
        _drain_queue(stderr_queue, stderr_lines)
        return FFmpegResult(
            returncode=process.returncode or 0,
            stdout="".join(stdout_lines),
            stderr="".join(stderr_lines),
        )
    except Exception:
        if process.poll() is None:
            _terminate_process(process)
        raise


def get_media_duration(path: Path) -> float | None:
    ffprobe = resolve_tool("ffprobe")
    if not ffprobe:
        return None
    result = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        shell=False,
        text=True,
        encoding="utf-8",
        errors="replace",
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if result.returncode != 0:
        return None
    try:
        return float(result.stdout.strip())
    except ValueError:
        return None


def verify_media_file(path: Path) -> None:
    if get_media_duration(path) is None:
        raise MediaExtractionError("音频文件校验失败。")


def _target_duration(test_duration_seconds: int | None, total_duration_seconds: float | None) -> float | None:
    if test_duration_seconds:
        return float(test_duration_seconds)
    if total_duration_seconds and total_duration_seconds > 0:
        return float(total_duration_seconds)
    return None


def _append_request_headers(args: list[str], request_headers: dict[str, str] | None) -> None:
    header_text = _format_request_headers(request_headers)
    if header_text:
        args.extend(["-headers", header_text])


def _hls_input_options(media_input: str) -> list[str]:
    if ".m3u8" not in str(media_input).lower():
        return []
    return [
        "-protocol_whitelist",
        FFMPEG_PROTOCOL_WHITELIST,
        "-allowed_extensions",
        "ALL",
    ]


def _format_request_headers(request_headers: dict[str, str] | None) -> str:
    if not request_headers:
        return ""
    lines = []
    for name in ("accept", "accept-language", "origin", "referer", "user-agent"):
        value = request_headers.get(name)
        if not value:
            continue
        text = str(value).strip()
        if not text or "\r" in text or "\n" in text:
            continue
        canonical = "-".join(part.capitalize() for part in name.split("-"))
        lines.append(f"{canonical}: {text[:1000]}")
    return "\r\n".join(lines) + ("\r\n" if lines else "")


def _read_stream(stream, output: queue.Queue[str]) -> None:
    if not stream:
        return
    for line in stream:
        output.put(line)


def _drain_queue(source: queue.Queue[str], target: list[str]) -> None:
    while True:
        try:
            target.append(source.get_nowait())
        except queue.Empty:
            break


def _drain_progress(
    source: queue.Queue[str],
    target: list[str],
    last_processed: float,
    total_duration: float | None,
    progress_callback: Callable[[float, float | None], None] | None,
) -> float:
    processed = last_processed
    while True:
        try:
            line = source.get_nowait()
        except queue.Empty:
            break
        target.append(line)
        value = _parse_progress_seconds(line)
        if value is not None:
            processed = max(processed, value)
            if progress_callback:
                progress_callback(processed, total_duration)
    return processed


def _parse_progress_seconds(line: str) -> float | None:
    if line.startswith("out_time_ms="):
        try:
            return max(0.0, float(line.split("=", 1)[1].strip()) / 1_000_000)
        except ValueError:
            return None
    if line.startswith("out_time="):
        return _parse_hhmmss(line.split("=", 1)[1].strip())
    return None


def _parse_hhmmss(value: str) -> float | None:
    parts = value.split(":")
    if len(parts) != 3:
        return None
    try:
        hours = float(parts[0])
        minutes = float(parts[1])
        seconds = float(parts[2])
        return max(0.0, hours * 3600 + minutes * 60 + seconds)
    except ValueError:
        return None


def _terminate_process(process: subprocess.Popen[str]) -> None:
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)


def resolve_tool(name: str) -> str | None:
    env_name = f"{name.upper()}_PATH"
    if os.environ.get(env_name):
        return os.environ[env_name]

    bundled = Path(__file__).resolve().parents[2] / "tools" / "ffmpeg"
    matches = list(bundled.glob(f"**/{name}.exe"))
    if matches:
        return str(matches[0])

    path_value = shutil.which(name)
    if path_value:
        return path_value
    return None
