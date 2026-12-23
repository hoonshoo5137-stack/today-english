const BLOCKED_EN_PATTERNS = [
  /\bmurder\w*\b/i,
  /\bkill(?:ed|ing|er|s)?\b/i,
  /\bhomicid\w*\b/i,
  /\bsuicid\w*\b/i,
  /\bterror\w*\b/i,
  /\bshoot(?:ing|er|s)?\b/i,
  /\bgun(?:s|fire|man)?\b/i,
  /\bviolen(?:t|ce)\b/i,
  /\bwar(?:fare|s)?\b/i,
  /\bmissile\w*\b/i,
  /\bbomb(?:ing|s)?\b/i,
  /\babus(?:e|ed|ing)\b/i,
  /\bgambl\w*\b/i,
  /\bcasino\w*\b/i,
  /\bporn\w*\b/i,
  /\bdrug(?:s)?\b/i,
  /\boverdos\w*\b/i,
  /\bfatal(?:ity|ities)?\b/i,
  /\bblood(?:y|shed)?\b/i,
  /\bcrime\w*\b/i,
  /\barrest\w*\b/i,
  /\bprison\w*\b/i,
  /\bstab(?:bed|bing)?\b/i,
  /\bfraud\w*\b/i,
  /\bpolitics?\b/i,
  /\belection\w*\b/i,
];

const BLOCKED_KO_TERMS = [
  '살인', '자살', '테러', '총격', '폭력', '전쟁', '미사일', '폭탄', '학대',
  '도박', '카지노', '마약', '성범죄', '사망 사고', '범죄', '체포', '교도소',
  '흉기', '사기', '정치 갈등', '탄핵', '불법',
];

export function isSafeForKids(text) {
  const normalized = String(text || '').trim();
  if (!normalized) return false;
  for (const re of BLOCKED_EN_PATTERNS) {
    if (re.test(normalized)) return false;
  }
  for (const term of BLOCKED_KO_TERMS) {
    if (normalized.includes(term)) return false;
  }
  return true;
}
