import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDailyFeed, fetchDailyFeedLessons } from '../src/lib/daily-feed.js';

test('normalizes real RSS feed items into daily lessons for all levels', () => {
  const lessons = normalizeDailyFeed({
    date: '2026-12-24',
    kids: [
      {
        title: 'How do algae communicate?',
        summary: 'Tiny algae send light signals underwater. Scientists study how they talk.',
        sourceUrl: 'https://www.sciencejournalforkids.org/articles/algae/',
      },
    ],
    general: [
      {
        title: 'Final supermoon of 2026 lights up sky',
        summary: 'Observers caught a bright glimpse of the Cold Moon across Scotland.',
        sourceUrl: 'https://www.bbc.co.uk/news/articles/supermoon',
      },
    ],
  });
  assert.equal(lessons.length, 6); // 1 kids * 3 levels + 1 general * 3 levels
  assert.ok(lessons.every(l => l.isDailyNews && l.date === '2026-12-24'));
});

test('blocks unsafe kids items and excludes example.com demo URLs by default', () => {
  const lessons = normalizeDailyFeed({
    date: '2026-12-24',
    kids: [
      {
        title: 'Breaking: Violence and murder suspect arrested downtown',
        summary: 'Police responded to a crime scene.',
        sourceUrl: 'https://www.bbc.co.uk/news/unsafe',
      },
      {
        title: 'Demo frog story',
        summary: 'Tiny frog glows softly.',
        sourceUrl: 'https://example.com/frog',
      },
    ],
    general: [
      {
        title: 'Demo general story',
        summary: 'Solar panels save money.',
        sourceUrl: 'https://example.com/solar',
      },
    ],
  });
  assert.equal(lessons.length, 0);
});

test('falls back cleanly to empty array on missing or broken feed fetch', async () => {
  const res404 = await fetchDailyFeedLessons('./missing.json', {
    fetchFn: async () => ({ ok: false, status: 404 }),
  });
  assert.deepEqual(res404, []);

  const resThrow = await fetchDailyFeedLessons('./broken.json', {
    fetchFn: async () => {
      throw new Error('network down');
    },
  });
  assert.deepEqual(resThrow, []);
});

test('shows per-sentence Korean translations and keeps the hint when one is missing', () => {
  const [lesson] = normalizeDailyFeed({
    date: '2026-12-25',
    kids: [{
      title: 'How do algae communicate?',
      summary: 'Did you know that cells communicate? They really do.',
      sourceUrl: 'https://www.sciencejournalforkids.org/a/',
      ko: { 'How do algae communicate?': '조류는 어떻게 소통할까요?', 'Did you know that cells communicate?': '세포가 소통하는 것을 알고 있었나요?' },
    }],
  });
  assert.deepEqual(lesson.passage.map(p => p.ko), [
    '조류는 어떻게 소통할까요?',
    '세포가 소통하는 것을 알고 있었나요?',
    '원문 본문 문장 · 모르는 단어는 눌러 확인하세요.',
  ]);
});
