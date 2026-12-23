const STAGE_DAYS = [1, 3, 7];

function addDays(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function upsertReviewItem(queue, item, todayStr) {
  const list = Array.isArray(queue) ? queue.map(x => ({ ...x })) : [];
  const idx = list.findIndex(x => x.itemId === item.itemId);
  if (idx >= 0) {
    const existing = list[idx];
    list[idx] = {
      ...existing,
      en: item.en ?? existing.en,
      ko: item.ko ?? existing.ko,
      kind: item.kind ?? existing.kind,
      stage: 1,
      dueDate: addDays(todayStr, 1),
      wrongCount: (existing.wrongCount || 0) + 1,
      mastered: false,
      updatedAt: todayStr,
    };
    return list;
  }
  list.push({
    itemId: item.itemId,
    lessonId: item.lessonId || '',
    mode: item.mode || 'kids',
    level: item.level || 'beginner',
    kind: item.kind || 'sentence',
    en: item.en || '',
    ko: item.ko || '',
    stage: 1,
    dueDate: addDays(todayStr, 1),
    wrongCount: 1,
    mastered: false,
    updatedAt: todayStr,
  });
  return list;
}

export function markReviewAnswer(queue, itemId, correct, todayStr) {
  const list = Array.isArray(queue) ? queue.map(x => ({ ...x })) : [];
  const idx = list.findIndex(x => x.itemId === itemId);
  if (idx < 0) return list;
  const item = list[idx];
  if (!correct) {
    list[idx] = {
      ...item,
      stage: 1,
      dueDate: addDays(todayStr, 1),
      wrongCount: (item.wrongCount || 0) + 1,
      mastered: false,
      updatedAt: todayStr,
    };
    return list;
  }
  const currentStageIdx = STAGE_DAYS.indexOf(item.stage);
  if (currentStageIdx === -1 || currentStageIdx === STAGE_DAYS.length - 1) {
    list[idx] = {
      ...item,
      stage: 7,
      mastered: true,
      dueDate: null,
      updatedAt: todayStr,
    };
  } else {
    const nextStage = STAGE_DAYS[currentStageIdx + 1];
    list[idx] = {
      ...item,
      stage: nextStage,
      dueDate: addDays(todayStr, nextStage),
      mastered: false,
      updatedAt: todayStr,
    };
  }
  return list;
}

export function getDueReviews(queue, todayStr) {
  if (!Array.isArray(queue)) return [];
  return queue.filter(item => !item.mastered && item.dueDate && item.dueDate <= todayStr);
}
