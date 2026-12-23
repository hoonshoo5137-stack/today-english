/**
 * Zero-cost browser speech recognition & hybrid word-match scoring,
 * with an automatic MediaRecorder fallback bar for mobile browsers where
 * SpeechRecognition is blocked (e.g., Samsung voice input default, iOS quirks).
 *
 * - kids mode:    pass threshold 60% (gentle feedback, orange for missed words)
 * - general mode: pass threshold 80% (stricter score + recognized transcript comparison)
 */

let activeRecognition = null;
let activeRecorder = null;
let activeStream = null;
let activeAudioUrl = null;
let fallbackEl = null;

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
  return Boolean(
    window.SpeechRecognition ||
    window.webkitSpeechRecognition ||
    (navigator?.mediaDevices?.getUserMedia && window.MediaRecorder)
  );
}

function hasNativeSpeechRecognition() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

function cleanupRecorderStream() {
  if (activeStream) {
    try {
      activeStream.getTracks().forEach(t => t.stop());
    } catch {
      // ignore
    }
    activeStream = null;
  }
}

function closeFallbackBar() {
  if (activeRecorder && activeRecorder.state !== 'inactive') {
    try {
      activeRecorder.stop();
    } catch {
      // ignore
    }
  }
  activeRecorder = null;
  cleanupRecorderStream();
  if (activeAudioUrl) {
    URL.revokeObjectURL(activeAudioUrl);
    activeAudioUrl = null;
  }
  if (fallbackEl) {
    fallbackEl.remove();
    fallbackEl = null;
  }
}

function ensureFallbackStyles() {
  if (typeof document === 'undefined' || document.getElementById('te-rec-fallback-style')) return;
  const style = document.createElement('style');
  style.id = 'te-rec-fallback-style';
  style.textContent = `
    .te-rec-bar {
      position: fixed;
      left: 50%;
      bottom: 78px;
      transform: translateX(-50%);
      width: min(94vw, 440px);
      background: #132a28;
      color: #ffffff;
      border-radius: 18px;
      padding: 12px 14px;
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.28);
      z-index: 9999;
      display: flex;
      flex-direction: column;
      gap: 10px;
      font-family: inherit;
    }
    .te-rec-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 13px;
      font-weight: 700;
    }
    .te-rec-close {
      background: rgba(255, 255, 255, 0.16);
      color: #fff;
      border: none;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }
    .te-rec-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .te-rec-btn {
      flex: 1;
      border: none;
      border-radius: 999px;
      padding: 10px 12px;
      font-size: 14px;
      font-weight: 800;
      cursor: pointer;
      background: #0d7367;
      color: #fff;
    }
    .te-rec-btn.stop {
      background: #e06d3b;
    }
    .te-rec-btn.play {
      background: #ffffff;
      color: #132a28;
    }
    .te-rec-audio {
      width: 100%;
      height: 36px;
    }
  `;
  document.head.appendChild(style);
}

function openRecorderFallback({ onError, onEnd }) {
  if (typeof document === 'undefined' || !navigator?.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    if (typeof onError === 'function') onError('unsupported');
    return false;
  }

  closeFallbackBar();
  ensureFallbackStyles();

  const bar = document.createElement('div');
  bar.className = 'te-rec-bar';
  bar.innerHTML = `
    <div class="te-rec-top">
      <span id="teRecStatus">🎙️ 내 목소리 녹음으로 연습해요 (이 기기 자동채점 제한)</span>
      <button type="button" class="te-rec-close" id="teRecClose">닫기</button>
    </div>
    <div class="te-rec-actions">
      <button type="button" class="te-rec-btn" id="teRecToggle">● 녹음 시작</button>
    </div>
    <audio class="te-rec-audio" id="teRecAudio" controls style="display:none;"></audio>
  `;
  document.body.appendChild(bar);
  fallbackEl = bar;

  const statusEl = bar.querySelector('#teRecStatus');
  const toggleBtn = bar.querySelector('#teRecToggle');
  const closeBtn = bar.querySelector('#teRecClose');
  const audioEl = bar.querySelector('#teRecAudio');

  closeBtn.onclick = () => closeFallbackBar();

  const startRec = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      activeStream = stream;
      const chunks = [];
      const recorder = new MediaRecorder(stream);
      activeRecorder = recorder;

      recorder.ondataavailable = e => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => {
        cleanupRecorderStream();
        activeRecorder = null;
        if (!fallbackEl) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (activeAudioUrl) URL.revokeObjectURL(activeAudioUrl);
        activeAudioUrl = URL.createObjectURL(blob);
        audioEl.src = activeAudioUrl;
        audioEl.style.display = 'block';
        statusEl.textContent = '✅ 녹음 완료! 재생해서 원어민과 비교해 보세요.';
        toggleBtn.textContent = '● 다시 녹음';
        toggleBtn.className = 'te-rec-btn';
        audioEl.play().catch(() => {});
      };

      recorder.start();
      statusEl.textContent = '🔴 녹음 중… 문장을 다 읽으면 정지를 눌러주세요.';
      toggleBtn.textContent = '⏹ 녹음 정지';
      toggleBtn.className = 'te-rec-btn stop';
    } catch (err) {
      cleanupRecorderStream();
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        closeFallbackBar();
        if (typeof onError === 'function') onError('not-allowed');
      } else {
        statusEl.textContent = '마이크를 열지 못했어요. 브라우저 마이크 설정을 확인해 주세요.';
      }
    }
  };

  toggleBtn.onclick = () => {
    if (activeRecorder && activeRecorder.state === 'recording') {
      activeRecorder.stop();
    } else {
      startRec();
    }
  };

  if (typeof onEnd === 'function') onEnd();
  startRec();
  return true;
}

export function stopListening() {
  if (activeRecognition) {
    const prev = activeRecognition;
    activeRecognition = null;
    prev.onstart = null;
    prev.onresult = null;
    prev.onerror = null;
    prev.onend = null;
    try {
      prev.abort();
    } catch {
      // ignore
    }
  }
}

export function listenOnce({ lang = 'en-US', onStart, onResult, onError, onEnd } = {}) {
  if (!hasNativeSpeechRecognition()) {
    return openRecorderFallback({ onError, onEnd });
  }
  stopListening();
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  try {
    const rec = new Ctor();
    rec.lang = lang;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.continuous = false;
    activeRecognition = rec;

    rec.onstart = () => {
      if (activeRecognition === rec && typeof onStart === 'function') onStart();
    };
    rec.onresult = event => {
      if (activeRecognition !== rec) return;
      const transcript = event?.results?.[0]?.[0]?.transcript || '';
      if (typeof onResult === 'function') onResult(transcript);
    };
    rec.onerror = event => {
      if (activeRecognition !== rec) return;
      const code = event?.error || 'error';
      if (code === 'aborted') {
        activeRecognition = null;
        if (typeof onEnd === 'function') onEnd();
        return;
      }
      if (
        code === 'not-allowed' ||
        code === 'service-not-allowed' ||
        code === 'audio-capture' ||
        code === 'network'
      ) {
        activeRecognition = null;
        openRecorderFallback({ onError, onEnd });
        return;
      }
      if (typeof onError === 'function') onError(code);
    };
    rec.onend = () => {
      if (activeRecognition === rec) {
        activeRecognition = null;
        if (typeof onEnd === 'function') onEnd();
      }
    };
    rec.start();
    return true;
  } catch {
    activeRecognition = null;
    return openRecorderFallback({ onError, onEnd });
  }
}
