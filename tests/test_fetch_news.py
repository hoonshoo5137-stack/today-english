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

    def _items(self, desc, content=""):
        xml = (
            '<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><item>'
            f"<title>How do algae communicate?</title><link>https://a.b/c</link>"
            f"<description><![CDATA[{desc}]]></description>"
            f"<content:encoded><![CDATA[{content}]]></content:encoded></item></channel></rss>"
        )
        return fnl.parse_rss_items(xml, mode="kids")

    FOOTER = '<p>The post <a href="x">How do algae communicate?</a> appeared first on <a href="y">Science Journal for Kids</a>.</p>'

    def test_uses_abstract_when_summary_is_only_boilerplate(self):
        got = self._items(
            "<p>+ Audio version of article<br>+ Skill practice</p>" + self.FOOTER,
            "<h2>Abstract</h2><p>Did you know that cells communicate?&nbsp;They do. A. B. C. D.</p>" + self.FOOTER,
        )
        self.assertEqual(got[0]["summary"], "Did you know that cells communicate? They do. A. B. C.")

    def test_keeps_real_summary_and_drops_footer(self):
        got = self._items("<p>Algae + light make food. The post office is near.</p>" + self.FOOTER)
        self.assertEqual(got[0]["summary"], "Algae + light make food. The post office is near.")

    def test_drops_source_link_word_only_at_end(self):
        got = self._items('Today we look at animals. <p><a href="z">Source</a></p>')
        self.assertEqual(got[0]["summary"], "Today we look at animals.")
        got = self._items("The sun is an energy Source")
        self.assertEqual(got[0]["summary"], "The sun is an energy Source")

    def test_kids_mixes_sites_and_survives_one_failure(self):
        def feed(name):
            items = "".join(
                f"<item><title>{name}{n}</title><description>Nice story {n}.</description></item>" for n in range(4)
            )
            return f"<rss><channel>{items}</channel></rss>"

        orig, down = fnl.fetch_url, set()

        def fake(url, timeout=12):
            if any(d in url for d in down):
                raise RuntimeError("404")
            return feed("N" if "newsforkids" in url else "S" if "sciencejournal" in url else "B")

        try:
            fnl.fetch_url = fake
            titles = lambda: [i["title"] for i in fnl.build_daily_payload()["kids"]]
            self.assertEqual(titles(), ["N0", "S0", "N1"])
            down.add("newsforkids")
            self.assertEqual(titles(), ["S0", "S1", "S2"])
        finally:
            fnl.fetch_url = orig

    def test_skips_item_without_readable_text(self):
        self.assertEqual(self._items("+ Audio version of article " + self.FOOTER), [])

    def test_safety_filter_also_checks_abstract(self):
        self.assertEqual(self._items("+ Audio " + self.FOOTER, "Abstract The bomb was found."), [])

    def test_translations_reuse_previous_and_drop_bad_answers(self):
        asked = []
        orig = fnl.fetch_url

        def fake(url, timeout=12):
            q = fnl.urllib.parse.parse_qs(fnl.urllib.parse.urlparse(url).query)["q"][0]
            asked.append(q)
            text = "MYMEMORY WARNING: LIMIT" if "Second" in q else "제목 번역"
            return json.dumps({"responseStatus": 200, "responseData": {"translatedText": text}})

        payload = {"kids": [{"title": "New title", "summary": "First line. Second line."}], "general": []}
        try:
            fnl.fetch_url = fake
            fnl.add_translations(payload, {"kids": [{"ko": {"First line.": "첫 줄."}}]})
        finally:
            fnl.fetch_url = orig
        self.assertEqual(asked, ["New title", "Second line."])
        self.assertEqual(payload["kids"][0]["ko"], {"New title": "제목 번역", "First line.": "첫 줄."})


if __name__ == "__main__":
    unittest.main()
