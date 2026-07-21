import tempfile
import unittest
from pathlib import Path

from app.exporters import write_transcript_files
from app.transcript_postprocess import build_cleaned_text, build_optimized_markdown


class TranscriptPostprocessTests(unittest.TestCase):
    def test_cleaned_text_keeps_meaning_and_splits_paragraphs(self):
        segments = [
            {"start": 0, "end": 1, "text": " 嗯嗯嗯，今天讲 Claude Code。 "},
            {"start": 1.2, "end": 2, "text": "它可以帮助我们做个人网站。"},
            {"start": 4, "end": 5, "text": "然后然后然后，下一步看 Codex。"},
        ]

        cleaned = build_cleaned_text(segments)

        self.assertIn("今天讲 Claude Code。它可以帮助我们做个人网站。", cleaned)
        self.assertIn("\n\n", cleaned)
        self.assertIn("下一步看 Codex。", cleaned)
        self.assertNotIn("嗯嗯嗯", cleaned)
        self.assertNotIn("然后然后然后", cleaned)

    def test_optimized_markdown_is_conservative_reading_copy(self):
        markdown = build_optimized_markdown(
            [{"start": 0, "end": 1, "text": "今天讲前哨站和双语之路。"}]
        )

        self.assertTrue(markdown.startswith("# 转写整理稿"))
        self.assertIn("## 正文", markdown)
        self.assertIn("今天讲前哨站和双语之路。", markdown)

    def test_exporter_writes_cleaned_and_optimized_files(self):
        segments = [{"start": 0, "end": 1, "text": "今天讲 Codex。"}]
        with tempfile.TemporaryDirectory() as tmp:
            files = write_transcript_files(Path(tmp), segments)

            self.assertIn("transcript_cleaned", files)
            self.assertIn("transcript_optimized", files)
            self.assertTrue(Path(files["transcript_cleaned"]).exists())
            self.assertTrue(Path(files["transcript_optimized"]).exists())


if __name__ == "__main__":
    unittest.main()
