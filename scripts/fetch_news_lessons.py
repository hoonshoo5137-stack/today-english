#!/usr/bin/env python3
"""Daily free RSS news fetcher with kids/general safety filter and fallback preservation.

Uses pure Python stdlib (no paid dependencies).
Usage:
  python3 scripts/fetch_news_lessons.py --demo
  python3 scripts/fetch_news_lessons.py --out src/data/daily-feed.json
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import itertools
import json
import re
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from zoneinfo import ZoneInfo

# 다른 회사 이름을 빌리지 않고 일반 피드 읽기 프로그램으로 밝힌다
USER_AGENT = "Mozilla/5.0 (compatible; rss-reader/1.0)"

FEEDS = {
    "kids": [
        "https://newsforkids.net/feed/",
        "https://sciencejournalforkids.org/feed/",
    ],
    "general": [
        "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml",
        "https://feeds.bbci.co.uk/news/technology/rss.xml",
    ],
}

# Aligned with src/lib/safety.js
BLOCKED_EN_PATTERNS = [
    re.compile(r"\bmurder\w*\b", re.I),
    re.compile(r"\bkill(?:ed|ing|er|s)?\b", re.I),
    re.compile(r"\bhomicid\w*\b", re.I),
    re.compile(r"\bsuicid\w*\b", re.I),
    re.compile(r"\bterror\w*\b", re.I),
    re.compile(r"\bshoot(?:ing|er|s)?\b", re.I),
    re.compile(r"\bgun(?:s|fire|man)?\b", re.I),
    re.compile(r"\bviolen(?:t|ce)\b", re.I),
    re.compile(r"\bwar(?:fare|s)?\b", re.I),
    re.compile(r"\bmissile\w*\b", re.I),
    re.compile(r"\bbomb(?:ing|s)?\b", re.I),
    re.compile(r"\babus(?:e|ed|ing)\b", re.I),
    re.compile(r"\bgambl\w*\b", re.I),
    re.compile(r"\bcasino\w*\b", re.I),
    re.compile(r"\bporn\w*\b", re.I),
    re.compile(r"\bdrug(?:s)?\b", re.I),
    re.compile(r"\boverdos\w*\b", re.I),
    re.compile(r"\bfatal(?:ity|ities)?\b", re.I),
    re.compile(r"\bblood(?:y|shed)?\b", re.I),
    re.compile(r"\bcrime\w*\b", re.I),
    re.compile(r"\barrest\w*\b", re.I),
    re.compile(r"\bprison\w*\b", re.I),
    re.compile(r"\bstab(?:bed|bing)?\b", re.I),
    re.compile(r"\bfraud\w*\b", re.I),
    re.compile(r"\bpolitics?\b", re.I),
    re.compile(r"\belection\w*\b", re.I),
]

DEMO_RSS_XML = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Demo Feed</title>
  <item>
    <title>Scientists Discover Glow-in-the-Dark Frog in Rainforest</title>
    <description>A tiny tree frog shines softly under special light, helping researchers study forest life.</description>
    <link>https://example.com/frog-discovery</link>
  </item>
  <item>
    <title>Breaking: Violence and murder suspect arrested downtown</title>
    <description>Police responded to an overnight crime scene.</description>
    <link>https://example.com/unsafe</link>
  </item>
  <item>
    <title>Solar Roofs Help Schools Cut Daytime Power Costs</title>
    <description>Community schools report steadier electricity bills after adding rooftop solar panels.</description>
    <link>https://example.com/solar-schools</link>
  </item>
</channel></rss>
"""


def is_safe_for_kids(text: str) -> bool:
    if not text or not text.strip():
        return False
    return not any(p.search(text) for p in BLOCKED_EN_PATTERNS)


def strip_html(text: str) -> str:
    text = html.unescape(re.sub(r"<[^>]+>", " ", text or ""))
    return re.sub(r"\s+", " ", text).strip()


CONTENT_TAG = "{http://purl.org/rss/1.0/modules/content/}encoded"


def drop_boilerplate(text: str) -> str:
    """사이트 꼬리말("The post ... appeared first on ...")과 "+ ..." 부가자료 목록을 뺀다."""
    text = re.sub(r"\s*\bThe post\b(?:(?!\bThe post\b).)*?\bappeared first on\b.*$", "", text)
    text = re.sub(r"(?<=[.!?…])\s*Source$", "", text)  # NewsForKids 원문 링크 글자
    text = re.sub(r"^\+ .*$", "", text)  # 부가자료 목록만 있는 요약
    return text.strip()


def pick_summary(node: ET.Element) -> str:
    """요약을 쓰되, 꼬리말을 빼고 남는 것이 없으면 본문의 Abstract 앞 5문장을 쓴다."""
    summary = drop_boilerplate(strip_html(node.findtext("description") or ""))
    if summary:
        return summary
    body = re.match(r"Abstract\s+(.+)", drop_boilerplate(strip_html(node.findtext(CONTENT_TAG) or "")))
    if not body:
        return ""
    return " ".join(re.split(r"(?<=[.!?])\s+", body.group(1))[:5])


def parse_rss_items(xml_text: str, mode: str = "general", limit: int = 3) -> list[dict]:
    root = ET.fromstring(xml_text)
    items: list[dict] = []
    for node in root.findall(".//item"):
        title = strip_html(node.findtext("title") or "")
        desc = pick_summary(node)
        link = (node.findtext("link") or "").strip()
        if not title or not desc:  # 읽을 본문이 없는 기사는 싣지 않는다
            continue
        if mode == "kids" and not is_safe_for_kids(f"{title} {desc}"):
            continue
        items.append({"title": title, "summary": desc, "sourceUrl": link, "mode": mode})
        if len(items) >= limit:
            break
    return items


def fetch_url(url: str, timeout: int = 12) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def lesson_sentences(item: dict) -> list[str]:
    """앱(src/lib/daily-feed.js)이 화면에 쓰는 제목과 앞 4문장. 나누는 규칙이 앱과 같아야 한다."""
    text = item.get("summary") or item["title"]
    parts = [s for s in re.split(r"(?<=[.!?])\s+", text) if len(s) >= 6] or [text]
    return [item["title"], *parts[:4]]


def translate_ko(text: str) -> str:
    """무료 번역(MyMemory, 하루 5000자). 한글이 없는 답(한도 초과 안내 등)은 버린다."""
    query = urllib.parse.urlencode({"q": text, "langpair": "en|ko", "mt": 1})
    data = json.loads(fetch_url(f"https://api.mymemory.translated.net/get?{query}"))
    ko = strip_html((data.get("responseData") or {}).get("translatedText") or "")
    ok = str(data.get("responseStatus")) == "200" and re.search(r"[가-힣]", ko)
    return ko if ok else ""


def add_translations(payload: dict, previous: dict) -> None:
    """문장별 한글 번역을 item["ko"]에 넣는다. 어제 번역은 다시 쓰고, 실패한 문장은 비워 둔다."""
    items = [i for mode in ("kids", "general") for i in payload[mode]]
    known: dict = {}
    for mode in ("kids", "general"):
        for old in previous.get(mode) or []:
            known.update(old.get("ko") or {})
    failures = 0
    for item in items:
        item["ko"] = {}
        for sentence in lesson_sentences(item):
            if sentence not in known and failures < 3:  # 번역 서버가 막히면 더 묻지 않는다
                try:
                    known[sentence] = translate_ko(sentence)
                except Exception as exc:
                    print(f"[warn] translation failed: {exc}", file=sys.stderr)
                if not known.get(sentence):
                    known.pop(sentence, None)
                    failures += 1
            if known.get(sentence):
                item["ko"][sentence] = known[sentence]


def mix(groups: list[list[dict]], limit: int = 3) -> list[dict]:
    """사이트마다 한 편씩 번갈아 고른다. 한 곳이 비면 다른 곳이 채운다."""
    rows = itertools.zip_longest(*groups)
    return [item for row in rows for item in row if item][:limit]


def is_demo_feed(payload: dict) -> bool:
    for mode in ("kids", "general"):
        for item in payload.get(mode) or []:
            if "example.com" in str(item.get("sourceUrl", "")):
                return True
    return False


def build_daily_payload(demo: bool = False, previous_path: Path | None = None) -> dict:
    today = dt.datetime.now(ZoneInfo("Asia/Seoul")).date().isoformat()
    result: dict = {"date": today, "kids": [], "general": [], "usedFallback": False}

    if demo:
        result["kids"] = parse_rss_items(DEMO_RSS_XML, mode="kids", limit=3)
        result["general"] = parse_rss_items(DEMO_RSS_XML, mode="general", limit=3)
        return result

    for mode, urls in FEEDS.items():
        groups: list[list[dict]] = []
        for url in urls:
            try:
                xml_text = fetch_url(url)
                groups.append(parse_rss_items(xml_text, mode=mode, limit=3))
                if mode == "general" and sum(map(len, groups)) >= 3:
                    break
            except Exception as exc:
                print(f"[warn] failed to fetch {url}: {exc}", file=sys.stderr)
        if mode == "kids":
            result[mode] = mix(groups)
        else:
            result[mode] = [item for group in groups for item in group][:3]

    if (not result["kids"] or not result["general"]) and previous_path and previous_path.exists():
        try:
            prev = json.loads(previous_path.read_text(encoding="utf-8"))
            if not is_demo_feed(prev):
                for mode in ("kids", "general"):
                    if not result[mode] and prev.get(mode):
                        result[mode] = prev[mode]
                        result["usedFallback"] = True
        except Exception:
            pass

    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch daily RSS items safely for Today English")
    parser.add_argument("--demo", action="store_true", help="Run with built-in sample RSS XML")
    parser.add_argument("--out", default="src/data/daily-feed.json", help="Output JSON path")
    args = parser.parse_args()

    out_path = Path(args.out)
    try:
        previous = json.loads(out_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        previous = {}
    payload = build_daily_payload(demo=args.demo, previous_path=out_path)
    if not args.demo:
        add_translations(payload, previous)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved {len(payload['kids'])} kids / {len(payload['general'])} general items to {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
