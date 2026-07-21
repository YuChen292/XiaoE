from __future__ import annotations

import re
from collections import Counter
from pathlib import Path
from typing import Any


AUTO_SECTION_HEADER = "# 自动从转写稿提取的热词，请人工定期审阅。"
AUTO_SECTION_FOOTER = "# 自动热词结束"
DEFAULT_GLOSSARY_DIR = Path(__file__).resolve().parents[1] / "glossary"
DEFAULT_ZH_GLOSSARY = DEFAULT_GLOSSARY_DIR / "zh.txt"
MAX_AUTO_HOTWORDS = 80

ENGLISH_STOPWORDS = {
    "and",
    "are",
    "for",
    "from",
    "not",
    "now",
    "of",
    "or",
    "the",
    "this",
    "to",
    "what",
    "with",
}

TECH_TOKEN_ALLOWLIST = {
    "AI",
    "Agent",
    "Agents",
    "Claude",
    "Claude Code",
    "Codex",
    "GPT",
    "GPT-5",
    "GitHub",
    "OpenAI",
    "Anthropic",
    "Gemini",
    "Grok",
    "DeepSeek",
    "Doubao",
    "YouTube",
    "Playwright",
    "Computer Use",
    "UI",
    "UX",
    "UI/UX",
    "HTML",
    "CSS",
    "JavaScript",
    "TypeScript",
    "React",
    "Next.js",
    "Token",
    "token",
    "Vibe Coding",
    "vibe coding",
    "Design System",
    "design system",
}

CHINESE_PHRASE_ALLOWLIST = {
    "前哨站",
    "双语之路",
    "小鹅通",
    "小红书",
    "知识付费",
    "系统付费",
    "结果付费",
    "智能平权",
    "个人网站",
    "独立站",
    "设计系统",
    "组件库",
    "模板库",
    "动效库",
    "工作流",
    "提示词",
    "提示词工程",
    "前端设计",
    "信息可视化",
    "财务复盘",
    "身体指标",
    "项目进度",
}


def update_hotwords_from_segments(
    segments: list[dict[str, Any]],
    language: str,
    glossary_path: Path = DEFAULT_ZH_GLOSSARY,
) -> list[str]:
    if not (language or "").lower().startswith("zh"):
        return []

    text = "".join(str(segment.get("text") or "") for segment in segments)
    candidates = extract_hotword_candidates(text)
    if not candidates:
        return []

    existing_words = _read_glossary_words(glossary_path)
    additions = [word for word in candidates if word not in existing_words]
    if not additions:
        return []

    _merge_auto_hotwords(glossary_path, additions)
    return additions


def extract_hotword_candidates(text: str) -> list[str]:
    normalized = _normalize_text(text)
    candidates: list[str] = []
    candidates.extend(_extract_known_phrases(normalized))
    candidates.extend(_extract_english_tokens(normalized))
    return _dedupe_preserve_order(candidates)[:MAX_AUTO_HOTWORDS]


def _normalize_text(text: str) -> str:
    return (
        text.replace("\ufffd", "")
        .replace("﹐", "，")
        .replace("﹑", "、")
        .replace("﹔", "；")
    )


def _extract_known_phrases(text: str) -> list[str]:
    return [phrase for phrase in sorted(CHINESE_PHRASE_ALLOWLIST) if phrase in text]


def _extract_english_tokens(text: str) -> list[str]:
    token_counts = Counter(re.findall(r"\b[A-Za-z][A-Za-z0-9_.+/-]{1,39}\b", text))
    candidates: list[str] = []

    for phrase in sorted(TECH_TOKEN_ALLOWLIST, key=len, reverse=True):
        if re.search(rf"(?<![A-Za-z0-9]){re.escape(phrase)}(?![A-Za-z0-9])", text):
            candidates.append(phrase)

    for token, count in token_counts.most_common():
        lowered = token.lower()
        if lowered in ENGLISH_STOPWORDS:
            continue
        if count < 2 and token not in TECH_TOKEN_ALLOWLIST:
            continue
        if token.islower() and token not in TECH_TOKEN_ALLOWLIST:
            continue
        if re.fullmatch(r"[A-Z]{2,}(?:-[A-Z0-9]+)?", token) or re.search(r"[A-Z].*[a-z]|[a-z].*[A-Z]", token):
            candidates.append(token)

    return candidates


def _read_glossary_words(path: Path) -> set[str]:
    if not path.exists():
        return set()
    words = set()
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        word = raw_line.strip()
        if not word or word.startswith("#"):
            continue
        words.add(word)
    return words


def _merge_auto_hotwords(path: Path, additions: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    original = path.read_text(encoding="utf-8") if path.exists() else ""
    manual, auto_words = _split_manual_and_auto(original)
    merged_auto = _dedupe_preserve_order(auto_words + additions)[:MAX_AUTO_HOTWORDS]

    content = manual.rstrip() + "\n\n" + AUTO_SECTION_HEADER + "\n"
    content += "\n".join(merged_auto)
    content += "\n" + AUTO_SECTION_FOOTER + "\n"
    path.write_text(content, encoding="utf-8")


def _split_manual_and_auto(content: str) -> tuple[str, list[str]]:
    if AUTO_SECTION_HEADER not in content:
        return content.rstrip(), []

    manual, rest = content.split(AUTO_SECTION_HEADER, 1)
    auto_body = rest.split(AUTO_SECTION_FOOTER, 1)[0]
    auto_words = []
    for raw_line in auto_body.splitlines():
        word = raw_line.strip()
        if not word or word.startswith("#"):
            continue
        auto_words.append(word)
    return manual.rstrip(), auto_words


def _dedupe_preserve_order(words: list[str]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for word in words:
        cleaned = word.strip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        result.append(cleaned)
    return result
