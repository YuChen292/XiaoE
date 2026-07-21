from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from .security import sanitize_error

os.environ.setdefault("HF_HUB_DISABLE_XET", "1")


class TranscriptionError(RuntimeError):
    pass


@dataclass
class TranscriptionResult:
    segments: list[dict[str, Any]]
    runtime_device: str
    runtime_compute_type: str
    gpu_fallback_reason: str = ""


BASE_DIR = Path(__file__).resolve().parents[1]
LOCAL_MODEL_ROOT = BASE_DIR / "models"
GLOSSARY_ROOT = BASE_DIR / "glossary"
SUPPORTED_MODELS = {"tiny", "base", "small", "medium", "large-v3"}
CPU_THREAD_COUNT = 16
MAX_INITIAL_PROMPT_HOTWORDS = 24
MAX_HOTWORDS_CHARS = 160
_NVIDIA_DLL_DIR_HANDLES: list[Any] = []

_OPENCC_CONVERTER = None
_OPENCC_LOAD_ATTEMPTED = False

SEGMENT_MERGE_MAX_GAP_SECONDS = 2.0
SEGMENT_MERGE_MIN_CHARS = 45
SEGMENT_MERGE_SOFT_DURATION_SECONDS = 18.0
SEGMENT_MERGE_MAX_DURATION_SECONDS = 35.0
SEGMENT_MERGE_MAX_CHARS = 140
SEGMENT_END_PUNCTUATION = "。！？；?!;"

MODEL_REPOS = {
    "tiny": "Systran/faster-whisper-tiny",
    "base": "Systran/faster-whisper-base",
    "small": "Systran/faster-whisper-small",
    "medium": "Systran/faster-whisper-medium",
    "large-v3": "Systran/faster-whisper-large-v3",
}


def configure_nvidia_dll_paths() -> list[str]:
    if os.name != "nt":
        return []

    site_packages = Path(sys.prefix) / "Lib" / "site-packages"
    nvidia_root = site_packages / "nvidia"
    if not nvidia_root.is_dir():
        return []

    dll_dirs: set[Path] = set()
    for pattern in ("cublas64_12.dll", "cudnn*.dll"):
        for dll_path in nvidia_root.rglob(pattern):
            dll_dirs.add(dll_path.parent)

    registered: list[str] = []
    for dll_dir in sorted(dll_dirs):
        dll_dir_text = str(dll_dir)
        if hasattr(os, "add_dll_directory"):
            try:
                _NVIDIA_DLL_DIR_HANDLES.append(os.add_dll_directory(dll_dir_text))
            except OSError:
                continue
        path_parts = os.environ.get("PATH", "").split(os.pathsep)
        if dll_dir_text not in path_parts:
            os.environ["PATH"] = dll_dir_text + os.pathsep + os.environ.get("PATH", "")
        registered.append(dll_dir_text)
    return registered


configure_nvidia_dll_paths()


def transcribe_audio(
    audio_path: Path,
    model_name: str = "base",
    language: str = "zh",
    device: str = "auto",
    compute_type: str = "auto",
    status_callback: Callable[[str], None] | None = None,
    audio_duration: float | None = None,
    progress_callback: Callable[[float, float | None], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
) -> TranscriptionResult:
    if model_name not in SUPPORTED_MODELS:
        raise TranscriptionError(f"不支持的模型：{model_name}")

    try:
        from faster_whisper import WhisperModel
    except Exception as exc:
        raise TranscriptionError(f"faster-whisper 未安装或无法导入：{exc}") from exc

    model_source, source_note = resolve_model_source(model_name)
    if not model_source:
        raise TranscriptionError(_missing_model_message(model_name))

    gpu_fallback_reason = ""
    candidates = build_runtime_candidates(device, compute_type)

    for index, (runtime_device, runtime_compute_type) in enumerate(candidates):
        try:
            segments = _transcribe_once(
                WhisperModel,
                model_source,
                source_note,
                audio_path,
                language,
                runtime_device,
                runtime_compute_type,
                status_callback,
                audio_duration,
                progress_callback,
                cancel_check,
            )
            return TranscriptionResult(
                segments=segments,
                runtime_device=runtime_device,
                runtime_compute_type=runtime_compute_type,
                gpu_fallback_reason=gpu_fallback_reason,
            )
        except Exception as exc:
            if cancel_check and cancel_check():
                raise TranscriptionError("任务已停止。") from exc
            can_fallback_to_cpu = runtime_device == "cuda" and any(
                candidate_device == "cpu" for candidate_device, _candidate_compute in candidates[index + 1 :]
            )
            if can_fallback_to_cpu:
                gpu_fallback_reason = sanitize_runtime_error(str(exc))
                if status_callback:
                    status_callback("CUDA/float16 不可用，正在回退到 CPU/int8。")
                if progress_callback:
                    progress_callback(0.0, audio_duration)
                continue
            raise TranscriptionError(f"转写过程失败：{sanitize_runtime_error(str(exc))}") from exc

    raise TranscriptionError("转写过程失败：没有可用的运行时。")


def _transcribe_once(
    whisper_model_class,
    model_source: str,
    source_note: str,
    audio_path: Path,
    language: str,
    runtime_device: str,
    runtime_compute_type: str,
    status_callback: Callable[[str], None] | None,
    audio_duration: float | None,
    progress_callback: Callable[[float, float | None], None] | None,
    cancel_check: Callable[[], bool] | None,
) -> list[dict[str, Any]]:
    _raise_if_cancelled(cancel_check)
    if status_callback:
        status_callback(f"正在加载 Whisper 模型（{source_note}，{runtime_device}/{runtime_compute_type}）")
    model = build_whisper_model(
        whisper_model_class,
        model_source,
        runtime_device,
        runtime_compute_type,
    )

    _raise_if_cancelled(cancel_check)
    if status_callback:
        status_callback("正在运行 Whisper 转写")
    if progress_callback:
        progress_callback(0.0, audio_duration)

    segments_iter, _info = model.transcribe(
        str(audio_path),
        language=normalize_whisper_language(language),
        task="transcribe",
        beam_size=3,
        best_of=3,
        repetition_penalty=1.05,
        no_repeat_ngram_size=3,
        temperature=0.0,
        condition_on_previous_text=True,
        initial_prompt=_initial_prompt(language),
        hotwords=_hotwords(language),
        vad_filter=True,
    )

    segments: list[dict[str, Any]] = []
    for segment in segments_iter:
        _raise_if_cancelled(cancel_check)
        segments.append(
            {
                "start": float(segment.start),
                "end": float(segment.end),
                "text": normalize_transcript_text(segment.text, language),
            }
        )
        if progress_callback:
            progress_callback(float(segment.end), audio_duration)

    return merge_transcript_segments(segments)


def prepare_model(model_name: str = "base") -> dict[str, Any]:
    if model_name not in SUPPORTED_MODELS:
        raise TranscriptionError(f"不支持的模型：{model_name}")

    ready, message = is_model_ready(model_name)
    if ready:
        return {
            "model": model_name,
            "repo_id": MODEL_REPOS[model_name],
            "local_dir": str(get_local_model_dir(model_name)),
            "ready": True,
            "message": message,
        }

    if os.environ.get("XIAOE_ALLOW_MODEL_DOWNLOAD") != "1":
        target_dir = get_local_model_dir(model_name)
        raise TranscriptionError(
            "在线模型下载默认关闭，避免接口长时间无响应。"
            f"请手动下载 {MODEL_REPOS[model_name]} 到 {target_dir}，"
            "或设置环境变量 XIAOE_ALLOW_MODEL_DOWNLOAD=1 后重启服务再调用准备接口。"
        )

    try:
        from huggingface_hub import snapshot_download
    except Exception as exc:
        raise TranscriptionError(f"huggingface-hub 未安装或无法导入：{exc}") from exc

    repo_id = MODEL_REPOS[model_name]
    target_dir = get_local_model_dir(model_name)
    target_dir.mkdir(parents=True, exist_ok=True)
    try:
        path = snapshot_download(
            repo_id=repo_id,
            local_dir=str(target_dir),
            resume_download=True,
        )
        ready, message = is_model_ready(model_name)
        return {
            "model": model_name,
            "repo_id": repo_id,
            "path": str(path),
            "local_dir": str(target_dir),
            "ready": ready,
            "message": message,
        }
    except Exception as exc:
        raise TranscriptionError(
            "模型下载失败或长时间无响应。可以改为手动下载模型文件到 "
            f"{target_dir} 后再检查模型状态。原始错误：{sanitize_runtime_error(str(exc))}"
        ) from exc


def is_model_ready(model_name: str) -> tuple[bool, str]:
    if model_name not in SUPPORTED_MODELS:
        return False, f"不支持的模型：{model_name}"
    try:
        from faster_whisper import WhisperModel
    except Exception as exc:
        return False, f"faster-whisper 未安装或无法导入：{exc}"

    model_source, source_note = resolve_model_source(model_name)
    if not model_source:
        return False, _missing_model_message(model_name)

    try:
        WhisperModel(
            model_source,
            device="cpu",
            compute_type="int8",
            local_files_only=True,
            cpu_threads=1,
            num_workers=1,
        )
        return True, f"模型已可用：{source_note}"
    except Exception as exc:
        return False, f"模型文件存在但无法加载：{sanitize_runtime_error(str(exc))}"


def get_local_model_dir(model_name: str) -> Path:
    return LOCAL_MODEL_ROOT / f"faster-whisper-{model_name}"


def resolve_model_source(model_name: str) -> tuple[str | None, str]:
    local_dir = get_local_model_dir(model_name)
    if _looks_like_model_dir(local_dir):
        return str(local_dir), f"本地目录 {local_dir}"
    return None, ""


def _looks_like_model_dir(path: Path) -> bool:
    required = ["model.bin", "config.json"]
    return path.is_dir() and all((path / name).is_file() for name in required)


def build_runtime_candidates(device: str, compute_type: str) -> list[tuple[str, str]]:
    normalized_device = (device or "auto").strip().lower()
    normalized_compute_type = (compute_type or "auto").strip().lower()

    if normalized_device == "auto":
        cuda_compute = "float16" if normalized_compute_type == "auto" else normalized_compute_type
        return [("cuda", cuda_compute), ("cpu", "int8")]

    if normalized_compute_type == "auto":
        normalized_compute_type = "int8" if normalized_device == "cpu" else "float16"

    return [(normalized_device, normalized_compute_type)]


def normalize_runtime_options(device: str, compute_type: str) -> tuple[str, str]:
    return build_runtime_candidates(device, compute_type)[0]


def build_whisper_model(
    whisper_model_class,
    model_source: str,
    runtime_device: str,
    runtime_compute_type: str,
):
    kwargs = {
        "device": runtime_device,
        "compute_type": runtime_compute_type,
        "local_files_only": True,
    }
    if runtime_device == "cpu":
        kwargs["cpu_threads"] = CPU_THREAD_COUNT
        kwargs["num_workers"] = 1
    return whisper_model_class(model_source, **kwargs)


def merge_transcript_segments(segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None

    for segment in segments:
        text = str(segment.get("text") or "").strip()
        if not text:
            continue

        normalized = {
            "start": float(segment["start"]),
            "end": float(segment["end"]),
            "text": text,
        }

        if current is None:
            current = normalized
            continue

        if _should_start_new_segment(current, normalized):
            merged.append(current)
            current = normalized
        else:
            current = {
                "start": current["start"],
                "end": normalized["end"],
                "text": _join_segment_text(str(current["text"]), text),
            }

    if current is not None:
        merged.append(current)

    return merged


def _should_start_new_segment(current: dict[str, Any], next_segment: dict[str, Any]) -> bool:
    current_text = str(current["text"]).strip()
    next_text = str(next_segment["text"]).strip()
    gap = float(next_segment["start"]) - float(current["end"])
    candidate_text = _join_segment_text(current_text, next_text)
    candidate_duration = float(next_segment["end"]) - float(current["start"])
    current_duration = float(current["end"]) - float(current["start"])

    if gap > SEGMENT_MERGE_MAX_GAP_SECONDS:
        return True
    if len(candidate_text) > SEGMENT_MERGE_MAX_CHARS:
        return True
    if candidate_duration > SEGMENT_MERGE_MAX_DURATION_SECONDS:
        return True
    return _ends_sentence(current_text) and (
        len(current_text) >= SEGMENT_MERGE_MIN_CHARS
        or current_duration >= SEGMENT_MERGE_SOFT_DURATION_SECONDS
    )


def _join_segment_text(left: str, right: str) -> str:
    left = left.strip()
    right = right.strip()
    if not left:
        return right
    if not right:
        return left
    if _needs_space_between(left[-1], right[0]):
        return f"{left} {right}"
    return f"{left}{right}"


def _needs_space_between(left: str, right: str) -> bool:
    return left.isascii() and right.isascii() and left.isalnum() and right.isalnum()


def _ends_sentence(text: str) -> bool:
    return bool(text) and text.rstrip().endswith(tuple(SEGMENT_END_PUNCTUATION))


def _initial_prompt(language: str) -> str | None:
    if (language or "").lower().startswith("zh"):
        hotwords = _bounded_hotwords(language, max_words=MAX_INITIAL_PROMPT_HOTWORDS, max_chars=70)
        hotword_hint = "、".join(hotwords)
        if hotword_hint:
            hotword_hint = f"常见术语包括：{hotword_hint}。"
        return (
            "普通话中文课程口播。请逐字转写为简体中文，不翻译、不总结；"
            f"保留 AI、Claude、Codex、GitHub、Agent 等英文术语。{hotword_hint}"
        )
    return None


def _hotwords(language: str) -> str | None:
    words = _bounded_hotwords(language, max_chars=MAX_HOTWORDS_CHARS)
    if not words:
        return None
    return " ".join(words)


def _bounded_hotwords(language: str, max_words: int | None = None, max_chars: int = MAX_HOTWORDS_CHARS) -> list[str]:
    selected: list[str] = []
    total_chars = 0
    for word in _load_hotwords(language):
        separator = 1 if selected else 0
        next_total = total_chars + separator + len(word)
        if selected and next_total > max_chars:
            break
        if next_total > max_chars:
            continue
        selected.append(word)
        total_chars = next_total
        if max_words is not None and len(selected) >= max_words:
            break
    return selected


def _load_hotwords(language: str) -> list[str]:
    if not (language or "").lower().startswith("zh"):
        return []
    path = GLOSSARY_ROOT / "zh.txt"
    if not path.exists():
        return []

    words: list[str] = []
    seen: set[str] = set()
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        word = raw_line.strip()
        if not word or word.startswith("#"):
            continue
        if word in seen:
            continue
        seen.add(word)
        words.append(word)
    return words


def normalize_whisper_language(language: str) -> str | None:
    normalized = (language or "").strip().lower().replace("_", "-")
    if normalized in {"zh-cn", "zh-hans", "cmn-hans"}:
        return "zh"
    return normalized or None


def normalize_transcript_text(text: str, language: str) -> str:
    if not (language or "").lower().startswith("zh"):
        return text
    return _to_simplified_chinese(text)


def _to_simplified_chinese(text: str) -> str:
    converter = _get_opencc_converter()
    if converter:
        return converter.convert(text)
    return text


def _get_opencc_converter():
    global _OPENCC_CONVERTER, _OPENCC_LOAD_ATTEMPTED
    if _OPENCC_LOAD_ATTEMPTED:
        return _OPENCC_CONVERTER
    _OPENCC_LOAD_ATTEMPTED = True
    try:
        from opencc import OpenCC

        _OPENCC_CONVERTER = OpenCC("t2s")
    except Exception:
        _OPENCC_CONVERTER = None
    return _OPENCC_CONVERTER


def _raise_if_cancelled(cancel_check: Callable[[], bool] | None) -> None:
    if cancel_check and cancel_check():
        raise TranscriptionError("任务已停止。")


def sanitize_runtime_error(text: str) -> str:
    return sanitize_error(text)[-1000:]


def _missing_model_message(model_name: str) -> str:
    target_dir = get_local_model_dir(model_name)
    repo_id = MODEL_REPOS.get(model_name, model_name)
    return (
        f"Whisper 模型 {model_name} 尚未准备好。请先准备 {repo_id}，"
        f"或将完整模型文件放入 {target_dir}。至少需要 model.bin 和 config.json。"
    )
