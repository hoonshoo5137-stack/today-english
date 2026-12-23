import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import fetch_news_lessons as fnl


class TestFetchNewsLessons(unittest.TestCase):
    def test_kids_safety_filter_blocks_violent_item(self):
        items = fnl.parse_rss_items(fnl.DEMO_RSS_XML, mode="kids", limit=5)
        titles = [i["title"] for i in items]
        self.assertIn("Scientists Discover Glow-in-the-Dark Frog in Rainforest", titles)
        self.assertTrue(all("Violence" not in t and "murder" not in t.lower() for t in titles))

    def test_demo_payload_returns_both_modes(self):
        payload = fnl.build_daily_payload(demo=True)
        self.assertGreaterEqual(len(payload["kids"]), 1)
        self.assertGreaterEqual(len(payload["general"]), 1)

    def test_fallback_preserves_previous_feed_on_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            prev = Path(tmp) / "daily-feed.json"
            prev.write_text(
                json.dumps({"kids": [{"title": "Old Safe Story"}], "general": [{"title": "Old News"}]}),
                encoding="utf-8",
            )
            orig_fetch = fnl.fetch_url
            try:
                fnl.fetch_url = lambda url, timeout=12: (_ for _ in ()).throw(RuntimeError("offline"))
                payload = fnl.build_daily_payload(demo=False, previous_path=prev)
                self.assertTrue(payload["usedFallback"])
                self.assertEqual(payload["kids"][0]["title"], "Old Safe Story")
                self.assertEqual(payload["general"][0]["title"], "Old News")
            finally:
                fnl.fetch_url = orig_fetch


if __name__ == "__main__":
    unittest.main()
