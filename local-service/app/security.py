from __future__ import annotations

import re
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit


SENSITIVE_QUERY_PARTS = (
    "access_token",
    "auth",
    "authorization",
    "credential",
    "expires",
    "key",
    "policy",
    "secret",
    "security-token",
    "session",
    "sig",
    "sign",
    "signature",
    "time",
    "timestamp",
    "token",
    "uuid",
)


def redact_url(url: str) -> str:
    if not url:
        return ""
    try:
        parts = urlsplit(url)
        query = []
        for name, value in parse_qsl(parts.query, keep_blank_values=True):
            lower_name = name.lower()
            if any(part in lower_name for part in SENSITIVE_QUERY_PARTS) or len(value) > 32:
                query.append((name, "[REDACTED]"))
            else:
                query.append((name, value))
        return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), ""))
    except Exception:
        return re.sub(r"([?&][^=]*(?:token|sign|key|auth|uuid|time)[^=]*=)[^&#\s]+", r"\1[REDACTED]", url)


def sanitize_error(text: str) -> str:
    if not text:
        return ""
    text = re.sub(r"https?://[^\s\"']+", lambda match: redact_url(match.group(0)), text)
    text = re.sub(
        r"(?i)(authorization|cookie|token|sign|signature|uuid|time)=([^&\s\"']+)",
        r"\1=[REDACTED]",
        text,
    )
    return text[-4000:]


def safe_course_dir_name(title: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", title or "untitled_course")
    cleaned = re.sub(r"\s+", "_", cleaned).strip("._ ")
    return cleaned[:80] or "untitled_course"


def ensure_child_path(parent: Path, child: Path) -> Path:
    parent_resolved = parent.resolve()
    child_resolved = child.resolve()
    if parent_resolved not in child_resolved.parents and child_resolved != parent_resolved:
        raise ValueError("输出路径越界。")
    return child_resolved
