// 배포 직전에만 실행: JS/CSS 주소 뒤에 ?v=버전을 붙여, 브라우저가 보관한 옛 파일 대신 새 파일을 받게 한다.
// 사용법: node scripts/stamp_version.mjs <버전> [폴더]   (저장소 원본에는 실행하지 않는다)
import fs from 'node:fs';
import path from 'node:path';

const [version, root = '.'] = process.argv.slice(2);
if (!/^[a-z0-9]+$/i.test(version || '')) throw new Error('버전(커밋 번호)이 필요합니다.');

function edit(file, fn) {
  const before = fs.readFileSync(file, 'utf8');
  const after = fn(before);
  if (after === before) throw new Error(`${file}: 바꿀 곳을 찾지 못했습니다.`);
  fs.writeFileSync(file, after, 'utf8');
}

const stamp = text => text.replace(/(['"])(\.{1,2}\/[^'"?]+\.(?:js|css))\1/g, `$1$2?v=${version}$1`);

edit(path.join(root, 'index.html'), stamp);
edit(path.join(root, 'sw.js'), text => stamp(text).replace('__BUILD_SHA__', version));

for (const name of fs.readdirSync(path.join(root, 'src'), { recursive: true })) {
  const file = path.join(root, 'src', name);
  if (!file.endsWith('.js')) continue;
  const before = fs.readFileSync(file, 'utf8');
  // import 문의 주소만 바꾼다
  const after = before.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"]\.{1,2}\/[^'"?]+\.js['"])/g, (_, head, ref) => head + stamp(ref));
  if (after !== before) fs.writeFileSync(file, after, 'utf8');
}
console.log(`버전 ${version}을 붙였습니다.`);
