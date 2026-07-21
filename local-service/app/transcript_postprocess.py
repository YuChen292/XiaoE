from __future__ import annotations

import re
from typing import Any


SENTENCE_ENDINGS = "。！？!?；;"


def build_cleaned_text(segments: list[dict[str, Any]]) -> str:
    paragraphs = _build_paragraphs(segments)
    return "\n\n".join(paragraphs).strip() + "\n"


def build_optimized_markdown(segments: list[dict[str, Any]]) -> str:
    paragraphs = _build_paragraphs(segments)
    body = "\n\n".join(paragraphs)
    return (
        "# 转写整理稿\n\n"
        "> 本稿由本地规则自动整理生成：保留原始语义，只做空格、重复口癖、断句和段落层面的轻量清洗。"
        "如需逐字核对，请以 transcript_raw.txt 和 transcript_timestamps.txt 为准。\n\n"
        "## 正文\n\n"
        f"{body}\n"
    )


def _build_paragraphs(segments: list[dict[str, Any]]) -> list[str]:
    paragraphs: list[str] = []
    current = ""
    previous_end: float | None = None

    for segment in segments:
        text = _clean_segment_text(str(segment.get("text") or ""))
        if not text:
            continue

        start = _safe_float(segment.get("start"))
        gap = None if previous_end is None or start is None else start - previous_end
        should_break = bool(current and (gap is not None and gap >= 1.6))
        if current and len(current) >= 180 and _ends_sentence(current):
            should_break = True
        if current and len(current) >= 260:
            should_break = True

        if should_break:
            paragraphs.append(current)
            current = text
        else:
            current = _join_text(current, text)

        previous_end = _safe_float(segment.get("end")) or previous_end

    if current:
        paragraphs.append(current)

    return [_clean_paragraph(paragraph) for paragraph in paragraphs if paragraph.strip()]


def _clean_segment_text(text: str) -> str:
    text = text.replace("\u3000", " ").replace("\ufffd", "")
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"([嗯呃额啊])([，,。])?(?:\s*\1[，,。]?){2,}", r"\1，", text)
    text = re.sub(r"(然后[，,。]?)(?:\s*然后[，,。]?){2,}", "然后，", text)
    text = re.sub(r"\s+([，。！？；：、,.!?;:])", r"\1", text)
    text = re.sub(r"([（【《])\s+", r"\1", text)
    text = re.sub(r"\s+([）】》])", r"\1", text)
    return text


def _clean_paragraph(text: str) -> str:
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"^[嗯呃额啊][，,。]\s*", "", text)
    return text


def _join_text(left: str, right: str) -> str:
    if not left:
        return right
    if not right:
        return left
    if _needs_space(left[-1], right[0]):
        return f"{left} {right}"
    return left + right


def _needs_space(left: str, right: str) -> bool:
    return bool(re.match(r"[A-Za-z0-9]", left) and re.match(r"[A-Za-z0-9]", right))


def _ends_sentence(text: str) -> bool:
    return bool(text and text[-1] in SENTENCE_ENDINGS)


def _safe_float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None
