/**
 * Zero-cost browser speech recognition, live mic waveform analyzer,
 * local-only voice playback recording, and hybrid word-match scoring.
 */

let activeRecognition = null;
let activeStream = null;
let activeAudioCtx = null;
let activeRaf = null;
let activeRecorder = null;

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
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

function stopAudioPipeline() {
  if (activeRaf) {
    cancelAnimationFrame(activeRaf);
    activeRaf = null;
  }
  if (activeRecorder) {
    try {
      if (activeRecorder.state !== 'inactive') activeRecorder.stop();
    } catch {
      // ignore
    }
    activeRecorder = null;
  }
  if (activeStream) {
    try {
      activeStream.getTracks().forEach(t => t.stop());
    } catch {
      // ignore
    }
    activeStream = null;
  }
  if (activeAudioCtx) {
    try {
      activeAudioCtx.close();
    } catch {
      // ignore
    }
    activeAudioCtx = null;
  }
}

export function stopListening() {
  if (activeRecognition) {
    try {
      activeRecognition.abort();
    } catch {
      // ignore
    }
    activeRecognition = null;
  }
  stopAudioPipeline();
}

/**
 * Start speech recognition + live Web Audio waveform levels + optional local-only
 * voice recording playback (kept purely in browser memory, never uploaded).
 */
export function listenOnce({
  lang = 'en-US',
  onStart,
  onResult,
  onError,
  onEnd,
  onLevels,
  onRecordingReady,
} = {}) {
  if (!isSpeechRecognitionSupported()) {
    if (typeof onError === 'function') onError('unsupported');
    return false;
  }
  stopListening();
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;

  // Start optional real mic waveform + local-only voice clip recording
  if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then(stream => {
        if (!activeRecognition) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        activeStream = stream;

        // Live waveform levels via Web Audio AnalyserNode
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx && typeof onLevels === 'function') {
          const ctx = new AudioCtx();
          activeAudioCtx = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          const bins = new Uint8Array(analyser.frequencyBinCount);
          const tick = () => {
            if (!activeAudioCtx) return;
            analyser.getByteFrequencyData(bins);
            const bars = [];
            const barCount = 18;
            for (let i = 0; i < barCount; i++) {
              const raw = bins[Math.min(bins.length - 1, i)] || 0;
              bars.push(Math.max(0.14, Math.min(1, raw / 190)));
            }
            onLevels(bars);
            activeRaf = requestAnimationFrame(tick);
          };
          tick();
        }

        // Local-only MediaRecorder for "내 목소리 듣기" comparison
        if (typeof MediaRecorder !== 'undefined' && typeof onRecordingReady === 'function') {
          try {
            const chunks = [];
            const recorder = new MediaRecorder(stream);
            activeRecorder = recorder;
            recorder.ondataavailable = e => {
              if (e.data && e.data.size > 0) chunks.push(e.data);
            };
            recorder.onstop = () => {
              if (chunks.length > 0) {
                const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
                const url = URL.createObjectURL(blob);
                onRecordingReady(url);
              }
            };
            recorder.start();
          } catch {
            // graceful fallback if MediaRecorder unsupported
          }
        }
      })
      .catch(() => {
        // Fallback: CSS animated waveform still works even without getUserMedia stream
      });
  }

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
      stopAudioPipeline();
      if (activeRecognition === rec) activeRecognition = null;
      if (typeof onEnd === 'function') onEnd();
    };
    rec.start();
    return true;
  } catch {
    stopAudioPipeline();
    activeRecognition = null;
    if (typeof onError === 'function') onError('start-failed');
    return false;
  }
}
