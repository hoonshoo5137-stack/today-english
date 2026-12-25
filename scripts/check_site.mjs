#!/usr/bin/env node
/**
 * Zero-dependency static site & GitHub Pages integrity guard (v2).
 *
 * Automatically checks:
 * 1. HTML local src/href & <img/source srcset> paths
 * 2. CSS url(...) & @import paths
 * 3. JS static/dynamic ESM imports (string-safe comment stripping, bare-specifier error without importmap)
 * 4. JS fetch('./...') & navigator.serviceWorker.register('./...') local paths
 * 5. Leading-'/' root-relative paths (error on project GitHub Pages)
 * 6. Linux case-sensitive filename matching
 * 7. Service Worker sw.js CORE_ASSETS existence
 * 8. manifest.json (start_url, icons[].src) & daily-feed.json local asset paths
 * 9. Full JS/MJS syntax check (node --check) & JSON parse validity
 *
 * Zero manual input, zero API keys, zero npm dependencies.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.github', 'tests', '__pycache__']);
const EXTERNAL_RE = /^(https?:|data:|blob:|mailto:|tel:|#|\/\/)/i;

function listFilesRecursive(rootDir, baseDir = rootDir) {
  const out = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(baseDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(rootDir, full));
    } else if (entry.isFile()) {
      out.push(path.relative(rootDir, full).replaceAll('\\', '/'));
    }
  }
  return out.sort();
}

function stripQueryAndHash(ref) {
  return String(ref || '').split('#')[0].split('?')[0].trim();
}

function existsCaseSensitive(rootDir, targetAbsPath) {
  const rel = path.relative(rootDir, targetAbsPath);
  if (!rel || rel.startsWith('..')) return false;
  const parts = rel.split(path.sep);
  let cur = rootDir;
  for (const part of parts) {
    if (!part || part === '.') continue;
    let names;
    try {
      names = fs.readdirSync(cur);
    } catch {
      return false;
    }
    if (!names.includes(part)) return false;
    cur = path.join(cur, part);
  }
  return fs.existsSync(cur);
}

function findCaseInsensitiveMatch(rootDir, relTarget) {
  const parts = relTarget.split('/').filter(Boolean);
  let cur = rootDir;
  const actual = [];
  for (const part of parts) {
    let names;
    try {
      names = fs.readdirSync(cur);
    } catch {
      return null;
    }
    const found = names.find(n => n.toLowerCase() === part.toLowerCase());
    if (!found) return null;
    actual.push(found);
    cur = path.join(cur, found);
  }
  return actual.join('/');
}

/**
 * String-safe JS comment stripper that preserves newlines and string literals
 * (including strings containing '//' such as 'https://example.com' or '//path').
 */
function stripCommentsPreservingStringsAndLines(code) {
  let out = '';
  let i = 0;
  const len = code.length;
  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    // Single-line comment
    if (ch === '/' && next === '/') {
      while (i < len && code[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) {
        out += code[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < len) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    // String or template literal
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const c = code[i];
        out += c;
        if (c === '\\' && i + 1 < len) {
          out += code[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function collectImportMapSpecifiers(absRoot, allFiles) {
  const specs = new Set();
  for (const rel of allFiles) {
    if (path.extname(rel).toLowerCase() !== '.html') continue;
    const html = fs.readFileSync(path.join(absRoot, rel), 'utf8');
    const re = /<script[^>]*type\s*=\s*["']importmap["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
      try {
        const json = JSON.parse(m[1]);
        if (json && json.imports && typeof json.imports === 'object') {
          for (const key of Object.keys(json.imports)) specs.add(key);
        }
      } catch {
        // invalid JSON in importmap will be caught separately if needed
      }
    }
  }
  return specs;
}

function checkLocalRef(rootDir, fromFile, rawRef, kind, optional = false, resolveFromRoot = false) {
  const cleaned = stripQueryAndHash(rawRef);
  if (!cleaned || EXTERNAL_RE.test(cleaned)) return null;

  // Root-relative paths like '/app.js' 404 on project GitHub Pages (user.github.io/repo/)
  if (cleaned.startsWith('/')) {
    return {
      severity: 'error',
      kind: `${kind} (루트 절대 경로)`,
      file: fromFile,
      ref: rawRef,
      message: `'/'로 시작하는 경로는 GitHub Pages 하위 주소(/저장소명/)에서 404가 납니다. './...' 상대 경로를 쓰세요: ${rawRef}`,
    };
  }

  const baseDir = resolveFromRoot ? rootDir : path.dirname(path.join(rootDir, fromFile));
  const candidate = path.resolve(baseDir, cleaned);
  const relTarget = path.relative(rootDir, candidate).replaceAll('\\', '/');

  if (relTarget.startsWith('..')) {
    return {
      severity: optional ? 'warn' : 'error',
      kind,
      file: fromFile,
      ref: rawRef,
      message: `저장소 바깥 경로를 참조합니다: ${rawRef}`,
    };
  }

  if (fs.existsSync(candidate)) {
    if (!existsCaseSensitive(rootDir, candidate)) {
      return {
        severity: 'error',
        kind: `${kind} (대소문자 불일치)`,
        file: fromFile,
        ref: rawRef,
        message: `대소문자가 달라 Linux GitHub Pages에서 404가 납니다: ${relTarget}`,
      };
    }
    return null;
  }

  const actualRel = findCaseInsensitiveMatch(rootDir, relTarget);
  if (actualRel && actualRel !== relTarget) {
    return {
      severity: 'error',
      kind: `${kind} (대소문자 불일치)`,
      file: fromFile,
      ref: rawRef,
      message: `대소문자가 달라 Linux GitHub Pages에서 404가 납니다: 참조=${relTarget}, 실제=${actualRel}`,
    };
  }

  return {
    severity: optional ? 'warn' : 'error',
    kind,
    file: fromFile,
    ref: rawRef,
    message: optional
      ? `선택 모듈이 없습니다(try/catch 폴백 동작): ${relTarget}`
      : `파일이 없습니다 (404 위험): ${relTarget}`,
  };
}

function findLineNumber(content, index) {
  return content.slice(0, Math.max(0, index)).split('\n').length;
}

function isInsideTryBlock(content, matchIndex) {
  const before = content.slice(Math.max(0, matchIndex - 240), matchIndex);
  return /\btry\s*\{[^}]*$/s.test(before);
}

function parseSrcsetUrls(srcsetValue) {
  return String(srcsetValue || '')
    .split(',')
    .map(part => part.trim().split(/\s+/)[0])
    .filter(Boolean);
}

export function checkSite(rootDir) {
  const absRoot = path.resolve(rootDir);
  const allFiles = listFilesRecursive(absRoot);
  const importMapSpecs = collectImportMapSpecifiers(absRoot, allFiles);
  const errors = [];
  const warnings = [];
  const stats = {
    htmlFiles: 0,
    cssFiles: 0,
    jsFiles: 0,
    jsonFiles: 0,
    refsChecked: 0,
    syntaxChecked: 0,
  };

  const record = issue => {
    if (!issue) return;
    if (issue.severity === 'error') errors.push(issue);
    else warnings.push(issue);
  };

  for (const rel of allFiles) {
    const full = path.join(absRoot, rel);
    const ext = path.extname(rel).toLowerCase();

    if (ext === '.html') {
      stats.htmlFiles += 1;
      const text = fs.readFileSync(full, 'utf8');
      const attrRe = /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
      let m;
      while ((m = attrRe.exec(text)) !== null) {
        const ref = m[1];
        if (EXTERNAL_RE.test(ref)) continue;
        stats.refsChecked += 1;
        const issue = checkLocalRef(absRoot, rel, ref, 'HTML 참조');
        if (issue) {
          issue.line = findLineNumber(text, m.index);
          record(issue);
        }
      }

      const srcsetRe = /\bsrcset\s*=\s*["']([^"']+)["']/gi;
      while ((m = srcsetRe.exec(text)) !== null) {
        for (const ref of parseSrcsetUrls(m[1])) {
          if (EXTERNAL_RE.test(ref)) continue;
          stats.refsChecked += 1;
          const issue = checkLocalRef(absRoot, rel, ref, 'HTML srcset');
          if (issue) {
            issue.line = findLineNumber(text, m.index);
            record(issue);
          }
        }
      }
    }

    if (ext === '.css') {
      stats.cssFiles += 1;
      const text = fs.readFileSync(full, 'utf8');
      const cleanCss = text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
      let m;
      const urlRe = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;
      while ((m = urlRe.exec(cleanCss)) !== null) {
        const ref = m[1].trim();
        if (!ref || EXTERNAL_RE.test(ref)) continue;
        stats.refsChecked += 1;
        const issue = checkLocalRef(absRoot, rel, ref, 'CSS url()');
        if (issue) {
          issue.line = findLineNumber(cleanCss, m.index);
          record(issue);
        }
      }

      const importRe = /@import\s+(?:url\(\s*)?["']([^"']+)["']/gi;
      while ((m = importRe.exec(cleanCss)) !== null) {
        const ref = m[1].trim();
        if (!ref || EXTERNAL_RE.test(ref)) continue;
        stats.refsChecked += 1;
        const issue = checkLocalRef(absRoot, rel, ref, 'CSS @import');
        if (issue) {
          issue.line = findLineNumber(cleanCss, m.index);
          record(issue);
        }
      }
    }

    if (ext === '.js' || ext === '.mjs') {
      stats.jsFiles += 1;
      const text = fs.readFileSync(full, 'utf8');

      // 1) JS syntax check via node --check
      stats.syntaxChecked += 1;
      try {
        execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
      } catch (err) {
        const msg = (err.stderr?.toString() || err.message || '').trim().split('\n')[0];
        record({
          severity: 'error',
          kind: 'JS 문법 오류',
          file: rel,
          ref: '',
          message: msg || 'JavaScript 문법 오류',
        });
      }

      const codeOnly = stripCommentsPreservingStringsAndLines(text);

      // 2) Static ESM import / export ... from (excludes dynamic import())
      const staticImportRe = /\b(?:import|export)\s+(?:(?:[\w*{},\s]+\s+from\s+)|(?=\s*["']))["']([^"']+)["']/g;
      let m;
      while ((m = staticImportRe.exec(codeOnly)) !== null) {
        const ref = m[1];
        if (EXTERNAL_RE.test(ref)) continue;
        if (!ref.startsWith('.') && !ref.startsWith('/')) {
          // Bare-specifier import fails in browser without importmap
          if (!importMapSpecs.has(ref) && !ref.startsWith('node:')) {
            stats.refsChecked += 1;
            record({
              severity: 'error',
              kind: '맨이름 import (importmap 없음)',
              file: rel,
              line: findLineNumber(codeOnly, m.index),
              ref,
              message: `브라우저에서 importmap 없이 맨이름 import를 쓰면 즉시 실패합니다: '${ref}'`,
            });
          }
          continue;
        }
        stats.refsChecked += 1;
        const issue = checkLocalRef(absRoot, rel, ref, 'JS import 누락');
        if (issue) {
          issue.line = findLineNumber(codeOnly, m.index);
          record(issue);
        }
      }

      // 3) Dynamic import expression
      const dynImportRe = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
      while ((m = dynImportRe.exec(codeOnly)) !== null) {
        const ref = m[1];
        if (EXTERNAL_RE.test(ref)) continue;
        if (!ref.startsWith('.') && !ref.startsWith('/')) {
          if (!importMapSpecs.has(ref) && !ref.startsWith('node:')) {
            stats.refsChecked += 1;
            record({
              severity: 'error',
              kind: '맨이름 import (importmap 없음)',
              file: rel,
              line: findLineNumber(codeOnly, m.index),
              ref,
              message: `동적 import에 importmap 없는 맨이름 모듈이 있습니다: '${ref}'`,
            });
          }
          continue;
        }
        stats.refsChecked += 1;
        const optional = isInsideTryBlock(codeOnly, m.index);
        const issue = checkLocalRef(absRoot, rel, ref, '동적 import', optional);
        if (issue) {
          issue.line = findLineNumber(codeOnly, m.index);
          record(issue);
        }
      }

      // 4) fetch('./...') & serviceWorker.register('./...') local string paths
      const fetchRe = /\bfetch\s*\(\s*["']([^"']+)["']/g;
      while ((m = fetchRe.exec(codeOnly)) !== null) {
        const ref = m[1];
        if (EXTERNAL_RE.test(ref)) continue;
        stats.refsChecked += 1;
        const issue = checkLocalRef(absRoot, rel, ref, 'fetch 경로', false, true);
        if (issue) {
          issue.line = findLineNumber(codeOnly, m.index);
          record(issue);
        }
      }

      const swRegRe = /serviceWorker\.register\s*\(\s*["']([^"']+)["']/g;
      while ((m = swRegRe.exec(codeOnly)) !== null) {
        const ref = m[1];
        if (EXTERNAL_RE.test(ref)) continue;
        stats.refsChecked += 1;
        const issue = checkLocalRef(absRoot, rel, ref, 'SW 등록 경로', false, true);
        if (issue) {
          issue.line = findLineNumber(codeOnly, m.index);
          record(issue);
        }
      }

      // 5) Service worker CORE_ASSETS check
      if (path.basename(rel) === 'sw.js') {
        const coreMatch = text.match(/CORE_ASSETS\s*=\s*\[([\s\S]*?)\]/);
        if (coreMatch) {
          const itemRe = /["']([^"']+)["']/g;
          let cm;
          while ((cm = itemRe.exec(coreMatch[1])) !== null) {
            const ref = cm[1];
            if (EXTERNAL_RE.test(ref)) continue;
            stats.refsChecked += 1;
            const issue = checkLocalRef(absRoot, rel, ref, 'SW 캐시 누락');
            if (issue) record(issue);
          }
        }
      }
    }

    if (ext === '.json') {
      stats.jsonFiles += 1;
      const text = fs.readFileSync(full, 'utf8');
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        record({
          severity: 'error',
          kind: 'JSON 형식 오류',
          file: rel,
          ref: '',
          message: err.message,
        });
        continue;
      }

      const baseName = path.basename(rel).toLowerCase();
      if (baseName === 'manifest.json' && parsed && typeof parsed === 'object') {
        if (typeof parsed.start_url === 'string' && !EXTERNAL_RE.test(parsed.start_url)) {
          stats.refsChecked += 1;
          record(checkLocalRef(absRoot, rel, parsed.start_url, 'manifest start_url'));
        }
        if (Array.isArray(parsed.icons)) {
          for (const icon of parsed.icons) {
            if (icon && typeof icon.src === 'string' && !EXTERNAL_RE.test(icon.src)) {
              stats.refsChecked += 1;
              record(checkLocalRef(absRoot, rel, icon.src, 'manifest 아이콘'));
            }
          }
        }
      }

      if (baseName === 'daily-feed.json' && parsed && typeof parsed === 'object') {
        const checkAssetObj = obj => {
          if (!obj || typeof obj !== 'object') return;
          for (const key of ['audioUrl', 'audio', 'image', 'imageUrl', 'src', 'asset']) {
            const val = obj[key];
            if (typeof val === 'string' && val.trim() && !EXTERNAL_RE.test(val)) {
              stats.refsChecked += 1;
              record(checkLocalRef(absRoot, rel, val, `daily-feed ${key}`));
            }
          }
        };
        for (const mode of ['kids', 'general']) {
          if (Array.isArray(parsed[mode])) {
            parsed[mode].forEach(checkAssetObj);
          }
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats,
  };
}

export function formatMarkdownSummary(result) {
  const badge = result.ok ? '✅ 통과 (배포 안전)' : `❌ 실패 (오류 ${result.errors.length}건 발견)`;
  const lines = [
    `## GitHub Pages 배포 전 자동 검사 (v2) — ${badge}`,
    '',
    `| 항목 | 수량 |`,
    `| --- | ---: |`,
    `| HTML 파일 | ${result.stats.htmlFiles} |`,
    `| CSS 파일 | ${result.stats.cssFiles} |`,
    `| JS/MJS 파일 (문법 검사 포함) | ${result.stats.jsFiles} |`,
    `| JSON 파일 | ${result.stats.jsonFiles} |`,
    `| 확인한 로컬 경로·import | ${result.stats.refsChecked} |`,
    `| 오류(배포 차단) | ${result.errors.length} |`,
    `| 주의(선택 모듈) | ${result.warnings.length} |`,
    '',
  ];

  if (result.errors.length > 0) {
    lines.push('### 발견된 오류 (즉시 수정 필요)', '');
    lines.push('| 유형 | 파일 | 위치/참조 | 내용 |');
    lines.push('| --- | --- | --- | --- |');
    for (const e of result.errors) {
      const loc = e.line ? `L${e.line}: ${e.ref || '-'}` : (e.ref || '-');
      lines.push(`| ${e.kind} | \`${e.file}\` | \`${loc}\` | ${e.message} |`);
    }
    lines.push('');
  }

  if (result.warnings.length > 0) {
    lines.push('### 참고 (선택 모듈)', '');
    for (const w of result.warnings) {
      lines.push(`- \`${w.file}\`: ${w.message}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function main() {
  const targetDir = process.argv[2] || '.';
  const result = checkSite(targetDir);
  const md = formatMarkdownSummary(result);

  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`, 'utf8');
    } catch {
      // ignore summary write failures outside writable runners
    }
  }

  console.log(md);
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
