import { createStore, getTodayStr } from './lib/store.js';
import {
  MIN_RATE,
  MAX_RATE,
  RATE_STEP,
  RATE_PRESETS,
  clampRate,
  getDefaultRate,
  speakText,
  stopSpeech,
  listEnglishVoices,
} from './lib/tts.js';
import { getDueReviews } from './lib/srs.js';
import {
  scoreSpeech,
  isSpeechRecognitionSupported,
  listenOnce,
  stopListening,
  getPassThreshold,
} from './lib/speech-score.js';
import { getRoleplayTurns } from './data/roleplay-data.js';
import { lookupWord, cleanWord } from './data/mini-dict.js';

const APP_VERSION = 'v3.2';

const TABS = [
  { id: 'today', icon: '📖', label: '오늘의 학습' },
  { id: 'roleplay', icon: '🎭', label: '역할극 회화' },
  { id: 'review', icon: '🔁', label: '복습함' },
  { id: 'record', icon: '🏆', label: '내 기록' },
  { id: 'settings', icon: '⚙️', label: '모드/급수' },
];

const LEVEL_LABELS = {
  beginner: '초급',
  intermediate: '중급',
  advanced: '상급',
};

const MODE_LABELS = {
  kids: '키즈',
  general: '일반',
};

let firebaseConfig = null;
try {
  const mod = await import('./lib/firebase-config.js');
  firebaseConfig = mod.FIREBASE_CONFIG;
} catch {
  firebaseConfig = null;
}

const store = createStore(firebaseConfig);
const ui = {
  tab: 'today',
  step: 0, // 0: 듣기, 1: 따라말하기, 2: 문법, 3: 퀴즈, 4: 완료/복습
  selectedLessonId: null,
  showKo: false,
  checkedSpeaking: {},
  speakingResults: {},
  speakingAttempts: {},
  speakingAudioUrls: {},
  listeningIdx: null,
  fillChoice: null,
  dialogueChoice: null,
  pickedWordIndices: [],
  quizSubmitted: false,
  playing: false,
  // Roleplay state
  rpTurn: 0,
  rpReplies: {}, // turnIdx -> { result, audioUrl, transcript }
  rpListening: false,
  rpShowHint: true,
  // Word tap mini dictionary popover
  wordPopup: null, // { word, ko, hasMeaning }
};

let toastTimer = null;
let myAudioPlayer = null;

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

function playMyVoice(url) {
  if (!url) return;
  stopSpeech();
  if (myAudioPlayer) {
    try {
      myAudioPlayer.pause();
      myAudioPlayer.currentTime = 0;
    } catch {
      // ignore
    }
  }
  myAudioPlayer = new Audio(url);
  myAudioPlayer.play().catch(() => showToast('녹음된 음성을 재생할 수 없어요.'));
}

function getActiveLesson(state) {
  const list = store.getLessonsForTrack(state.profile.trackMode, state.profile.level);
  if (list.length === 0) return null;
  const found = list.find(l => l.id === ui.selectedLessonId);
  return found || list[0];
}

function resetLessonProgress() {
  ui.step = 0;
  ui.showKo = false;
  ui.checkedSpeaking = {};
  ui.speakingResults = {};
  ui.speakingAttempts = {};
  ui.speakingAudioUrls = {};
  ui.listeningIdx = null;
  ui.fillChoice = null;
  ui.dialogueChoice = null;
  ui.pickedWordIndices = [];
  ui.quizSubmitted = false;
  ui.rpTurn = 0;
  ui.rpReplies = {};
  ui.rpListening = false;
  ui.wordPopup = null;
  stopSpeech();
  stopListening();
  ui.playing = false;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderTappableSentence(sentence) {
  const parts = String(sentence ?? '').split(/(\s+)/);
  return parts
    .map(part => {
      if (/^\s+$/.test(part)) return part;
      const cleaned = cleanWord(part);
      if (!cleaned || cleaned.length < 2) return escapeHtml(part);
      return `<span class="word-tap" data-word-tap="${escapeHtml(cleaned)}" role="button" tabindex="0">${escapeHtml(part)}</span>`;
    })
    .join('');
}

function renderWaveBars(idPrefix) {
  const colors = ['#ff7b5c', '#ff9452', '#ffb84d', '#ffd166', '#4aa8e8', '#38b989'];
  let html = `<div class="wave-bars" id="${idPrefix}">`;
  for (let i = 0; i < 18; i++) {
    const c = colors[Math.floor((i / 18) * colors.length)];
    html += `<span class="wave-bar" style="background:${c};height:22%;animation-delay:${(i * 0.06).toFixed(2)}s;"></span>`;
  }
  html += `</div>`;
  return html;
}

function updateLiveWave(containerId, levels) {
  const el = document.getElementById(containerId);
  if (!el || !Array.isArray(levels)) return;
  el.classList.add('live');
  const bars = el.querySelectorAll('.wave-bar');
  levels.forEach((lvl, i) => {
    if (bars[i]) {
      bars[i].style.height = `${Math.round(Math.max(16, Math.min(100, lvl * 100)))}%`;
    }
  });
}

function renderWordPopover() {
  if (!ui.wordPopup) return '';
  return `
    <div class="word-popover" id="wordPopover" role="dialog" aria-label="단어 뜻">
      <div>
        <div class="word-pop-title">${escapeHtml(ui.wordPopup.word)}</div>
        <div class="word-pop-ko">${escapeHtml(ui.wordPopup.ko)}</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <button type="button" class="chip-btn active" id="wordPopSpeakBtn">🔊 발음</button>
        <button type="button" class="chip-btn" id="wordPopCloseBtn" aria-label="닫기">✕</button>
      </div>
    </div>
  `;
}

function wireWordTap(state) {
  document.querySelectorAll('[data-word-tap]').forEach(el => {
    el.onclick = e => {
      e.stopPropagation();
      const raw = el.dataset.wordTap;
      const info = lookupWord(raw);
      ui.wordPopup = info;
      speakText(info.word, { rate: clampRate(state.profile.ttsRate, 0.9), voiceName: state.profile.voiceName || '' });
      render();
    };
  });
  const popSpeak = document.getElementById('wordPopSpeakBtn');
  if (popSpeak && ui.wordPopup) {
    popSpeak.onclick = () => speakText(ui.wordPopup.word, { rate: clampRate(state.profile.ttsRate, 0.9), voiceName: state.profile.voiceName || '' });
  }
  const popClose = document.getElementById('wordPopCloseBtn');
  if (popClose) {
    popClose.onclick = () => {
      ui.wordPopup = null;
      render();
    };
  }
}

function renderChrome(state) {
  const isKids = state.profile.trackMode === 'kids';
  document.body.dataset.mode = isKids ? 'kids' : 'general';
  const badgeIcon = isKids ? '🦊' : '📘';
  document.getElementById('brandBadge').textContent = badgeIcon;
  document.getElementById('mobileBadge').textContent = badgeIcon;
  document.getElementById('brandSub').textContent = `${MODE_LABELS[state.profile.trackMode]} · ${LEVEL_LABELS[state.profile.level]} 매일 뉴스 · ${APP_VERSION}`;
  document.getElementById('sideStreak').textContent = `🔥 ${state.profile.streak}일 연속`;
  document.getElementById('mobileStreak').textContent = `🔥 ${state.profile.streak}일 · ${APP_VERSION}`;

  const dueCount = getDueReviews(state.reviewQueue, getTodayStr()).length;
  const navHtml = TABS.map(t => `
    <button type="button" class="nav-btn ${ui.tab === t.id ? 'active' : ''}" data-tab="${t.id}">
      <span>${t.icon}</span>
      <span>${t.label}</span>
      ${t.id === 'review' && dueCount > 0 ? `<span class="nav-badge">${dueCount}</span>` : ''}
    </button>
  `).join('');
  document.getElementById('sideNav').innerHTML = navHtml;
  document.getElementById('bottomNav').innerHTML = navHtml;

  const authBox = document.getElementById('authBox');
  const mobileAuthBtn = document.getElementById('mobileAuthBtn');
  if (state.user) {
    authBox.innerHTML = `
      <div class="auth-name">${escapeHtml(state.user.displayName)}</div>
      <div class="auth-status">Google 동기화 켜짐 · ${APP_VERSION}</div>
      <button type="button" class="chip-btn" id="signOutBtn" style="width:100%;">로그아웃</button>
    `;
    mobileAuthBtn.textContent = '로그아웃';
  } else {
    const statusText = state.mode === 'firebase' ? `로그인하면 휴대폰·PC 기록이 이어집니다. (${APP_VERSION})` : `체험 모드 (이 기기에 자동 저장 중 · ${APP_VERSION})`;
    authBox.innerHTML = `
      <div class="auth-name">계정 연결</div>
      <div class="auth-status">${statusText}</div>
      <button type="button" class="chip-btn active" id="signInBtn" style="width:100%;">Google 로그인</button>
    `;
    mobileAuthBtn.textContent = '로그인';
  }

  document.querySelectorAll('[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      ui.tab = btn.dataset.tab;
      stopSpeech();
      stopListening();
      ui.listeningIdx = null;
      ui.rpListening = false;
      ui.playing = false;
      render();
    });
  });

  const signInBtn = document.getElementById('signInBtn');
  const signOutBtn = document.getElementById('signOutBtn');
  const handleAuthClick = async () => {
    if (state.user) {
      await store.signOut();
      showToast('로그아웃되었습니다.');
    } else {
      const res = await store.signInWithGoogle();
      if (res.ok) {
        showToast('Google 로그인 완료! 기록이 동기화됩니다.');
      } else {
        showToast('현재는 체험 모드입니다. Firebase 설정 후 로그인할 수 있어요.');
      }
    }
  };
  if (signInBtn) signInBtn.addEventListener('click', handleAuthClick);
  if (signOutBtn) signOutBtn.addEventListener('click', handleAuthClick);
  mobileAuthBtn.onclick = handleAuthClick;
}

function renderSpeedPanel(rate) {
  const safeRate = clampRate(rate, 0.85);
  return `
    <div class="speed-panel">
      <button type="button" class="play-circle" id="playMainBtn" aria-label="전체 듣기">${ui.playing ? '⏸' : '▶'}</button>
      <div class="speed-controls">
        <div class="speed-top">
          <span>재생 속도 (0.5x ~ 1.5x)</span>
          <span class="rate-readout" id="rateReadout">${safeRate.toFixed(1)}x</span>
        </div>
        <div class="slider-row">
          <button type="button" class="step-btn" id="rateMinusBtn" aria-label="느리게">−</button>
          <input type="range" id="rateSlider" min="${MIN_RATE}" max="${MAX_RATE}" step="${RATE_STEP}" value="${safeRate}" />
          <button type="button" class="step-btn" id="ratePlusBtn" aria-label="빠르게">+</button>
        </div>
        <div class="preset-row">
          ${RATE_PRESETS.map(p => `
            <button type="button" class="preset-chip ${Math.abs(safeRate - p) < 0.05 ? 'active' : ''}" data-preset="${p}">${p.toFixed(1)}x</button>
          `).join('')}
        </div>
      </div>
    </div>
  `;
}

function wireSpeedPanel(fullText, currentRate) {
  const playBtn = document.getElementById('playMainBtn');
  if (playBtn) {
    playBtn.onclick = () => {
      if (ui.playing) {
        stopSpeech();
        ui.playing = false;
        render();
        return;
      }
      ui.playing = true;
      const st = store.getState();
      const ok = speakText(fullText, {
        rate: currentRate,
        voiceName: st.profile.voiceName || '',
        audioUrl: getActiveLesson(st)?.audioUrl || `./audio/${getActiveLesson(st)?.id || ''}.mp3`,
        onEnd: () => {
          ui.playing = false;
          render();
        },
      });
      if (!ok) {
        ui.playing = false;
        showToast('이 브라우저에서는 음성 읽기를 지원하지 않아요.');
      }
      render();
    };
  }
  const setRate = next => {
    const val = clampRate(next, currentRate);
    store.updateProfile({ ttsRate: val });
  };
  const slider = document.getElementById('rateSlider');
  if (slider) slider.onchange = e => setRate(parseFloat(e.target.value));
  const minus = document.getElementById('rateMinusBtn');
  if (minus) minus.onclick = () => setRate(currentRate - RATE_STEP);
  const plus = document.getElementById('ratePlusBtn');
  if (plus) plus.onclick = () => setRate(currentRate + RATE_STEP);
  document.querySelectorAll('[data-preset]').forEach(btn => {
    btn.onclick = () => setRate(parseFloat(btn.dataset.preset));
  });
}

function renderStickerBoard(stickers) {
  const days = ['월', '화', '수', '목', '금', '토', '일'];
  const earned = stickers.slice(-7);
  return `
    <div class="sticker-board">
      <h3>이번 주 스티커 판</h3>
      <div class="sticker-grid">
        ${days.map((d, idx) => {
          const st = earned[idx];
          return `
            <div class="sticker-cell ${st ? 'earned' : ''}">
              <span class="sticker-day">${d}</span>
              <span class="sticker-icon">${st ? st.icon : '·'}</span>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function renderTodayView(state, root) {
  const lesson = getActiveLesson(state);
  if (!lesson) {
    root.innerHTML = `<div class="empty-state">표시할 레슨이 없습니다.</div>`;
    return;
  }
  const trackLessons = store.getLessonsForTrack(state.profile.trackMode, state.profile.level);
  const stepNames = ['① 먼저 듣기', '② 따라 말하기', '③ 오늘의 문법 1개', '④ 미니 회화·퀴즈', '⑤ 완료 & 복습'];
  const fullText = lesson.passage.map(p => p.en).join(' ');

  let bodyHtml = '';
  if (ui.step === 0) {
    bodyHtml = `
      <div class="step-label">${stepNames[0]} · 2분 · 단어를 톡 눌러 뜻을 볼 수 있어요</div>
      <div class="passage-list">
        ${lesson.passage.map(p => `
          <div class="sentence-row">
            <div>
              <div class="sentence-en">${renderTappableSentence(p.en)}</div>
              ${ui.showKo ? `<div class="sentence-ko">${escapeHtml(p.ko)}</div>` : ''}
            </div>
            <button type="button" class="chip-btn small" data-speak="${escapeHtml(p.en)}">🔊</button>
          </div>
        `).join('')}
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        <button type="button" class="btn-secondary" id="toggleKoBtn">${ui.showKo ? '🙈 한글 번역 가리기' : '👀 한글 번역 보기'}</button>
      </div>
      ${renderSpeedPanel(state.profile.ttsRate)}
    `;
  } else if (ui.step === 1) {
    const recSupported = isSpeechRecognitionSupported();
    const threshold = getPassThreshold(state.profile.trackMode);
    const doneCount = lesson.speakingSentences.filter((_, idx) => ui.checkedSpeaking[idx]).length;
    bodyHtml = `
      <div class="step-label">${stepNames[1]} · 핵심 3문장 · 통과 기준 ${threshold}점 · ${doneCount}/3 완료</div>
      ${lesson.speakingSentences.map((s, idx) => {
        const checked = Boolean(ui.checkedSpeaking[idx]);
        const result = ui.speakingResults[idx];
        const attempts = ui.speakingAttempts[idx] || 0;
        const myUrl = ui.speakingAudioUrls[idx];
        const isListening = ui.listeningIdx === idx;
        return `
          <div class="speaking-card ${checked ? 'checked' : ''} ${isListening ? 'recording' : ''}">
            <div class="speaking-head">
              <span class="mini-idx">0${idx + 1} · 문장</span>
              ${result ? `<span class="score-badge ${result.passed ? 'pass' : 'retry'}">${result.passed ? '⭐ 통과' : '💪 다시 도전'} · ${result.score}점</span>` : ''}
            </div>
            <div class="sentence-en">${renderTappableSentence(s.en)}</div>
            <div class="sentence-ko">${escapeHtml(s.ko)}</div>

            ${isListening ? `
              <div class="mic-wave-box">
                <button type="button" class="mic-circle-btn listening" data-rec-speak="${idx}" aria-label="녹음 중지">⏹</button>
                ${renderWaveBars(`wave-speak-${idx}`)}
                <span class="wave-status">듣고 있어요… 천천히 읽어보세요!</span>
              </div>
            ` : `
              <div class="speaking-actions">
                ${recSupported
                  ? `<button type="button" class="mic-circle-btn" data-rec-speak="${idx}" aria-label="따라 읽고 채점">🎤</button>`
                  : ''}
                <button type="button" class="chip-btn" data-speak="${escapeHtml(s.en)}">🔊 원어민 (${state.profile.ttsRate.toFixed(1)}x)</button>
                ${myUrl ? `<button type="button" class="chip-btn" data-play-my="${idx}">🎧 내 목소리</button>` : ''}
                <button type="button" class="chip-btn ${checked ? 'active' : ''}" data-check-speak="${idx}">${checked ? '✅ 완료' : '✓ 체크'}</button>
                <button type="button" class="chip-btn" data-save-review="${idx}">복습 추가</button>
              </div>
            `}

            ${result && !isListening ? `
              <div class="speech-result ${result.passed ? 'pass' : ''}">
                <div class="word-eval-row">
                  ${result.words.map(w => `<span class="eval-word ${w.matched ? 'ok' : 'miss'}">${escapeHtml(w.word)}${w.matched ? ' ✓' : ''}</span>`).join('')}
                </div>
                <div class="speech-transcript">인식된 문장: ${escapeHtml(result.transcript || '(들리지 않았어요)')} · ${escapeHtml(result.feedbackKo)}${attempts >= 2 && !result.passed ? ' (2번 연습 완료!)' : ''}</div>
              </div>
            ` : ''}
          </div>
        `;
      }).join('')}
      ${!recSupported
        ? `<div class="speech-hint">※ 마이크 자동 채점·파형은 PC·갤럭시 크롬(Chrome)에서 가장 잘 작동해요. 지금 브라우저에서도 <b>✓ 체크</b> 버튼으로 학습할 수 있어요.</div>`
        : `<div class="speech-hint">※ 주황색 마이크 버튼을 누르고 읽어보세요! 단어를 톡 누르면 뜻·발음이 나와요.</div>`}
    `;
  } else if (ui.step === 2) {
    bodyHtml = `
      <div class="step-label">${stepNames[2]} · 2분</div>
      <div class="grammar-box">
        <p class="grammar-pattern">${escapeHtml(lesson.grammar.pattern)}</p>
        <p class="grammar-explain">${escapeHtml(lesson.grammar.explainKo)}</p>
      </div>
      <div class="passage-list">
        ${lesson.grammar.examples.map(ex => `
          <div class="sentence-row">
            <div>
              <div class="sentence-en">${renderTappableSentence(ex.en)}</div>
              <div class="sentence-ko">${escapeHtml(ex.ko)}</div>
            </div>
            <button type="button" class="chip-btn small" data-speak="${escapeHtml(ex.en)}">🔊</button>
          </div>
        `).join('')}
      </div>
      <button type="button" class="btn-secondary" id="addGrammarReviewBtn">🔁 이 문법 내일 복습에 넣기</button>
    `;
  } else if (ui.step === 3) {
    const q = lesson.quiz;
    const pickedSentence = ui.pickedWordIndices.map(i => q.wordOrder.words[i]).join(' ');
    const fillOk = ui.quizSubmitted && ui.fillChoice === q.fillBlank.answer;
    const wordOk = ui.quizSubmitted && pickedSentence === q.wordOrder.answer;
    const dlgOk = ui.quizSubmitted && ui.dialogueChoice === q.dialogue.answer;

    bodyHtml = `
      <div class="step-label">${stepNames[3]} · 3문제 · 3분</div>

      <div class="quiz-block">
        <h3>1. 빈칸 채우기</h3>
        <p class="quiz-prompt">${escapeHtml(q.fillBlank.promptEn)}<br/><span class="sentence-ko">${escapeHtml(q.fillBlank.promptKo)}</span></p>
        <div class="options-grid">
          ${q.fillBlank.options.map(opt => {
            let cls = 'opt-btn';
            if (ui.quizSubmitted) {
              if (opt === q.fillBlank.answer) cls += ' correct';
              else if (opt === ui.fillChoice) cls += ' wrong';
            } else if (opt === ui.fillChoice) cls += ' picked';
            return `<button type="button" class="${cls}" data-fill="${escapeHtml(opt)}">${escapeHtml(opt)}</button>`;
          }).join('')}
        </div>
        ${ui.quizSubmitted ? `<div class="feedback-line ${fillOk ? 'ok' : 'no'}">${fillOk ? '정답! ' : `아쉬워요 (정답: ${escapeHtml(q.fillBlank.answer)}) · `}${escapeHtml(q.fillBlank.explainKo)}</div>` : ''}
      </div>

      <div class="quiz-block">
        <h3>2. 단어 순서 맞추기 (톡톡 눌러서 배열)</h3>
        <p class="quiz-prompt">${escapeHtml(q.wordOrder.promptKo)}</p>
        <div class="word-slot-area" id="wordSlotArea">
          ${ui.pickedWordIndices.length === 0
            ? `<span style="color:var(--muted);font-size:14px;align-self:center;">아래 단어를 순서대로 눌러 주세요</span>`
            : ui.pickedWordIndices.map(i => `<button type="button" class="word-chip picked" data-unpick-word="${i}">${escapeHtml(q.wordOrder.words[i])}</button>`).join('')}
        </div>
        <div class="word-bank">
          ${q.wordOrder.words.map((w, i) => ui.pickedWordIndices.includes(i)
            ? ''
            : `<button type="button" class="word-chip" data-pick-word="${i}">${escapeHtml(w)}</button>`).join('')}
        </div>
        ${ui.quizSubmitted ? `<div class="feedback-line ${wordOk ? 'ok' : 'no'}">${wordOk ? '정답! ' : `아쉬워요 (정답: ${escapeHtml(q.wordOrder.answer)}) · `}${escapeHtml(q.wordOrder.explainKo)}</div>` : ''}
      </div>

      <div class="quiz-block">
        <h3>3. 상황별 회화 고르기</h3>
        <p class="quiz-prompt">${escapeHtml(q.dialogue.promptEn)}<br/><span class="sentence-ko">${escapeHtml(q.dialogue.promptKo)}</span></p>
        <div class="options-grid">
          ${q.dialogue.options.map(opt => {
            let cls = 'opt-btn';
            if (ui.quizSubmitted) {
              if (opt === q.dialogue.answer) cls += ' correct';
              else if (opt === ui.dialogueChoice) cls += ' wrong';
            } else if (opt === ui.dialogueChoice) cls += ' picked';
            return `<button type="button" class="${cls}" data-dlg="${escapeHtml(opt)}">${escapeHtml(opt)}</button>`;
          }).join('')}
        </div>
        ${ui.quizSubmitted ? `<div class="feedback-line ${dlgOk ? 'ok' : 'no'}">${dlgOk ? '정답! ' : `아쉬워요 (정답: ${escapeHtml(q.dialogue.answer)}) · `}${escapeHtml(q.dialogue.explainKo)}</div>` : ''}
      </div>

      ${!ui.quizSubmitted ? `<button type="button" class="btn-primary coral" id="gradeQuizBtn">채점하고 완료하기</button>` : ''}
    `;
  } else {
    const done = state.completedLessons[lesson.id];
    const score = done?.score ?? 0;
    bodyHtml = `
      <div class="empty-state" style="border-style:solid;border-color:var(--mint);background:var(--mint-soft);">
        <div style="font-size:48px;margin-bottom:8px;">🎉</div>
        <h2 style="margin:0 0 8px;">오늘의 10분 학습 완료!</h2>
        <p style="margin:0 0 16px;font-weight:700;color:var(--muted);">
          퀴즈 점수: <strong>${score} / 3</strong> · 연속 학습: <strong>${state.profile.streak}일</strong>
        </p>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
          <button type="button" class="btn-primary coral" id="goRoleplayBtn">🎭 역할극 회화 해보기 →</button>
          <button type="button" class="btn-secondary" id="replayLessonBtn">처음부터 다시 보기</button>
        </div>
      </div>
    `;
  }

  root.innerHTML = `
    <div class="top-bar">
      <div class="track-pill">${state.profile.trackMode === 'kids' ? '🦊' : '📘'} ${MODE_LABELS[state.profile.trackMode]} ${LEVEL_LABELS[state.profile.level]} · ${lesson.date} · ${APP_VERSION}</div>
      <div class="step-dots" aria-label="학습 단계">
        ${stepNames.map((n, i) => `
          <button type="button" class="step-dot ${i < ui.step ? 'done' : ''} ${i === ui.step ? 'active' : ''}" data-step="${i}" title="${n}"></button>
        `).join('')}
      </div>
    </div>

    <section class="lesson-card">
      <div class="lesson-head">
        <div>
          <span class="category-chip">${escapeHtml(lesson.category)}</span>
          <h1 class="lesson-title-en">${escapeHtml(lesson.titleEn)}</h1>
          <p class="lesson-title-ko">${escapeHtml(lesson.titleKo)}</p>
        </div>
        <div class="lesson-emoji">${lesson.emoji || '📰'}</div>
      </div>

      ${bodyHtml}

      <div class="step-footer">
        <button type="button" class="btn-secondary" id="prevStepBtn" ${ui.step === 0 ? 'disabled style="opacity:0.45;"' : ''}>← 이전</button>
        ${ui.step < 4
          ? `<button type="button" class="btn-primary" id="nextStepBtn">${ui.step === 3 && !ui.quizSubmitted ? '건너뛰고 완료' : '다음 단계 →'}</button>`
          : `<button type="button" class="btn-primary" id="goReviewBtn">복습함 보기 →</button>`}
      </div>
    </section>

    ${renderWordPopover()}
    ${state.profile.trackMode === 'kids' ? renderStickerBoard(state.profile.stickers) : ''}

    <div class="lesson-list">
      <div style="font-size:14px;font-weight:800;color:var(--muted);">이 급수의 다른 날짜 레슨</div>
      ${trackLessons.map(l => `
        <button type="button" class="lesson-mini ${l.id === lesson.id ? 'selected' : ''}" data-lesson="${l.id}">
          <div>
            <strong>${l.emoji || '📰'} ${escapeHtml(l.titleEn)}</strong>
            <div class="sentence-ko">${escapeHtml(l.date)} · ${escapeHtml(l.titleKo)}</div>
          </div>
          <span>${state.completedLessons[l.id] ? '✅' : '→'}</span>
        </button>
      `).join('')}
    </div>
  `;

  if (ui.step === 0) {
    wireSpeedPanel(fullText, state.profile.ttsRate);
    const tBtn = document.getElementById('toggleKoBtn');
    if (tBtn) tBtn.onclick = () => { ui.showKo = !ui.showKo; render(); };
  }

  wireWordTap(state);

  document.querySelectorAll('[data-speak]').forEach(btn => {
    btn.onclick = () => speakText(btn.dataset.speak, { rate: state.profile.ttsRate, voiceName: state.profile.voiceName || '' });
  });

  document.querySelectorAll('[data-play-my]').forEach(btn => {
    btn.onclick = () => playMyVoice(ui.speakingAudioUrls[Number(btn.dataset.playMy)]);
  });

  document.querySelectorAll('[data-rec-speak]').forEach(btn => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.recSpeak);
      if (ui.listeningIdx === idx) {
        stopListening();
        ui.listeningIdx = null;
        render();
        return;
      }
      stopSpeech();
      ui.playing = false;
      const target = lesson.speakingSentences[idx]?.en || '';
      const mode = state.profile.trackMode;
      ui.listeningIdx = idx;
      render();
      listenOnce({
        lang: 'en-US',
        onLevels: bars => updateLiveWave(`wave-speak-${idx}`, bars),
        onRecordingReady: url => {
          ui.speakingAudioUrls[idx] = url;
          render();
        },
        onResult: transcript => {
          const attempts = (ui.speakingAttempts[idx] || 0) + 1;
          ui.speakingAttempts[idx] = attempts;
          const res = scoreSpeech(target, transcript, mode);
          ui.speakingResults[idx] = res;
          if (res.passed || attempts >= 2) {
            ui.checkedSpeaking[idx] = true;
          }
          ui.listeningIdx = null;
          showToast(res.passed ? `통과! ${res.score}점` : `${res.score}점 · 한 번 더 읽어볼까요?`);
          render();
        },
        onError: err => {
          ui.listeningIdx = null;
          if (err === 'not-allowed' || err === 'service-not-allowed') {
            showToast('브라우저 마이크 권한을 허용해 주세요.');
          } else if (err === 'no-speech') {
            showToast('목소리가 잘 들리지 않았어요. 조금 더 크게 읽어주세요.');
          } else if (err === 'unsupported') {
            showToast('크롬 브라우저에서 음성 인식을 사용할 수 있어요.');
          } else {
            showToast('음성 인식을 다시 시도해 주세요.');
          }
          render();
        },
        onEnd: () => {
          if (ui.listeningIdx === idx) {
            ui.listeningIdx = null;
            render();
          }
        },
      });
    };
  });

  document.querySelectorAll('[data-check-speak]').forEach(btn => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.checkSpeak);
      ui.checkedSpeaking[idx] = !ui.checkedSpeaking[idx];
      render();
    };
  });

  document.querySelectorAll('[data-save-review]').forEach(btn => {
    btn.onclick = () => {
      const s = lesson.speakingSentences[Number(btn.dataset.saveReview)];
      store.addReviewItem({
        itemId: `${lesson.id}_s_${btn.dataset.saveReview}`,
        lessonId: lesson.id,
        mode: lesson.mode,
        level: lesson.level,
        kind: 'sentence',
        en: s.en,
        ko: s.ko,
      });
      showToast('내일 복습함에 추가했어요!');
    };
  });

  const gramRevBtn = document.getElementById('addGrammarReviewBtn');
  if (gramRevBtn) {
    gramRevBtn.onclick = () => {
      store.addReviewItem({
        itemId: `${lesson.id}_grammar`,
        lessonId: lesson.id,
        mode: lesson.mode,
        level: lesson.level,
        kind: 'grammar',
        en: lesson.grammar.pattern,
        ko: lesson.grammar.explainKo,
      });
      showToast('오늘의 문법을 복습함에 넣었어요!');
    };
  }

  document.querySelectorAll('[data-fill]').forEach(btn => {
    btn.onclick = () => { if (!ui.quizSubmitted) { ui.fillChoice = btn.dataset.fill; render(); } };
  });
  document.querySelectorAll('[data-dlg]').forEach(btn => {
    btn.onclick = () => { if (!ui.quizSubmitted) { ui.dialogueChoice = btn.dataset.dlg; render(); } };
  });
  document.querySelectorAll('[data-pick-word]').forEach(btn => {
    btn.onclick = () => {
      if (ui.quizSubmitted) return;
      ui.pickedWordIndices.push(Number(btn.dataset.pickWord));
      render();
    };
  });
  document.querySelectorAll('[data-unpick-word]').forEach(btn => {
    btn.onclick = () => {
      if (ui.quizSubmitted) return;
      const target = Number(btn.dataset.unpickWord);
      ui.pickedWordIndices = ui.pickedWordIndices.filter(i => i !== target);
      render();
    };
  });

  const gradeBtn = document.getElementById('gradeQuizBtn');
  if (gradeBtn) {
    gradeBtn.onclick = () => {
      const q = lesson.quiz;
      const pickedSentence = ui.pickedWordIndices.map(i => q.wordOrder.words[i]).join(' ');
      let score = 0;
      if (ui.fillChoice === q.fillBlank.answer) score += 1;
      else store.addReviewItem({ itemId: `${lesson.id}_fill`, lessonId: lesson.id, kind: 'quiz', en: q.fillBlank.promptEn.replace('______', q.fillBlank.answer), ko: q.fillBlank.promptKo });
      if (pickedSentence === q.wordOrder.answer) score += 1;
      else store.addReviewItem({ itemId: `${lesson.id}_word`, lessonId: lesson.id, kind: 'sentence', en: q.wordOrder.answer, ko: q.wordOrder.promptKo });
      if (ui.dialogueChoice === q.dialogue.answer) score += 1;
      else store.addReviewItem({ itemId: `${lesson.id}_dlg`, lessonId: lesson.id, kind: 'dialogue', en: q.dialogue.answer, ko: q.dialogue.promptKo });

      ui.quizSubmitted = true;
      store.completeLesson(lesson.id, score);
      showToast(`채점 완료! ${score}/3점 · 스티커/기록 저장됨`);
      render();
    };
  }

  document.querySelectorAll('[data-step]').forEach(btn => {
    btn.onclick = () => { ui.step = Number(btn.dataset.step); render(); };
  });
  const prevBtn = document.getElementById('prevStepBtn');
  if (prevBtn) prevBtn.onclick = () => { if (ui.step > 0) { ui.step -= 1; render(); } };
  const nextBtn = document.getElementById('nextStepBtn');
  if (nextBtn) nextBtn.onclick = () => {
    if (ui.step === 3 && !state.completedLessons[lesson.id]) {
      store.completeLesson(lesson.id, ui.quizSubmitted ? 3 : 0);
    }
    ui.step = Math.min(4, ui.step + 1);
    render();
  };
  const replayBtn = document.getElementById('replayLessonBtn');
  if (replayBtn) replayBtn.onclick = () => { resetLessonProgress(); render(); };
  const goReviewBtn = document.getElementById('goReviewBtn');
  if (goReviewBtn) goReviewBtn.onclick = () => { ui.tab = 'review'; render(); };
  const goRoleplayBtn = document.getElementById('goRoleplayBtn');
  if (goRoleplayBtn) goRoleplayBtn.onclick = () => { ui.tab = 'roleplay'; render(); };

  document.querySelectorAll('[data-lesson]').forEach(btn => {
    btn.onclick = () => {
      ui.selectedLessonId = btn.dataset.lesson;
      resetLessonProgress();
      render();
    };
  });
}

function renderRoleplayView(state, root) {
  const lesson = getActiveLesson(state);
  const turns = getRoleplayTurns(lesson);
  const recSupported = isSpeechRecognitionSupported();
  const visibleTurns = turns.slice(0, Math.min(turns.length, ui.rpTurn + 1));
  const currentTurn = turns[Math.min(turns.length - 1, ui.rpTurn)];
  const currentDone = Boolean(ui.rpReplies[ui.rpTurn]);
  const allDone = Object.keys(ui.rpReplies).length >= turns.length;

  root.innerHTML = `
    <div class="top-bar">
      <div class="track-pill">🎭 오늘의 역할극 회화 · ${Math.min(ui.rpTurn + 1, turns.length)} / ${turns.length}턴</div>
      <button type="button" class="chip-btn" id="rpResetBtn">↻ 처음부터</button>
    </div>

    <section class="lesson-card roleplay-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        <div>
          <span class="category-chip">${escapeHtml(lesson?.category || '회화')} · ${escapeHtml(lesson?.titleEn || '')}</span>
          <div class="sentence-ko" style="margin-top:4px;">여우 친구의 질문을 듣고, 힌트를 참고해 영어로 답해 보세요!</div>
        </div>
        <button type="button" class="chip-btn" id="rpToggleHintBtn">${ui.rpShowHint ? '🙈 힌트 숨기기' : '💡 힌트 보기'}</button>
      </div>

      <div class="chat-stream">
        ${visibleTurns.map((t, idx) => {
          const reply = ui.rpReplies[idx];
          return `
            <div class="chat-row fox">
              <div class="chat-avatar">🦊</div>
              <div class="chat-bubble fox">
                <div class="sentence-en" style="font-size:16px;">${renderTappableSentence(t.foxEn)}</div>
                <div class="sentence-ko">${escapeHtml(t.foxKo)}</div>
                <button type="button" class="chip-btn small" style="margin-top:6px;" data-speak="${escapeHtml(t.foxEn)}">🔊 듣기</button>
              </div>
            </div>
            ${reply ? `
              <div class="chat-row user">
                <div class="chat-bubble user">
                  <div class="sentence-en" style="font-size:16px;">${escapeHtml(reply.transcript || t.hintEn)}</div>
                  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px;">
                    <span class="score-badge ${reply.result.passed ? 'pass' : 'retry'}">${reply.result.passed ? '⭐ 통과' : '💪 연습'} · ${reply.result.score}점</span>
                    ${reply.audioUrl ? `<button type="button" class="chip-btn small" data-rp-play="${idx}">🎧 내 목소리</button>` : ''}
                  </div>
                </div>
                <div class="chat-avatar user">${state.profile.trackMode === 'kids' ? '🧒' : '🙋'}</div>
              </div>
            ` : ''}
          `;
        }).join('')}
      </div>

      ${allDone ? `
        <div class="empty-state" style="border-style:solid;border-color:var(--mint);background:var(--mint-soft);margin-top:16px;">
          <div style="font-size:38px;margin-bottom:6px;">🎉</div>
          <h3 style="margin:0 0 6px;">3턴 역할극 회화 완주!</h3>
          <p style="margin:0 0 12px;font-size:14px;color:var(--muted);">오늘의 핵심 문장을 실제 대화로 멋지게 말했어요.</p>
          <button type="button" class="btn-primary" id="rpAgainBtn">다시 대화하기</button>
        </div>
      ` : `
        <div class="reply-dock">
          ${ui.rpShowHint && currentTurn ? `
            <div class="hint-pill">
              💡 힌트: <strong>${escapeHtml(currentTurn.hintEn)}</strong>
              <span style="color:var(--muted);font-weight:600;">(${escapeHtml(currentTurn.hintKo)})</span>
              <button type="button" class="chip-btn small" style="margin-left:6px;" data-speak="${escapeHtml(currentTurn.hintEn)}">🔊</button>
            </div>
          ` : ''}
          <div class="mic-wave-box" style="margin-top:0;">
            ${recSupported
              ? `<button type="button" class="mic-circle-btn ${ui.rpListening ? 'listening' : ''}" id="rpMicBtn" aria-label="영어로 대답하기">${ui.rpListening ? '⏹' : '🎤'}</button>`
              : ''}
            ${ui.rpListening
              ? `${renderWaveBars('wave-roleplay')}<span class="wave-status">말씀해 보세요… (Speak now!)</span>`
              : `<span class="wave-status" style="color:var(--muted);">${recSupported ? '마이크를 누르고 영어로 대답해 보세요!' : '크롬에서 마이크 대화가 작동해요. 아래 버튼으로 연습할 수 있어요.'}</span>`}
            ${currentDone && ui.rpTurn < turns.length - 1
              ? `<button type="button" class="btn-primary" id="rpNextBtn">다음 대화 →</button>`
              : `<button type="button" class="chip-btn" id="rpSkipBtn">${ui.rpTurn < turns.length - 1 ? '힌트로 넘어가기 →' : '완주 표시'}</button>`}
          </div>
        </div>
      `}
    </section>

    ${renderWordPopover()}
  `;

  wireWordTap(state);

  document.querySelectorAll('[data-speak]').forEach(btn => {
    btn.onclick = () => speakText(btn.dataset.speak, { rate: state.profile.ttsRate, voiceName: state.profile.voiceName || '' });
  });
  document.querySelectorAll('[data-rp-play]').forEach(btn => {
    btn.onclick = () => playMyVoice(ui.rpReplies[Number(btn.dataset.rpPlay)]?.audioUrl);
  });

  const resetRp = () => {
    stopListening();
    ui.rpTurn = 0;
    ui.rpReplies = {};
    ui.rpListening = false;
    render();
  };
  const resetBtn = document.getElementById('rpResetBtn');
  if (resetBtn) resetBtn.onclick = resetRp;
  const againBtn = document.getElementById('rpAgainBtn');
  if (againBtn) againBtn.onclick = resetRp;

  const hintBtn = document.getElementById('rpToggleHintBtn');
  if (hintBtn) hintBtn.onclick = () => { ui.rpShowHint = !ui.rpShowHint; render(); };

  const nextBtn = document.getElementById('rpNextBtn');
  if (nextBtn) nextBtn.onclick = () => {
    ui.rpTurn = Math.min(turns.length - 1, ui.rpTurn + 1);
    render();
    speakText(turns[ui.rpTurn].foxEn, { rate: state.profile.ttsRate, voiceName: state.profile.voiceName || '' });
  };

  const skipBtn = document.getElementById('rpSkipBtn');
  if (skipBtn) skipBtn.onclick = () => {
    ui.rpReplies[ui.rpTurn] = {
      transcript: currentTurn.hintEn,
      result: scoreSpeech(currentTurn.hintEn, currentTurn.hintEn, state.profile.trackMode),
      audioUrl: null,
    };
    if (ui.rpTurn < turns.length - 1) ui.rpTurn += 1;
    render();
  };

  const micBtn = document.getElementById('rpMicBtn');
  if (micBtn) {
    micBtn.onclick = () => {
      if (ui.rpListening) {
        stopListening();
        ui.rpListening = false;
        render();
        return;
      }
      stopSpeech();
      ui.rpListening = true;
      const targetIdx = ui.rpTurn;
      const targetHint = currentTurn?.hintEn || '';
      render();
      listenOnce({
        lang: 'en-US',
        onLevels: bars => updateLiveWave('wave-roleplay', bars),
        onRecordingReady: url => {
          if (ui.rpReplies[targetIdx]) {
            ui.rpReplies[targetIdx].audioUrl = url;
            render();
          } else {
            ui.rpReplies[targetIdx] = { transcript: '', result: scoreSpeech(targetHint, '', state.profile.trackMode), audioUrl: url };
          }
        },
        onResult: transcript => {
          const res = scoreSpeech(targetHint, transcript, state.profile.trackMode);
          const prevAudio = ui.rpReplies[targetIdx]?.audioUrl || null;
          ui.rpReplies[targetIdx] = { transcript, result: res, audioUrl: prevAudio };
          ui.rpListening = false;
          showToast(res.passed ? `좋아요! ${res.score}점` : `${res.score}점 · 한 번 더 말해볼까요?`);
          render();
        },
        onError: err => {
          ui.rpListening = false;
          showToast(err === 'not-allowed' ? '마이크 권한을 허용해 주세요.' : '다시 한 번 말씀해 주세요.');
          render();
        },
        onEnd: () => {
          if (ui.rpListening) {
            ui.rpListening = false;
            render();
          }
        },
      });
    };
  }
}

function renderReviewView(state, root) {
  const today = getTodayStr();
  const due = getDueReviews(state.reviewQueue, today);
  const upcoming = state.reviewQueue.filter(x => !x.mastered && x.dueDate > today);

  root.innerHTML = `
    <div class="top-bar">
      <h1 style="margin:0;font-size:24px;">🔁 자동 복습함 (1·3·7일 주기)</h1>
      <span class="track-pill">오늘 복습 ${due.length}개</span>
    </div>

    ${due.length === 0
      ? `<div class="empty-state">
          <div style="font-size:40px;margin-bottom:8px;">✨</div>
          <h3 style="margin:0 0 6px;">오늘 복습할 항목이 없어요!</h3>
          <p style="margin:0;color:var(--muted);font-size:14px;">퀴즈에서 틀리거나 "복습 추가"를 누르면 1일·3일·7일 뒤에 자동으로 여기 올라옵니다.</p>
        </div>`
      : due.map(item => `
        <div class="lesson-card" style="padding:20px;">
          <span class="category-chip">${item.stage}일차 복습 · ${escapeHtml(item.kind)}</span>
          <div class="sentence-en" style="margin-bottom:6px;">${renderTappableSentence(item.en)}</div>
          <div class="sentence-ko" style="margin-bottom:14px;">${escapeHtml(item.ko)}</div>
          <div class="speaking-actions">
            <button type="button" class="chip-btn" data-speak="${escapeHtml(item.en)}">🔊 듣기</button>
            <button type="button" class="btn-primary" data-rev-ok="${item.itemId}">기억나요 ✅</button>
            <button type="button" class="btn-secondary" data-rev-no="${item.itemId}">다시 볼래요</button>
          </div>
        </div>
      `).join('')}

    ${upcoming.length > 0 ? `
      <div class="lesson-list">
        <div style="font-size:14px;font-weight:800;color:var(--muted);">복습 대기 중 (${upcoming.length}개)</div>
        ${upcoming.map(item => `
          <div class="lesson-mini" style="cursor:default;">
            <div>
              <strong>${escapeHtml(item.en)}</strong>
              <div class="sentence-ko">${escapeHtml(item.ko)}</div>
            </div>
            <span class="category-chip">${item.dueDate}</span>
          </div>
        `).join('')}
      </div>
    ` : ''}

    ${renderWordPopover()}
  `;

  wireWordTap(state);
  document.querySelectorAll('[data-speak]').forEach(btn => {
    btn.onclick = () => speakText(btn.dataset.speak, { rate: state.profile.ttsRate, voiceName: state.profile.voiceName || '' });
  });
  document.querySelectorAll('[data-rev-ok]').forEach(btn => {
    btn.onclick = () => {
      store.answerReview(btn.dataset.revOk, true);
      showToast('다음 복습 단계로 넘겼어요!');
    };
  });
  document.querySelectorAll('[data-rev-no]').forEach(btn => {
    btn.onclick = () => {
      store.answerReview(btn.dataset.revNo, false);
      showToast('내일 다시 꺼내 드릴게요.');
    };
  });
}

function renderRecordView(state, root) {
  const mastered = state.reviewQueue.filter(x => x.mastered).length;
  const totalSeed = state.lessons.length;
  const doneCount = Object.keys(state.completedLessons).length;
  root.innerHTML = `
    <div class="top-bar">
      <h1 style="margin:0;font-size:24px;">🏆 내 학습 기록</h1>
      <span class="track-pill">${APP_VERSION}</span>
    </div>

    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-num">${state.profile.streak}일</div>
        <div class="stat-label">연속 학습일</div>
      </div>
      <div class="stat-card">
        <div class="stat-num">${doneCount} / ${totalSeed}</div>
        <div class="stat-label">완료한 레슨</div>
      </div>
      <div class="stat-card">
        <div class="stat-num">${mastered}개</div>
        <div class="stat-label">완벽 복습 완료</div>
      </div>
    </div>

    ${renderStickerBoard(state.profile.stickers)}
  `;
}

function renderSettingsView(state, root) {
  root.innerHTML = `
    <div class="top-bar">
      <h1 style="margin:0;font-size:24px;">⚙️ 모드 · 급수 · 배속 설정</h1>
      <span class="track-pill">버전 ${APP_VERSION}</span>
    </div>

    <div class="lesson-card">
      <h3 style="margin:0 0 12px;">학습 모드 선택</h3>
      <div class="mode-grid">
        <button type="button" class="mode-card ${state.profile.trackMode === 'kids' ? 'active' : ''}" data-mode-pick="kids">
          <div style="font-size:32px;margin-bottom:6px;">🦊</div>
          <div style="font-weight:900;font-size:18px;">키즈 모드 (10세 전후)</div>
          <div class="sentence-ko">동물·우주·과학 안전 뉴스, 60점 통과, 스티커 보상</div>
        </button>
        <button type="button" class="mode-card ${state.profile.trackMode === 'general' ? 'active' : ''}" data-mode-pick="general">
          <div style="font-size:32px;margin-bottom:6px;">📘</div>
          <div style="font-weight:900;font-size:18px;">일반 모드 (청소년·성인)</div>
          <div class="sentence-ko">경제·IT·건강·세계 시사, 80점 통과, 뉘앙스·문법 집중</div>
        </button>
      </div>

      <h3 style="margin:22px 0 12px;">급수 선택</h3>
      <div class="level-row">
        ${['beginner', 'intermediate', 'advanced'].map(lv => `
          <button type="button" class="opt-btn ${state.profile.level === lv ? 'correct' : ''}" style="text-align:center;" data-level-pick="${lv}">
            ${LEVEL_LABELS[lv]}
          </button>
        `).join('')}
      </div>

      <h3 style="margin:22px 0 12px;">기본 재생 속도 (자동 저장)</h3>
      ${renderSpeedPanel(state.profile.ttsRate)}

      <h3 style="margin:22px 0 10px;">원어민 음성 선택 (MP3 없을 때 대체 음성)</h3>
      <select id="voiceSelect" class="opt-btn" style="cursor:pointer;">
        <option value="">자동 (가장 자연스러운 영어 음성 우선)</option>
        ${listEnglishVoices().map(v => `<option value="${escapeHtml(v.name)}" ${state.profile.voiceName === v.name ? 'selected' : ''}>${escapeHtml(v.name)} (${escapeHtml(v.lang)})</option>`).join('')}
      </select>
      <div class="sentence-ko" style="margin-top:6px;">매일 생성되는 원어민 MP3(edge-tts)가 있으면 자동으로 최우선 재생되며, 없을 때만 위에서 고른 자연 영어 음성을 씁니다.</div>
    </div>
  `;

  document.querySelectorAll('[data-mode-pick]').forEach(btn => {
    btn.onclick = () => {
      const m = btn.dataset.modePick;
      ui.selectedLessonId = null;
      resetLessonProgress();
      store.updateProfile({ trackMode: m, ttsRate: getDefaultRate(m) });
      showToast(`${MODE_LABELS[m]} 모드로 전환했어요.`);
    };
  });
  document.querySelectorAll('[data-level-pick]').forEach(btn => {
    btn.onclick = () => {
      const lv = btn.dataset.levelPick;
      ui.selectedLessonId = null;
      resetLessonProgress();
      store.updateProfile({ level: lv });
      showToast(`${LEVEL_LABELS[lv]} 급수로 변경했어요.`);
    };
  });
  wireSpeedPanel('Practice listening at your own comfortable speed.', state.profile.ttsRate);
  const vSel = document.getElementById('voiceSelect');
  if (vSel) {
    vSel.onchange = e => {
      store.updateProfile({ voiceName: e.target.value });
      showToast('목소리 설정을 저장했어요.');
    };
  }
}

function render() {
  const state = store.getState();
  renderChrome(state);
  const root = document.getElementById('viewRoot');
  if (!root) return;
  if (ui.tab === 'today') renderTodayView(state, root);
  else if (ui.tab === 'roleplay') renderRoleplayView(state, root);
  else if (ui.tab === 'review') renderReviewView(state, root);
  else if (ui.tab === 'record') renderRecordView(state, root);
  else renderSettingsView(state, root);
}

store.subscribe(() => render());
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(err => console.warn('[SW] register failed:', err));
}
store.init();
