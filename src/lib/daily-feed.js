import { isSafeForKids } from './safety.js';

function cleanText(raw) {
  return String(raw || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function splitIntoSentences(text, maxCount = 4) {
  const cleaned = cleanText(text);
  if (!cleaned) return [];
  const rawParts = cleaned
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length >= 6);
  const parts = rawParts.length > 0 ? rawParts : [cleaned];
  return parts.slice(0, maxCount);
}

function isDemoUrl(url) {
  return /^https?:\/\/(?:www\.)?example\.com\b/i.test(String(url || '').trim());
}

function buildQuizFromItem(title, sentences, mode) {
  const words = title
    .replace(/[^A-Za-z\s'-]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 4);
  const target = words[Math.min(words.length - 1, 2)] || 'news';
  const blanked = title.replace(new RegExp(`\\b${target}\\b`), '______');
  const distractors = mode === 'kids' ? ['quiet', 'sleepy'] : ['static', 'unrelated'];
  const options = [target, ...distractors].filter((v, i, a) => a.indexOf(v) === i);

  const sampleSentence = sentences[0] || title;
  const orderWords = sampleSentence
    .split(/\s+/)
    .slice(0, 6);
  const rotated = [...orderWords.slice(1), orderWords[0]].filter(Boolean);

  return {
    fillBlank: {
      promptEn: blanked.includes('______') ? blanked : `${title} — ______`,
      promptKo: '오늘 뉴스 제목에 들어갈 알맞은 단어를 골라 보세요.',
      options,
      answer: target,
      explainKo: `오늘 기사 원문 표현은 "${target}"예요.`,
    },
    wordOrder: {
      promptKo: '오늘 뉴스 문장의 앞부분을 순서대로 눌러 완성해 보세요.',
      words: rotated.length >= 2 ? rotated : orderWords,
      answer: orderWords.join(' '),
      explainKo: '원문 문장의 어순을 그대로 따라가 보세요.',
    },
    dialogue: {
      promptEn: `Friend: "Did you hear today's news about ${target}?"`,
      promptKo: '친구가 오늘 뉴스를 아는지 물어볼 때 가장 자연스러운 대답은?',
      options: [
        `Yes! ${title}.`,
        'I lost my umbrella yesterday.',
        'The chair is near the window.',
      ],
      answer: `Yes! ${title}.`,
      explainKo: '오늘 읽은 뉴스 핵심 내용으로 자연스럽게 답하는 표현이에요.',
    },
  };
}

export function normalizeDailyFeed(payload, { allowDemo = false } = {}) {
  if (!payload || typeof payload !== 'object') return [];
  const date = typeof payload.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.date)
    ? payload.date
    : '';
  if (!date) return [];

  const lessons = [];
  const modes = ['kids', 'general'];
  const levels = ['beginner', 'intermediate', 'advanced'];

  for (const mode of modes) {
    const rawItems = Array.isArray(payload[mode]) ? payload[mode] : [];
    const filtered = rawItems.filter(item => {
      if (!item || typeof item !== 'object') return false;
      const title = cleanText(item.title);
      const summary = cleanText(item.summary);
      if (!title) return false;
      if (!allowDemo && isDemoUrl(item.sourceUrl)) return false;
      if (mode === 'kids' && !isSafeForKids(`${title} ${summary}`)) return false;
      return true;
    });

    filtered.forEach((item, idx) => {
      const title = cleanText(item.title);
      const summary = cleanText(item.summary) || title;
      const sentences = splitIntoSentences(summary, 4);
      // 번역이 없는 문장(번역 서버 장애 등)은 기존 안내문을 보여 준다
      const ko = (en, fallback) => cleanText(item.ko?.[en]) || fallback;
      const passage = [
        { en: title, ko: ko(title, '오늘의 해외 뉴스 제목 (원문)') },
        ...sentences.map(s => ({ en: s, ko: ko(s, '원문 본문 문장 · 모르는 단어는 눌러 확인하세요.') })),
      ];
      const speakingSentences = [
        { en: title, ko: ko(title, '오늘 뉴스 제목 따라 말하기') },
        ...sentences.slice(0, 2).map(s => ({ en: s, ko: ko(s, '핵심 문장 따라 말하기') })),
      ];

      for (const level of levels) {
        lessons.push({
          id: `${date}_${mode}_${level}_news_${idx + 1}`,
          date,
          mode,
          level,
          category: mode === 'kids' ? '오늘 뉴스·키즈' : '오늘 뉴스·시사',
          emoji: mode === 'kids' ? '📰' : '🌍',
          titleEn: title,
          titleKo: `오늘의 뉴스 (${date})`,
          sourceUrl: typeof item.sourceUrl === 'string' ? item.sourceUrl : '',
          isDailyNews: true,
          passage,
          speakingSentences,
          grammar: {
            pattern: 'Today’s headline structure',
            explainKo: '실제 뉴스 제목과 본문에서 자주 쓰는 현재형·핵심 명사 구조를 확인해 보세요.',
            examples: [
              { en: title, ko: ko(title, '원문 헤드라인') },
              { en: sentences[0] || title, ko: ko(sentences[0] || title, '핵심 요약 문장') },
            ],
          },
          quiz: buildQuizFromItem(title, sentences, mode),
        });
      }
    });
  }

  return lessons;
}

export async function fetchDailyFeedLessons(url = './src/data/daily-feed.json', options = {}) {
  try {
    const fetchFn = options.fetchFn || (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) return [];
    const res = await fetchFn(url, { cache: 'no-store' });
    if (!res || !res.ok) return [];
    const data = await res.json();
    return normalizeDailyFeed(data, { allowDemo: Boolean(options.allowDemo) });
  } catch {
    return [];
  }
}
