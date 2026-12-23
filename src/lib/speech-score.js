/**
 * Today English — speech-score.js  (v4)
 * 위치: src/lib/speech-score.js  (루트의 speech-score.js는 실제 앱이 쓰지 않음)
 *
 * 바뀐 점 (v5)
 * - 인식이 글자를 하나도 못 받고 끝나는 일이 2번 연속이면 녹음·재생 모드로 자동 전환
 *   (폰의 구글 음성 서비스가 꺼져 있을 때 "목소리가 작아요"만 반복되던 문제)
 *
 * 바뀐 점 (v4)
 * - 버전 표시용 SPEECH_SCORE_VERSION 추가 (폰이 새 코드를 쓰는지 확인용)
 * - 음성인식 중에는 getUserMedia/MediaRecorder를 절대 같이 열지 않음
 *   (안드로이드는 마이크를 한쪽만 줘서 인식이 멈추는 원인)
 * - 안드로이드 크롬의 "중간 결과 반복" 문제: 마지막 결과 하나만 사용
 * - 1.6초 무음 자동 종료 + 9초 강제 종료 (onstart가 안 와도 동작)
 * - 인식이 막히면(삼성 음성입력 기본값 등) 녹음·재생 모드로 자동 전환
 * - 앱이 넘기는 onLevels(파형), onRecordingReady(내 녹음 URL) 다시 지원
 *   · onLevels는 녹음 모드에서만 호출 (인식 중에는 마이크 충돌 때문에 호출 안 함)
 */

export const SPEECH_SCORE_VERSION = 'speech-v5';

const SILENCE_MS = 1600;
const MAX_MS = 9000;
const LEVEL_BARS = 12;
const EMPTY_LIMIT = 2; // 글자 0개 종료가 이 횟수만큼 연속이면 녹음 모드로

let emptyStreak = 0;

let activeRecognition = null;
let silenceTimer = null;
let maxTimer = null;
let activeRecorder = null;
let activeStream = null;
let activeAudioUrl = null;
let fallbackEl = null;
let levelRaf = null;
let audioCtx = null;

const isAndroid = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent || '');

/* ---------------- 점수 계산 (기존과 동일) ---------------- */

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
  const rawTokens = String(targetText ?? '').trim().split(/\s+/).filter(Boolean);
  const targetNorm = rawTokens.map(t => normalizeWords(t)[0] || '').filter(Boolean);
  const spokenNorm = normalizeWords(spokenText);
  const threshold = getPassThreshold(mode);
  if (targetNorm.length === 0) {
    return { score: 0, passed: false, threshold, matchedCount: 0, totalCount: 0, words: [], transcript: String(spokenText ?? '').trim(), feedbackKo: '비교할 문장이 없어요.' };
  }
  const spokenCounts = new Map();
  for (const w of spokenNorm) spokenCounts.set(w, (spokenCounts.get(w) || 0) + 1);
  const words = [];
  let matchedCount = 0;
  for (const token of rawTokens) {
    const norm = normalizeWords(token)[0] || '';
    if (!norm) continue;
    const avail = spokenCounts.get(norm) || 0;
    const matched = avail > 0;
    if (matched) { spokenCounts.set(norm, avail - 1); matchedCount += 1; }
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
  return { score, passed, threshold, matchedCount, totalCount: words.length, words, transcript: String(spokenText ?? '').trim(), feedbackKo };
}

/* ---------------- 지원 여부 ---------------- */

function hasNativeSpeechRecognition() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

function hasRecorder() {
  if (typeof window === 'undefined') return false;
  return Boolean(navigator?.mediaDevices?.getUserMedia && window.MediaRecorder);
}

export function isSpeechRecognitionSupported() {
  return hasNativeSpeechRecognition() || hasRecorder();
}

/* ---------------- 공통 정리 ---------------- */

function clearTimers() {
  if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = null; }
  if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
}

function stopLevels() {
  if (levelRaf) { cancelAnimationFrame(levelRaf); levelRaf = null; }
  if (audioCtx) { try { audioCtx.close(); } catch {} audioCtx = null; }
}

function cleanupRecorderStream() {
  stopLevels();
  if (activeStream) {
    try { activeStream.getTracks().forEach(t => t.stop()); } catch {}
    activeStream = null;
  }
}

function closeFallbackBar() {
  if (activeRecorder && activeRecorder.state !== 'inactive') {
    try { activeRecorder.stop(); } catch {}
  }
  activeRecorder = null;
  cleanupRecorderStream();
  if (fallbackEl) { fallbackEl.remove(); fallbackEl = null; }
  // activeAudioUrl은 앱(onRecordingReady)이 재생에 쓸 수 있어서 여기서 바로 지우지 않음
}

function safeCall(fn, ...args) {
  if (typeof fn !== 'function') return;
  try { fn(...args); } catch (e) { console.warn('[speech-score] callback error', e); }
}

/* ---------------- 녹음 모드용 파형 ---------------- */

function startLevels(stream, onLevels) {
  if (typeof onLevels !== 'function') return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audioCtx = new Ctx();
    const src = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const step = Math.floor(data.length / LEVEL_BARS) || 1;
    const tick = () => {
      analyser.getByteFrequencyData(data);
      const levels = [];
      for (let i = 0; i < LEVEL_BARS; i += 1) {
        let sum = 0;
        for (let j = 0; j < step; j += 1) sum += data[i * step + j] || 0;
        levels.push(Math.min(1, sum / step / 255));
      }
      safeCall(onLevels, levels); // 0~1 사이 숫자 12개
      levelRaf = requestAnimationFrame(tick);
    };
    tick();
  } catch {}
}

/* ---------------- 녹음·재생 모드 (인식이 막혔을 때) ---------------- */

function ensureFallbackStyles() {
  if (typeof document === 'undefined' || document.getElementById('te-rec-fallback-style')) return;
  const style = document.createElement('style');
  style.id = 'te-rec-fallback-style';
  style.textContent = `
    .te-rec-bar { position: fixed; left: 50%; bottom: 78px; transform: translateX(-50%); width: min(94vw, 440px); background: #132a28; color: #fff; border-radius: 18px; padding: 12px 14px; box-shadow: 0 12px 28px rgba(0,0,0,0.28); z-index: 9999; display: flex; flex-direction: column; gap: 10px; font-family: inherit; }
    .te-rec-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; font-weight: 700; }
    .te-rec-close { background: rgba(255,255,255,0.16); color: #fff; border: none; border-radius: 999px; padding: 4px 10px; font-size: 12px; font-weight: 700; cursor: pointer; }
    .te-rec-actions { display: flex; align-items: center; gap: 8px; }
    .te-rec-btn { flex: 1; border: none; border-radius: 999px; padding: 10px 12px; font-size: 14px; font-weight: 800; cursor: pointer; background: #0d7367; color: #fff; }
    .te-rec-btn.stop { background: #e06d3b; }
    .te-rec-audio { width: 100%; height: 36px; }
    .te-rec-hint { font-size: 11px; opacity: 0.75; line-height: 1.4; }
  `;
  document.head.appendChild(style);
}

function openRecorderFallback({ onError, onEnd, onLevels, onRecordingReady, reason = '' }) {
  if (typeof document === 'undefined' || !hasRecorder()) {
    safeCall(onError, 'unsupported');
    safeCall(onEnd);
    return false;
  }
  closeFallbackBar();
  ensureFallbackStyles();
  const bar = document.createElement('div');
  bar.className = 'te-rec-bar';
  const hint = (reason === 'not-allowed' || reason === 'service-not-allowed')
    ? '<div class="te-rec-hint">점수 채점은 이 폰의 음성 인식 설정 때문에 꺼져 있어요. 녹음해서 원어민 발음과 비교해 보세요.</div>'
    : reason === 'no-transcript'
      ? '<div class="te-rec-hint">이 폰에서 음성 인식이 소리를 받지 못하고 있어요. 녹음해서 원어민 발음과 비교해 보세요. (설정 &gt; 애플리케이션에서 \'Google 음성 인식 및 합성\'이 켜져 있으면 점수 채점도 돼요)</div>'
      : '';
  bar.innerHTML = `
    <div class="te-rec-top">
      <span data-te="status">🎙️ 내 목소리 녹음으로 연습해요</span>
      <button type="button" class="te-rec-close" data-te="close">닫기</button>
    </div>
    ${hint}
    <div class="te-rec-actions">
      <button type="button" class="te-rec-btn" data-te="toggle">● 녹음 시작</button>
    </div>
    <audio class="te-rec-audio" data-te="audio" controls style="display:none;"></audio>
  `;
  document.body.appendChild(bar);
  fallbackEl = bar;
  const statusEl = bar.querySelector('[data-te="status"]');
  const toggleBtn = bar.querySelector('[data-te="toggle"]');
  const closeBtn = bar.querySelector('[data-te="close"]');
  const audioEl = bar.querySelector('[data-te="audio"]');
  closeBtn.onclick = () => closeFallbackBar();

  const startRec = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!fallbackEl) { stream.getTracks().forEach(t => t.stop()); return; }
      activeStream = stream;
      startLevels(stream, onLevels);
      const chunks = [];
      const recorder = new MediaRecorder(stream);
      activeRecorder = recorder;
      recorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = () => {
        cleanupRecorderStream();
        activeRecorder = null;
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (activeAudioUrl) URL.revokeObjectURL(activeAudioUrl);
        activeAudioUrl = URL.createObjectURL(blob);
        safeCall(onRecordingReady, activeAudioUrl);
        if (!fallbackEl) return;
        audioEl.src = activeAudioUrl;
        audioEl.style.display = 'block';
        statusEl.textContent = '✅ 녹음 완료! 재생해서 원어민과 비교해 보세요.';
        toggleBtn.textContent = '● 다시 녹음';
        toggleBtn.className = 'te-rec-btn';
        audioEl.play().catch(() => {});
      };
      recorder.start();
      statusEl.textContent = '🔴 녹음 중… 다 읽으면 정지를 눌러주세요.';
      toggleBtn.textContent = '⏹ 녹음 정지';
      toggleBtn.className = 'te-rec-btn stop';
    } catch (err) {
      cleanupRecorderStream();
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        closeFallbackBar();
        safeCall(onError, 'not-allowed');
      } else if (fallbackEl) {
        statusEl.textContent = '마이크를 열지 못했어요. 다른 앱이 마이크를 쓰고 있는지 확인해 주세요.';
      }
    }
  };
  toggleBtn.onclick = () => {
    if (activeRecorder && activeRecorder.state === 'recording') activeRecorder.stop();
    else startRec();
  };
  // 앱의 "듣고 있어요" 상태는 여기서 끝내고, 녹음은 아래 바에서 진행
  safeCall(onEnd);
  startRec();
  return true;
}

/* ---------------- 음성 인식 ---------------- */

export function stopListening() {
  clearTimers();
  if (activeRecognition) {
    const prev = activeRecognition;
    activeRecognition = null;
    prev.onstart = null;
    prev.onresult = null;
    prev.onerror = null;
    prev.onend = null;
    try { prev.abort(); } catch {}
  }
}

function readTranscript(event) {
  const results = event?.results;
  if (!results || results.length === 0) return { text: '', isFinal: false };
  if (isAndroid) {
    // 안드로이드 크롬은 각 결과에 앞 내용이 반복돼 들어오는 경우가 있어 마지막 것만 사용
    const last = results[results.length - 1];
    return { text: (last?.[0]?.transcript || '').trim(), isFinal: Boolean(last?.isFinal) };
  }
  let text = '';
  let isFinal = true;
  for (let i = 0; i < results.length; i += 1) {
    const piece = (results[i]?.[0]?.transcript || '').trim();
    if (piece) text += (text ? ' ' : '') + piece;
    if (!results[i]?.isFinal) isFinal = false;
  }
  return { text: text.trim(), isFinal };
}

export function listenOnce({ lang = 'en-US', onStart, onResult, onError, onEnd, onLevels, onRecordingReady } = {}) {
  const callbacks = { onError, onEnd, onLevels, onRecordingReady };
  stopListening();
  closeFallbackBar();

  if (!hasNativeSpeechRecognition()) return openRecorderFallback({ ...callbacks, reason: 'unsupported' });

  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec;
  try {
    rec = new Ctor();
  } catch {
    return openRecorderFallback({ ...callbacks, reason: 'unsupported' });
  }

  rec.lang = lang;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  rec.continuous = false;
  activeRecognition = rec;

  let finished = false;
  let latestTranscript = '';

  // 이 세션을 끝내는 유일한 통로. 콜백은 딱 한 번만 부름.
  const finish = (kind, payload) => {
    if (finished) return;
    finished = true;
    clearTimers();
    if (activeRecognition === rec) {
      activeRecognition = null;
      rec.onstart = null; rec.onresult = null; rec.onerror = null; rec.onend = null;
      try { rec.abort(); } catch {}
    }
    if (kind === 'result') safeCall(onResult, payload);
    else if (kind === 'error') safeCall(onError, payload);
    else if (kind === 'fallback') { openRecorderFallback({ ...callbacks, reason: payload }); return; }
    safeCall(onEnd);
  };

  const finishWithBest = () => {
    if (latestTranscript) { emptyStreak = 0; finish('result', latestTranscript); return; }
    emptyStreak += 1;
    if (emptyStreak >= EMPTY_LIMIT) { emptyStreak = 0; finish('fallback', 'no-transcript'); return; }
    finish('error', 'no-speech');
  };

  maxTimer = setTimeout(finishWithBest, MAX_MS);

  rec.onstart = () => { if (!finished) safeCall(onStart); };

  rec.onresult = event => {
    if (finished) return;
    const { text, isFinal } = readTranscript(event);
    if (!text) return;
    latestTranscript = text;
    if (isFinal) { emptyStreak = 0; finish('result', latestTranscript); return; }
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = setTimeout(finishWithBest, SILENCE_MS);
  };

  rec.onerror = event => {
    if (finished) return;
    const code = event?.error || 'error';
    if (code === 'aborted') { finish('end'); return; }
    if (code === 'no-speech') { finishWithBest(); return; }
    if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture' || code === 'network' || code === 'language-not-supported') {
      finish('fallback', code);
      return;
    }
    if (latestTranscript) { emptyStreak = 0; finish('result', latestTranscript); }
    else finish('error', code);
  };

  rec.onend = () => { if (!finished) finishWithBest(); };

  try {
    rec.start();
  } catch {
    finished = true;
    clearTimers();
    activeRecognition = null;
    return openRecorderFallback({ ...callbacks, reason: 'unsupported' });
  }
  return true;
}

// 테스트용: 연속 0글자 횟수 초기화
export function _resetEmptyStreak() { emptyStreak = 0; }
