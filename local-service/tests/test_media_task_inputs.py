from app.main import CreateTaskRequest, _filter_request_headers, _filter_segment_urls, create_task
from app.media_extractor import FFMPEG_PROTOCOL_WHITELIST, _format_request_headers, _hls_input_options
from app.task_manager import TaskManager, TaskError, TranscriptTask
from fastapi import HTTPException
import unittest
from pathlib import Path


class MediaTaskInputTests(unittest.TestCase):
    def test_request_header_allowlist_filters_sensitive_values(self):
        headers = _filter_request_headers(
            {
                "Referer": "https://study.xiaoe-tech.com/",
                "User-Agent": "UA",
                "Cookie": "secret=1",
                "Authorization": "Bearer secret",
                "Origin": "https://study.xiaoe-tech.com",
                "X-Other": "ignored",
                "Accept": "video/*",
                "Bad": "line\r\nbreak",
            }
        )

        self.assertEqual(
            headers,
            {
                "referer": "https://study.xiaoe-tech.com/",
                "user-agent": "UA",
                "origin": "https://study.xiaoe-tech.com",
                "accept": "video/*",
            },
        )
        rendered = _format_request_headers(headers)
        self.assertIn("Referer: https://study.xiaoe-tech.com/\r\n", rendered)
        self.assertNotIn("Cookie:", rendered)
        self.assertNotIn("Authorization:", rendered)

    def test_hls_requires_endlist_but_fallback_modes_can_use_minimal_summary(self):
        summary = {"has_end_list": False, "has_ext_x_key": False}

        with self.assertRaises(TaskError):
            TaskManager._validate_playlist_summary(summary, "hls")

        TaskManager._validate_playlist_summary(summary, "mp4")
        TaskManager._validate_playlist_summary(summary, "segments")

    def test_segment_url_filter_only_accepts_http_urls(self):
        urls = _filter_segment_urls(
            [
                "https://media.example.test/0001.ts?token=1",
                "http://media.example.test/0002.ts",
                "file:///C:/secret.ts",
                "javascript:alert(1)",
                "https://media.example.test/0001.ts?token=1",
                "https://bad.example.test/a.ts\r\nHeader: injected",
            ]
        )

        self.assertEqual(
            urls,
            [
                "https://media.example.test/0001.ts?token=1",
                "http://media.example.test/0002.ts",
            ],
        )

    def test_full_mode_rejects_segment_fallback(self):
        request = CreateTaskRequest(
            course_title="Full course",
            playlist_url="https://media.example.test/0001.ts",
            media_kind="segments",
            segment_urls=[
                "https://media.example.test/0001.ts",
                "https://media.example.test/0002.ts",
            ],
            playlist_summary={"has_end_list": True, "has_ext_x_key": False},
            processing_mode="full",
            output_mode="audio_only",
        )

        with self.assertRaises(HTTPException) as caught:
            create_task(request)

        self.assertEqual(caught.exception.status_code, 400)
        self.assertIn("完整模式不能使用已播放媒体分片", caught.exception.detail)

    def test_ffmpeg_protocol_whitelist_allows_http_proxy(self):
        protocols = set(FFMPEG_PROTOCOL_WHITELIST.split(","))

        self.assertEqual(
            protocols,
            {"file", "http", "https", "tcp", "tls", "crypto", "httpproxy"},
        )

    def test_hls_options_are_only_used_for_hls_inputs(self):
        self.assertEqual(_hls_input_options("https://example.test/video.mp4"), [])
        self.assertEqual(_hls_input_options(r"C:\media\video.mp4"), [])

        options = _hls_input_options("https://example.test/media.m3u8?token=1")
        self.assertIn("-allowed_extensions", options)
        self.assertIn("httpproxy", ",".join(options))

    def test_segment_fallback_does_not_pass_headers_to_ffmpeg(self):
        task = TranscriptTask(
            task_id="task",
            course_title="course",
            playlist_url="https://example.test/segment.ts",
            playlist_summary={"has_end_list": True, "has_ext_x_key": False},
            media_kind="segments",
            request_headers={"referer": "https://study.xiaoe-tech.com/"},
            segment_urls=["https://example.test/segment.ts"],
            model="base",
            language="zh-CN",
            device="cpu",
            compute_type="int8",
            output_mode="audio_only",
            output_dir=Path("."),
        )

        self.assertEqual(TaskManager._media_request_headers(task), {})

        task.media_kind = "mp4"
        self.assertEqual(
            TaskManager._media_request_headers(task),
            {"referer": "https://study.xiaoe-tech.com/"},
        )


if __name__ == "__main__":
    unittest.main()
