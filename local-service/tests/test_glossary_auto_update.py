import tempfile
import unittest
from pathlib import Path

from app.glossary import (
    AUTO_SECTION_HEADER,
    extract_hotword_candidates,
    update_hotwords_from_segments,
)


class GlossaryAutoUpdateTests(unittest.TestCase):
    def test_extracts_reliable_course_hotwords(self):
        text = "今天讲前哨站、双语之路、Claude Code、Codex、GitHub 和 Design System。Agent 会参与工作流。"
        words = extract_hotword_candidates(text)

        self.assertIn("前哨站", words)
        self.assertIn("双语之路", words)
        self.assertIn("Claude Code", words)
        self.assertIn("Codex", words)
        self.assertIn("GitHub", words)
        self.assertIn("Design System", words)

    def test_auto_update_appends_without_duplicate_manual_words(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "zh.txt"
            path.write_text("# 手工热词\n\n前哨站\n", encoding="utf-8")
            segments = [
                {
                    "text": "前哨站今天讲 Claude Code、Codex、GitHub 和个人网站。",
                }
            ]

            added = update_hotwords_from_segments(segments, "zh-CN", path)
            content = path.read_text(encoding="utf-8")

            self.assertNotIn("前哨站", added)
            self.assertIn("Claude Code", added)
            self.assertIn(AUTO_SECTION_HEADER, content)
            self.assertEqual(content.count("前哨站"), 1)

            added_again = update_hotwords_from_segments(segments, "zh-CN", path)
            self.assertEqual(added_again, [])


if __name__ == "__main__":
    unittest.main()
