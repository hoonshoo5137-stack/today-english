import test from 'node:test';
import assert from 'node:assert/strict';
import { SEED_LESSONS } from '../src/data/seed-lessons.js';
import { isSafeForKids } from '../src/lib/safety.js';

const MODES = ['kids', 'general'];
const LEVELS = ['beginner', 'intermediate', 'advanced'];

test('seed lessons cover all 6 tracks with 3 lessons each', () => {
  assert.equal(SEED_LESSONS.length, 18);
  for (const mode of MODES) {
    for (const level of LEVELS) {
      const matched = SEED_LESSONS.filter(l => l.mode === mode && l.level === level);
      assert.equal(matched.length, 3, `Expected 3 lessons for ${mode}/${level}`);
    }
  }
});

test('every lesson has required structure and kids lessons pass safety filter', () => {
  for (const lesson of SEED_LESSONS) {
    assert.ok(lesson.id && lesson.titleEn && lesson.titleKo);
    assert.equal(lesson.speakingSentences.length, 3);
    assert.ok(lesson.grammar.pattern && lesson.grammar.explainKo);
    assert.ok(lesson.quiz.fillBlank && lesson.quiz.wordOrder && lesson.quiz.dialogue);
    if (lesson.mode === 'kids') {
      const combined = [
        lesson.titleEn,
        lesson.titleKo,
        ...lesson.passage.map(p => `${p.en} ${p.ko}`),
      ].join(' ');
      assert.equal(isSafeForKids(combined), true, `Unsafe kids lesson: ${lesson.id}`);
    }
  }
});
