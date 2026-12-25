import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkSite } from '../scripts/check_site.mjs';

function makeTempSite(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'te-guard-v2-'));
  if (!files['package.json']) {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}', 'utf8');
  }
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return dir;
}

test('passes on clean relative-path site with valid manifest and daily-feed', () => {
  const dir = makeTempSite({
    'index.html': '<!doctype html><script type="module" src="./src/app.js"></script><link rel="stylesheet" href="./styles.css" />',
    'styles.css': 'body { background: #fff; }',
    'src/app.js': 'import { x } from "./mod.js"; fetch("./src/data/daily-feed.json"); navigator.serviceWorker.register("./sw.js"); console.log(x);',
    'src/mod.js': 'export const x = 1;',
    'src/data/daily-feed.json': JSON.stringify({ date: '2026-12-24', kids: [], general: [] }),
    'manifest.json': JSON.stringify({ start_url: './index.html', icons: [{ src: 'data:image/svg+xml,ok' }] }),
    'sw.js': 'const CORE_ASSETS = ["./index.html", "./styles.css", "./src/app.js", "./src/mod.js"];',
  });
  const res = checkSite(dir);
  assert.equal(res.ok, true, JSON.stringify(res.errors, null, 2));
  assert.equal(res.errors.length, 0);
});

test('catches missing ESM import (12/23 mini-dict.js reproduction)', () => {
  const dir = makeTempSite({
    'index.html': '<script type="module" src="./src/app.js"></script>',
    'src/app.js': 'import { lookupWord } from "./data/mini-dict.js"; console.log(lookupWord);',
  });
  const res = checkSite(dir);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some(e => e.ref.includes('mini-dict.js')));
});

test('catches CSS url() and @import missing files', () => {
  const dir = makeTempSite({
    'styles.css': '@import "./missing.css"; body { background-image: url("./bg.png"); }',
  });
  const res = checkSite(dir);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some(e => e.kind === 'CSS @import' && e.ref === './missing.css'));
  assert.ok(res.errors.some(e => e.kind === 'CSS url()' && e.ref === './bg.png'));
});

test('catches missing <img srcset> candidates', () => {
  const dir = makeTempSite({
    'index.html': '<img src="./ok.png" srcset="./ok.png 1x, ./missing-2x.png 2x" />',
    'ok.png': 'x',
  });
  const res = checkSite(dir);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some(e => e.kind === 'HTML srcset' && e.ref === './missing-2x.png'));
});

test('catches missing fetch() and serviceWorker.register() paths', () => {
  const dir = makeTempSite({
    'src/app.js': 'fetch("./nope.json"); navigator.serviceWorker.register("./missing-sw.js");',
  });
  const res = checkSite(dir);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some(e => e.kind === 'fetch 경로' && e.ref === './nope.json'));
  assert.ok(res.errors.some(e => e.kind === 'SW 등록 경로' && e.ref === './missing-sw.js'));
});

test('catches bare-specifier import without importmap', () => {
  const dir = makeTempSite({
    'src/app.js': 'import _ from "lodash"; console.log(_);',
  });
  const res = checkSite(dir);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some(e => e.kind.includes('맨이름 import') && e.ref === 'lodash'));
});

test('catches leading-"/" root-relative paths on GitHub Pages', () => {
  const dir = makeTempSite({
    'index.html': '<script type="module" src="/app.js"></script>',
    'app.js': 'console.log(1);',
  });
  const res = checkSite(dir);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some(e => e.kind.includes('루트 절대 경로') && e.ref === '/app.js'));
});

test('preserves string containing "//" so trailing import is still checked', () => {
  const dir = makeTempSite({
    'src/app.js': 'const url = "https://example.com"; import { a } from "./gone.js"; console.log(url, a);',
  });
  const res = checkSite(dir);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some(e => e.ref === './gone.js'));
});

test('catches missing manifest.json icon and daily-feed.json local audio path', () => {
  const dir = makeTempSite({
    'manifest.json': JSON.stringify({ start_url: './index.html', icons: [{ src: './icon-192.png' }] }),
    'index.html': '<h1>hi</h1>',
    'src/data/daily-feed.json': JSON.stringify({
      date: '2026-12-24',
      kids: [{ title: 'T', summary: 'S', sourceUrl: 'https://bbc.co.uk/a', audioUrl: './audio/missing.mp3' }],
      general: [],
    }),
  });
  const res = checkSite(dir);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some(e => e.kind === 'manifest 아이콘' && e.ref === './icon-192.png'));
  assert.ok(res.errors.some(e => e.kind === 'daily-feed audioUrl' && e.ref === './audio/missing.mp3'));
});

test('catches Linux case mismatch, SW CORE_ASSETS missing, broken JSON, and JS syntax error', () => {
  const dir = makeTempSite({
    'index.html': '<script type="module" src="./src/App.js"></script>',
    'src/app.js': 'const broken = ;',
    'sw.js': 'const CORE_ASSETS = ["./missing-core.js"];',
    'bad.json': '{ invalid',
  });
  const res = checkSite(dir);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some(e => e.kind.includes('대소문자 불일치')));
  assert.ok(res.errors.some(e => e.kind === 'JS 문법 오류'));
  assert.ok(res.errors.some(e => e.kind === 'SW 캐시 누락'));
  assert.ok(res.errors.some(e => e.kind === 'JSON 형식 오류'));
});

test('downgrades missing dynamic import inside try/catch to warning', () => {
  const dir = makeTempSite({
    'src/app.js': 'try { await import("./optional-config.js"); } catch {}',
  });
  const res = checkSite(dir);
  assert.equal(res.ok, true);
  assert.equal(res.warnings.length, 1);
  assert.ok(res.warnings[0].ref === './optional-config.js');
});
