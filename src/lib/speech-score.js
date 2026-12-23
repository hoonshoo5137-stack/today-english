/**
 * Zero-cost browser speech recognition & hybrid word-match scoring.
 *
 * - kids mode:    pass threshold 60% (gentle feedback, orange for missed words)
 * - general mode: pass threshold 80% (stricter score + recognized transcript comparison)
 */

let activeRecognition = null;
let micPermissionGranted = false;
let listenSessionId = 0;

export function getPassThreshold(mode = 'kids') {
  return mode === 'kids' ? 60 : 80;
}

export function normalizeWords(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^a-z0-9'\s]/g, ' ')
    .split(/\s+/)
    .map(w => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean);
}

export function scoreSpeech(targetText, spokenText, mode = 'kids') {
  const rawTokens = String(targetText ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const targetNorm = rawTokens.map(t => normalizeWords(t)[0] || '').filter(Boolean);
  const spokenNorm = normalizeWords(spokenText);
  const threshold = getPassThreshold(mode);

  if (targetNorm.length === 0) {
    return {
      score: 0,
      passed: false,
      threshold,
      matchedCount: 0,
      totalCount: 0,
      words: [],
      transcript: String(spokenText ?? '').trim(),
      feedbackKo: '비교할 문장이 없어요.',
    };
  }

  // Build frequency map of spoken words so minor extra words or small order slips
  // don't unfairly zero out the score for kids or casual reading practice.
  const spokenCounts = new Map();
  for (const w of spokenNorm) {
    spokenCounts.set(w, (spokenCounts.get(w) || 0) + 1);
  }

  const words = [];
  let matchedCount = 0;
  for (const token of rawTokens) {
    const norm = normalizeWords(token)[0] || '';
    if (!norm) continue;
    const avail = spokenCounts.get(norm) || 0;
    const matched = avail > 0;
    if (matched) {
      spokenCounts.set(norm, avail - 1);
      matchedCount += 1;
    }
    words.push({ word: token, matched });
  }

  const score = Math.round((matchedCount / words.length) * 100);
  const passed = score >= threshold;

  let feedbackKo = '';
  if (mode === 'kids') {
    if (score >= 90) feedbackKo = '와, 원어민처럼 정말 또박또박 읽었어요! ⭐';
    else if (passed) feedbackKo = '잘했어요! 통과! 주황색 단어만 한 번 더 봐볼까요?';
    else feedbackKo = '좋아요! 천천히 한 번 더 따라 읽어볼까요?';
  } else {
    if (score >= 95) feedbackKo = '훌륭해요! 거의 모든 단어가 정확히 인식됐어요.';
    else if (passed) feedbackKo = '통과! 표시된 단어만 다시 또박또박 읽어보세요.';
    else feedbackKo = '아쉬워요. 듣기 버튼으로 다시 듣고 한 번 더 도전해 보세요.';
  }

  return {
    score,
    passed,
    threshold,
    matchedCount,
    totalCount: words.length,
    words,
    transcript: String(spokenText ?? '').trim(),
    feedbackKo,
  };
}

export function isSpeechRecognitionSupported() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function stopListening() {
  listenSessionId += 1;
  if (activeRecognition) {
    try {
      activeRecognition.abort();
    } catch {
      // ignore
    }
    activeRecognition = null;
  }
}

function startRecognition({ lang, onStart, onResult, onError, onEnd, sessionId }) {
  if (sessionId !== listenSessionId) return false;
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  try {
    const rec = new Ctor();
    rec.lang = lang;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.continuous = false;
    activeRecognition = rec;

    rec.onstart = () => {
      if (typeof onStart === 'function') onStart();
    };
    rec.onresult = event => {
      const transcript = event?.results?.[0]?.[0]?.transcript || '';
      if (typeof onResult === 'function') onResult(transcript);
    };
    rec.onerror = event => {
      if (typeof onError === 'function') onError(event?.error || 'error');
    };
    rec.onend = () => {
      if (activeRecognition === rec) activeRecognition = null;
      if (typeof onEnd === 'function') onEnd();
    };
    rec.start();
    return true;
  } catch {
    activeRecognition = null;
    if (typeof onError === 'function') onError('start-failed');
    return false;
  }
}

export function listenOnce({ lang = 'en-US', onStart, onResult, onError, onEnd } = {}) {
  if (!isSpeechRecognitionSupported()) {
    if (typeof onError === 'function') onError('unsupported');
    return false;
  }

  stopListening();
  const sessionId = listenSessionId;

  // Already granted in this session or no mediaDevices API -> start synchronously
  if (micPermissionGranted || !navigator?.mediaDevices?.getUserMedia) {
    return startRecognition({ lang, onStart, onResult, onError, onEnd, sessionId });
  }

  // Trigger standard browser microphone permission prompt first,
  // then immediately release the stream so SpeechRecognition can use the mic cleanly.
  navigator.mediaDevices
    .getUserMedia({ audio: true })
    .then(stream => {
      stream.getTracks().forEach(t => t.stop());
      micPermissionGranted = true;
      if (sessionId !== listenSessionId) return;
      startRecognition({ lang, onStart, onResult, onError, onEnd, sessionId });
    })
    .catch(err => {
      if (sessionId !== listenSessionId) return;
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        if (typeof onError === 'function') onError('not-allowed');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        if (typeof onError === 'function') onError('audio-capture');
      } else {
        if (typeof onError === 'function') onError(name || 'mic-error');
      }
    });

  return true;
}
