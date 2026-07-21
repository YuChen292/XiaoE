import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from app.main import CreateTaskRequest, create_task as create_task_endpoint
from app.task_manager import TaskManager


class AudioOnlyTaskTests(unittest.TestCase):
    def test_task_completes_after_audio_extraction_without_transcription(self):
        with tempfile.TemporaryDirectory() as tmp:
            manager = TaskManager(Path(tmp))

            def fake_extract_audio(_media_input, output_audio_path, *_args, **_kwargs):
                output_audio_path.write_bytes(b"audio")

            with (
                patch("app.task_manager.extract_audio", side_effect=fake_extract_audio),
                patch("app.task_manager.get_media_duration", return_value=12.3),
                patch("app.task_manager.transcribe_audio") as transcribe_audio,
            ):
                task = manager.create_task(
                    course_title="Audio only",
                    playlist_url="https://example.test/video.mp4",
                    playlist_summary={"has_end_list": True, "has_ext_x_key": False},
                    model="medium",
                    language="zh-CN",
                    device="cpu",
                    compute_type="int8",
                    test_duration_seconds=120,
                    media_kind="mp4",
                    output_mode="audio_only",
                )

                deadline = time.time() + 3
                while task.status not in {"completed", "failed", "cancelled"} and time.time() < deadline:
                    time.sleep(0.05)

                self.assertEqual(task.status, "completed")
                self.assertTrue(task.audio_done)
                self.assertFalse(task.transcript_done)
                self.assertIn("source_audio", task.files)
                self.assertIn("run_info", task.files)
                transcribe_audio.assert_not_called()

    def test_api_audio_only_skips_model_readiness_check(self):
        payload = {
            "course_title": "Audio only",
            "playlist_url": "https://example.test/video.mp4",
            "media_url": "https://example.test/video.mp4",
            "media_kind": "mp4",
            "playlist_summary": {
                "has_end_list": True,
                "has_ext_x_key": False,
                "encryption_methods": [],
            },
            "model": "large-v3",
            "language": "zh-CN",
            "output_mode": "audio_only",
            "test_duration_seconds": 120,
        }

        with (
            patch("app.main.is_model_ready", return_value=(False, "missing")) as is_model_ready,
            patch("app.main.task_manager.create_task") as create_task_mock,
        ):
            create_task_mock.return_value.public_dict.return_value = {"task_id": "audio-only"}
            response = create_task_endpoint(CreateTaskRequest(**payload))

        self.assertEqual(response, {"task_id": "audio-only"})
        is_model_ready.assert_not_called()
        self.assertEqual(create_task_mock.call_args.kwargs["output_mode"], "audio_only")


if __name__ == "__main__":
    unittest.main()
