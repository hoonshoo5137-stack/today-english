/**
 * Zero-cost 3-turn A/B Roleplay scenarios tied to Today English lessons.
 * - Curated dialogues for flagship kids/general lessons
 * - Smart fallback builder for any daily/future lesson
 */

const CURATED_ROLEPLAYS = {
  '2026-12-23_kids_beginner': [
    {
      foxEn: 'Look at the night sky! Why do stars twinkle?',
      foxKo: '밤하늘을 봐! 별은 왜 반짝일까?',
      hintEn: 'Because air moves around the Earth.',
      hintKo: '공기가 지구 주변을 움직이기 때문이야.',
    },
    {
      foxEn: 'Great answer! Are stars actually big or small?',
      foxKo: '좋은 대답이야! 별은 실제로 클까, 작을까?',
      hintEn: 'Stars are very big and bright.',
      hintKo: '별은 아주 크고 밝아.',
    },
    {
      foxEn: 'Awesome! Why do they look tiny to us?',
      foxKo: '멋져! 그런데 왜 우리 눈에는 작아 보일까?',
      hintEn: 'They sit far away in space.',
      hintKo: '우주 아주 멀리에 있기 때문이야.',
    },
  ],
  '2026-12-22_kids_beginner': [
    {
      foxEn: 'Sea otters are so cute! What do they do when they sleep?',
      foxKo: '해달은 정말 귀여워! 잘 때 무엇을 할까?',
      hintEn: 'They hold hands in the water.',
      hintKo: '물 위에서 손을 잡고 자.',
    },
    {
      foxEn: 'Why do sea otters hold hands?',
      foxKo: '해달은 왜 손을 잡을까?',
      hintEn: 'They do not want to drift away.',
      hintKo: '멀리 떠내려가고 싶지 않아서야.',
    },
    {
      foxEn: 'That is so smart! Do you want to hold hands like otters?',
      foxKo: '정말 똑똑하네! 해달처럼 손 잡아보고 싶어?',
      hintEn: 'Yes, I like sea otters very much.',
      hintKo: '응, 나는 해달을 아주 좋아해.',
    },
  ],
  '2026-12-23_general_beginner': [
    {
      foxEn: 'You look tired today. How can you boost your mood quickly?',
      foxKo: '오늘 좀 피곤해 보이네요. 기분을 빨리 끌어올릴 방법이 있을까요?',
      hintEn: 'A short walk boosts my mood.',
      hintKo: '짧은 산책이 기분을 좋게 해줘요.',
    },
    {
      foxEn: 'Sounds nice! How long do you usually walk?',
      foxKo: '좋네요! 보통 얼마나 걸으세요?',
      hintEn: 'I walk for ten minutes outside.',
      hintKo: '밖에서 10분 정도 걸어요.',
    },
    {
      foxEn: 'Do you feel better after walking?',
      foxKo: '산책하고 나면 기분이 더 나아지나요?',
      hintEn: 'Yes, I feel fresh and ready to focus.',
      hintKo: '네, 상쾌하고 집중할 준비가 돼요.',
    },
  ],
};

export function getRoleplayTurns(lesson) {
  if (!lesson) return [];
  if (CURATED_ROLEPLAYS[lesson.id]) {
    return CURATED_ROLEPLAYS[lesson.id];
  }

  const s = lesson.speakingSentences || [];
  const p = lesson.passage || [];
  const s0 = s[0] || p[0] || { en: lesson.titleEn, ko: lesson.titleKo };
  const s1 = s[1] || p[1] || s0;
  const s2 = s[2] || p[2] || s1;

  if (lesson.mode === 'kids') {
    return [
      {
        foxEn: `Hi! Today's story is "${lesson.titleEn}". Can you tell me one fact?`,
        foxKo: `안녕! 오늘 이야기는 "${lesson.titleKo}"야. 한 가지만 알려줄래?`,
        hintEn: s0.en,
        hintKo: s0.ko,
      },
      {
        foxEn: 'Cool! Tell me one more thing you learned!',
        foxKo: '우와! 네가 배운 걸 하나만 더 말해줘!',
        hintEn: s1.en,
        hintKo: s1.ko,
      },
      {
        foxEn: 'Amazing! Can you say the last key sentence for me?',
        foxKo: '대단해! 마지막 핵심 문장도 말해줄 수 있어?',
        hintEn: s2.en,
        hintKo: s2.ko,
      },
    ];
  }

  return [
    {
      foxEn: `Let's talk about today's topic: ${lesson.titleEn}. What is the main takeaway?`,
      foxKo: `오늘 주제(${lesson.titleKo})에 대해 얘기해 봐요. 핵심 포인트가 뭔가요?`,
      hintEn: s0.en,
      hintKo: s0.ko,
    },
    {
      foxEn: 'Interesting point. How would you summarize the next idea?',
      foxKo: '흥미롭네요. 다음 내용을 어떻게 요약할 수 있을까요?',
      hintEn: s1.en,
      hintKo: s1.ko,
    },
    {
      foxEn: 'To wrap up, share one final sentence from the lesson.',
      foxKo: '마무리로 오늘 레슨의 마지막 핵심 문장을 말해 보세요.',
      hintEn: s2.en,
      hintKo: s2.ko,
    },
  ];
}
