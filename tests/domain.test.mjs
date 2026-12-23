import test from 'node:test';
import assert from 'node:assert/strict';
import { clampRate, getDefaultRate, pickBestEnglishVoice } from '../src/lib/tts.js';
import { upsertReviewItem, markReviewAnswer, getDueReviews } from '../src/lib/srs.js';
import { isSafeForKids } from '../src/lib/safety.js';

test('tts clampRate enforces 0.5 to 1.5 bounds and handles NaN', () => {
  assert.equal(clampRate(0.2), 0.5);
  assert.equal(clampRate(2.0), 1.5);
  assert.equal(clampRate(0.85), 0.85);
  assert.equal(clampRate('not-a-number', 0.85), 0.85);
  assert.equal(getDefaultRate('kids'), 0.85);
  assert.equal(getDefaultRate('general'), 1.0);
});

test('tts pickBestEnglishVoice skips Korean robotic voices and prefers Natural English', () => {
  const voices = [
    { name: 'Microsoft Heami - Korean (Korea)', lang: 'ko-KR' },
    { name: 'Microsoft David Desktop - English (United States)', lang: 'en-US' },
    { name: 'Microsoft Aria Online (Natural) - English (United States)', lang: 'en-US' },
  ];
  const best = pickBestEnglishVoice(voices);
  assert.equal(best.name, 'Microsoft Aria Online (Natural) - English (United States)');
  const chosen = pickBestEnglishVoice(voices, 'Microsoft David Desktop - English (United States)');
  assert.equal(chosen.name, 'Microsoft David Desktop - English (United States)');
  assert.equal(pickBestEnglishVoice([{ name: 'Korean Only', lang: 'ko-KR' }]), null);
});

test('srs upsertReviewItem deduplicates by itemId and sets stage 1', () => {
  let queue = [];
  queue = upsertReviewItem(queue, { itemId: 's1', en: 'Stars twinkle.', ko: '별이 반짝여요.' }, '2026-12-23');
  queue = upsertReviewItem(queue, { itemId: 's1', en: 'Stars twinkle.', ko: '별이 반짝여요.' }, '2026-12-23');
  assert.equal(queue.length, 1);
  assert.equal(queue[0].stage, 1);
  assert.equal(queue[0].dueDate, '2026-12-24');
  assert.equal(queue[0].wrongCount, 2);
});

test('srs markReviewAnswer advances 1 -> 3 -> 7 -> mastered and resets on wrong', () => {
  let queue = upsertReviewItem([], { itemId: 's2', en: 'Honey never spoils.', ko: '꿀은 상하지 않아요.' }, '2026-12-23');
  queue = markReviewAnswer(queue, 's2', true, '2026-12-24');
  assert.equal(queue[0].stage, 3);
  assert.equal(queue[0].dueDate, '2026-12-27');

  queue = markReviewAnswer(queue, 's2', false, '2026-12-27');
  assert.equal(queue[0].stage, 1);
  assert.equal(queue[0].dueDate, '2026-12-28');

  queue = markReviewAnswer(queue, 's2', true, '2026-12-28');
  assert.equal(queue[0].stage, 3);
  queue = markReviewAnswer(queue, 's2', true, '2026-12-31');
  assert.equal(queue[0].stage, 7);
  queue = markReviewAnswer(queue, 's2', true, '2027-01-07');
  assert.equal(queue[0].mastered, true);
  assert.equal(getDueReviews(queue, '2027-01-08').length, 0);
});

test('isSafeForKids blocks unsafe mixed-case topics and allows science/animals', () => {
  assert.equal(isSafeForKids('Why do stars twinkle in the night sky?'), true);
  assert.equal(isSafeForKids('귀여운 해달이 손잡고 자는 이유'), true);
  assert.equal(isSafeForKids('Breaking: VIOLENCE and Murder suspect arrested'), false);
  assert.equal(isSafeForKids('도박 사이트 단속 뉴스'), false);
  assert.equal(isSafeForKids(''), false);
});
