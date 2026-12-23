#!/usr/bin/env python3
"""Generate natural native English MP3 audio files using free edge-tts.

Voices:
  - kids mode:    en-US-AnaNeural (bright, friendly, easy to follow for children)
  - general mode: en-US-AriaNeural (natural news/conversation clarity)

Usage:
  pip install edge-tts
  python3 scripts/generate_audio.py --out audio
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
from pathlib import Path

VOICES = {
    "kids": "en-US-AnaNeural",
    "general": "en-US-AriaNeural",
}


def extract_seed_passages(seed_js_path: Path) -> list[dict]:
    """Parse lesson ids, modes, and English passage text from src/data/seed-lessons.js."""
    text = seed_js_path.read_text(encoding="utf-8")
    blocks = re.split(r"\n  \{\n    id: '", text)[1:]
    lessons = []
    for block in blocks:
        lid = block.split("'", 1)[0]
        mode_m = re.search(r"mode:\s*'(kids|general)'", block)
        mode = mode_m.group(1) if mode_m else "general"
        passage_m = re.search(r"passage:\s*\[([\s\S]*?)\],", block)
        if not passage_m:
            continue
        sentences = re.findall(r"en:\s*'([^']+)'", passage_m.group(1))
        if sentences:
            lessons.append({"id": lid, "mode": mode, "text": " ".join(sentences)})
    return lessons


async def synthesize_mp3(text: str, voice: str, out_file: Path) -> None:
    import edge_tts

    out_file.parent.mkdir(parents=True, exist_ok=True)
    communicate = edge_tts.Communicate(text=text, voice=voice, rate="+0%")
    await communicate.save(str(out_file))


async def run_batch(lessons: list[dict], out_dir: Path, force: bool = False) -> dict:
    manifest: dict[str, str] = {}
    for item in lessons:
        out_file = out_dir / f"{item['id']}.mp3"
        voice = VOICES.get(item["mode"], VOICES["general"])
        if force or not out_file.exists():
            await synthesize_mp3(item["text"], voice, out_file)
            print(f"[ok] {out_file.name} ({voice})")
        manifest[item["id"]] = f"./audio/{item['id']}.mp3"
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate neural MP3 lesson audio with edge-tts")
    parser.add_argument("--seed", default="src/data/seed-lessons.js", help="Path to seed-lessons.js")
    parser.add_argument("--out", default="audio", help="Output audio directory")
    parser.add_argument("--force", action="store_true", help="Regenerate existing MP3 files")
    args = parser.parse_args()

    lessons = extract_seed_passages(Path(args.seed))
    if not lessons:
        print("No lessons found to synthesize.")
        return 1
    asyncio.run(run_batch(lessons, Path(args.out), force=args.force))
    print(f"Generated manifest for {len(lessons)} lessons in {args.out}/manifest.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
