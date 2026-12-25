import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('stamps every local js/css reference so a new deploy is never served from browser cache', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stamp-'));
  for (const name of ['index.html', 'sw.js', 'src']) fs.cpSync(name, path.join(dir, name), { recursive: true });
  execFileSync(process.execPath, ['scripts/stamp_version.mjs', 'abc1234', dir]);
  const read = name => fs.readFileSync(path.join(dir, name), 'utf8');

  assert.match(read('index.html'), /src="\.\/src\/app\.js\?v=abc1234"/);
  assert.match(read('index.html'), /href="\.\/styles\.css\?v=abc1234"/);
  assert.match(read('sw.js'), /today-english-abc1234/);
  assert.match(read('sw.js'), /'\.\/src\/lib\/daily-feed\.js\?v=abc1234'/);
  assert.match(read('src/app.js'), /register\('\.\/sw\.js'\)/); // 서비스워커 주소는 고정이어야 한다
  for (const name of fs.readdirSync(path.join(dir, 'src'), { recursive: true }).filter(n => n.endsWith('.js'))) {
    assert.doesNotMatch(read(path.join('src', name)), /(?:from|import)\s*\(?\s*['"]\.[^'"?]+['"]/, name);
  }
  fs.rmSync(dir, { recursive: true });
});
