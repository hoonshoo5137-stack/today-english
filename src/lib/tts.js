export const MIN_RATE = 0.5;
export const MAX_RATE = 1.5;
export const RATE_STEP = 0.1;
export const RATE_PRESETS = [0.6, 0.8, 1.0, 1.2];

let activeAudio = null;

export function getDefaultRate(mode = 'kids') {
  return mode === 'kids' ? 0.85 : 1.0;
}

export function clampRate(rate, fallback = 1.0) {
  const num = Number(rate);
  if (!Number.isFinite(num)) {
    return Number(Math.min(MAX_RATE, Math.max(MIN_RATE, fallback)).toFixed(2));
  }
  const clamped = Math.min(MAX_RATE, Math.max(MIN_RATE, num));
  return Math.round(clamped * 100) / 100;
}

export function listEnglishVoices() {
  if (typeof window === 'undefined' || !window.speechSynthesis || !window.speechSynthesis.getVoices) {
    return [];
  }
  const voices = window.speechSynthesis.getVoices() || [];
  return voices
    .filter(v => /^en[-_]/i.test(v.lang))
    .sort((a, b) => scoreVoice(b) - scoreVoice(a));
}

function scoreVoice(v) {
  let score = 0;
  const name = (v?.name || '').toLowerCase();
  const lang = (v?.lang || '').toLowerCase();
  if (lang === 'en-us') score += 30;
  else if (lang.startsWith('en-gb') || lang.startsWith('en-au')) score += 20;
  else if (lang.startsWith('en')) score += 10;
  if (/natural|neural|online/.test(name)) score += 50;
  if (/aria|jenny|ana|guy|samantha|ava|allison|google us english/.test(name)) score += 40;
  if (/google/.test(name)) score += 25;
  if (/microsoft.*(desktop|mobile)/.test(name) && !/natural|online/.test(name)) score -= 20;
  if (/korean|heami|sunhi|injoon/.test(name)) score -= 100;
  return score;
}

export function pickBestEnglishVoice(voices, preferredName = '') {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  if (preferredName) {
    const exact = voices.find(v => v.name === preferredName);
    if (exact) return exact;
  }
  const englishOnly = voices.filter(v => /^en[-_]/i.test(v.lang));
  if (englishOnly.length === 0) return null;
  englishOnly.sort((a, b) => scoreVoice(b) - scoreVoice(a));
  return englishOnly[0];
}

export function stopSpeech() {
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.currentTime = 0;
    } catch {
      // ignore
    }
    activeAudio = null;
  }
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
}

function playAudioUrl(url, options = {}) {
  if (!url || typeof Audio === 'undefined') return false;
  try {
    stopSpeech();
    const audio = new Audio(url);
    audio.playbackRate = clampRate(options.rate, 1.0);
    if ('preservesPitch' in audio) audio.preservesPitch = true;
    activeAudio = audio;
    const finish = () => {
      if (activeAudio === audio) activeAudio = null;
      if (typeof options.onEnd === 'function') options.onEnd();
    };
    audio.onended = finish;
    audio.onerror = () => {
      if (activeAudio === audio) activeAudio = null;
      // Seamless fallback to Web Speech API if MP3 fails to load
      speakWithBrowserTTS(options.fallbackText || '', options);
    };
    const p = audio.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        if (activeAudio === audio) activeAudio = null;
        speakWithBrowserTTS(options.fallbackText || '', options);
      });
    }
    return true;
  } catch {
    return false;
  }
}

function speakWithBrowserTTS(text, options = {}) {
  if (!text || typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
    if (typeof options.onEnd === 'function') options.onEnd();
    return false;
  }
  try {
    window.speechSynthesis.cancel();
    const run = () => {
      const utterance = new SpeechSynthesisUtterance(String(text));
      utterance.lang = options.lang || 'en-US';
      utterance.rate = clampRate(options.rate, 1.0);
      utterance.pitch = options.pitch ?? 1.0;
      const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
      const voice = pickBestEnglishVoice(voices, options.voiceName || '');
      if (voice) utterance.voice = voice;
      if (typeof options.onEnd === 'function') {
        utterance.onend = options.onEnd;
        utterance.onerror = options.onEnd;
      }
      window.speechSynthesis.speak(utterance);
    };

    const existing = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
    if (existing.length === 0 && 'onvoiceschanged' in window.speechSynthesis) {
      let called = false;
      const handler = () => {
        if (called) return;
        called = true;
        window.speechSynthesis.removeEventListener?.('voiceschanged', handler);
        run();
      };
      window.speechSynthesis.addEventListener?.('voiceschanged', handler);
      setTimeout(handler, 250);
    } else {
      run();
    }
    return true;
  } catch {
    if (typeof options.onEnd === 'function') options.onEnd();
    return false;
  }
}

export function speakText(text, options = {}) {
  if (options.audioUrl) {
    const started = playAudioUrl(options.audioUrl, { ...options, fallbackText: text });
    if (started) return true;
  }
  return speakWithBrowserTTS(text, options);
}
