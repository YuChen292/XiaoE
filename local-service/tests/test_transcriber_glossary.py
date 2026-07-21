import unittest

from app.transcriber import MAX_HOTWORDS_CHARS, _hotwords, _initial_prompt, _load_hotwords


class TranscriberGlossaryTests(unittest.TestCase):
    def test_chinese_hotwords_are_loaded(self):
        words = _load_hotwords("zh-CN")
        self.assertIn("前哨站", words)
        self.assertIn("Claude Code", words)
        self.assertIn("GitHub", words)

    def test_hotwords_are_only_used_for_chinese(self):
        self.assertIsNone(_hotwords("en"))
        self.assertIn("前哨站", _hotwords("zh-CN") or "")

    def test_initial_prompt_mentions_domain_terms(self):
        prompt = _initial_prompt("zh-CN") or ""
        self.assertIn("课程口播", prompt)
        self.assertIn("Claude", prompt)
        self.assertIn("前哨站", prompt)

    def test_prompt_and_hotwords_are_bounded(self):
        prompt = _initial_prompt("zh-CN") or ""
        hotwords = _hotwords("zh-CN") or ""

        self.assertLessEqual(len(prompt), 180)
        self.assertLessEqual(len(hotwords), MAX_HOTWORDS_CHARS)
        self.assertIn("Claude Code", hotwords)


if __name__ == "__main__":
    unittest.main()
