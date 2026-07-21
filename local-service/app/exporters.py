from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .transcript_postprocess import build_cleaned_text, build_optimized_markdown
from .utils import format_srt_timestamp


def write_transcript_files(output_dir: Path, segments: list[dict[str, Any]]) -> dict[str, str]:
    raw_text = "".join(segment["text"] for segment in segments).strip()
    raw_path = output_dir / "transcript_raw.txt"
    cleaned_path = output_dir / "transcript_cleaned.txt"
    optimized_path = output_dir / "transcript_optimized.md"
    timestamp_path = output_dir / "transcript_timestamps.txt"
    srt_path = output_dir / "subtitles.srt"
    segments_path = output_dir / "segments.json"

    raw_path.write_text(raw_text + "\n", encoding="utf-8")
    cleaned_path.write_text(build_cleaned_text(segments), encoding="utf-8")
    optimized_path.write_text(build_optimized_markdown(segments), encoding="utf-8")

    timestamp_lines = []
    srt_blocks = []
    for index, segment in enumerate(segments, start=1):
        start = float(segment["start"])
        end = float(segment["end"])
        text = str(segment["text"]).strip()
        timestamp_lines.append(f"[{format_srt_timestamp(start)} --> {format_srt_timestamp(end)}] {text}")
        srt_blocks.append(
            f"{index}\n{format_srt_timestamp(start)} --> {format_srt_timestamp(end)}\n{text}\n"
        )

    timestamp_path.write_text("\n".join(timestamp_lines) + "\n", encoding="utf-8")
    srt_path.write_text("\n".join(srt_blocks), encoding="utf-8")
    segments_path.write_text(json.dumps(segments, ensure_ascii=False, indent=2), encoding="utf-8")

    return {
        "transcript_raw": str(raw_path),
        "transcript_cleaned": str(cleaned_path),
        "transcript_optimized": str(optimized_path),
        "transcript_timestamps": str(timestamp_path),
        "subtitles": str(srt_path),
        "segments": str(segments_path),
    }


def write_run_info(output_dir: Path, info: dict[str, Any]) -> str:
    path = output_dir / "run_info.json"
    path.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(path)
