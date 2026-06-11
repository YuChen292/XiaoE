from __future__ import annotations

import json
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any


HOST_NAME = "xiaoe_media_probe_launcher"
PROJECT_ROOT = Path(__file__).resolve().parents[1]
SERVICE_ROOT = PROJECT_ROOT / "local-service"
HEALTH_URL = "http://127.0.0.1:8765/api/health"
START_TIMEOUT_SECONDS = 30


def main() -> None:
    message = read_message()
    if not message:
        write_message({"ok": False, "error": "未收到 Native Host 消息。"})
        return

    message_type = message.get("type")
    if message_type != "ensureService":
        write_message({"ok": False, "error": f"不支持的 Native Host 消息：{message_type}"})
        return

    write_message(ensure_service())


def ensure_service() -> dict[str, Any]:
    if is_service_healthy():
        return {"ok": True, "ready": True, "alreadyRunning": True}

    python_path = resolve_python()
    if not python_path:
        return {
            "ok": False,
            "ready": False,
            "error": (
                "未找到本地服务 Python 环境。请先运行 scripts\\setup-local-service.ps1，"
                "或确认 local-service\\.venv312 / local-service\\.venv 存在。"
            ),
        }

    if not SERVICE_ROOT.exists():
        return {"ok": False, "ready": False, "error": f"本地服务目录不存在：{SERVICE_ROOT}"}

    stdout_path = SERVICE_ROOT / "service.stdout.log"
    stderr_path = SERVICE_ROOT / "service.stderr.log"

    try:
        with stdout_path.open("ab") as stdout_file, stderr_path.open("ab") as stderr_file:
            subprocess.Popen(
                [
                    str(python_path),
                    "-m",
                    "uvicorn",
                    "app.main:app",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "8765",
                ],
                cwd=str(SERVICE_ROOT),
                stdin=subprocess.DEVNULL,
                stdout=stdout_file,
                stderr=stderr_file,
                creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
                close_fds=True,
            )
    except OSError as exc:
        return {"ok": False, "ready": False, "error": f"启动本地服务失败：{exc}"}

    deadline = time.monotonic() + START_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if is_service_healthy():
            return {"ok": True, "ready": True, "alreadyRunning": False}
        time.sleep(0.5)

    return {
        "ok": False,
        "ready": False,
        "error": f"本地服务启动后仍未通过健康检查。请查看日志：{stderr_path}",
    }


def resolve_python() -> Path | None:
    candidates = [
        SERVICE_ROOT / ".venv312" / "Scripts" / "python.exe",
        SERVICE_ROOT / ".venv" / "Scripts" / "python.exe",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def is_service_healthy() -> bool:
    try:
        with urllib.request.urlopen(HEALTH_URL, timeout=2) as response:
            if response.status != 200:
                return False
            payload = json.loads(response.read().decode("utf-8"))
            return payload.get("status") == "ok" and payload.get("local_only") is True
    except (OSError, ValueError, urllib.error.URLError):
        return False


def read_message() -> dict[str, Any] | None:
    raw_length = sys.stdin.buffer.read(4)
    if len(raw_length) == 0:
        return None
    if len(raw_length) != 4:
        raise RuntimeError("Native Host 消息长度头不完整。")
    message_length = struct.unpack("<I", raw_length)[0]
    message = sys.stdin.buffer.read(message_length)
    if len(message) != message_length:
        raise RuntimeError("Native Host 消息正文不完整。")
    return json.loads(message.decode("utf-8"))


def write_message(message: dict[str, Any]) -> None:
    encoded = json.dumps(message, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # Keep native-host failures visible to the extension.
        write_message({"ok": False, "ready": False, "error": str(exc), "host": HOST_NAME})
