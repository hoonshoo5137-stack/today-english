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

const TABS = [
  { id: 'today', icon: '📖', label: '오늘의 학습' },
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
  listeningIdx: null,
  fillChoice: null,
  dialogueChoice: null,
  pickedWordIndices: [],
  quizSubmitted: false,
  playing: false,
};

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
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
  ui.listeningIdx = null;
  stopListening();
  ui.fillChoice = null;
  ui.dialogueChoice = null;
  ui.pickedWordIndices = [];
  ui.quizSubmitted = false;
  stopSpeech();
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

function renderChrome(state) {
  const isKids = state.profile.trackMode === 'kids';
  document.body.dataset.mode = isKids ? 'kids' : 'general';
  const badgeIcon = isKids ? '🦊' : '📘';
  document.getElementById('brandBadge').textContent = badgeIcon;
  document.getElementById('mobileBadge').textContent = badgeIcon;
  document.getElementById('brandSub').textContent = `${MODE_LABELS[state.profile.trackMode]} · ${LEVEL_LABELS[state.profile.level]} 매일 뉴스`;
  document.getElementById('sideStreak').textContent = `🔥 ${state.profile.streak}일 연속`;
  document.getElementById('mobileStreak').textContent = `🔥 ${state.profile.streak}일`;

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
      <div class="auth-status">Google 동기화 켜짐</div>
      <button type="button" class="chip-btn" id="signOutBtn" style="width:100%;">로그아웃</button>
    `;
    mobileAuthBtn.textContent = '로그아웃';
  } else {
    const statusText = state.mode === 'firebase' ? '로그인하면 휴대폰·PC 기록이 이어집니다.' : '체험 모드 (이 기기에 자동 저장 중)';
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

function renderSpeedPanel(rate, fullText) {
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
      <div class="step-label">${stepNames[0]} · 2분</div>
      <div class="passage-list">
        ${lesson.passage.map((p, i) => `
          <div class="sentence-row">
            <div>
              <div class="sentence-en">${escapeHtml(p.en)}</div>
              ${ui.showKo ? `<div class="sentence-ko">${escapeHtml(p.ko)}</div>` : ''}
            </div>
            <button type="button" class="chip-btn small" data-speak="${escapeHtml(p.en)}">🔊</button>
          </div>
        `).join('')}
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        <button type="button" class="btn-secondary" id="toggleKoBtn">${ui.showKo ? '🙈 한글 번역 가리기' : '👀 한글 번역 보기'}</button>
      </div>
      ${renderSpeedPanel(state.profile.ttsRate, fullText)}
    `;
  } else if (ui.step === 1) {
    const recSupported = isSpeechRecognitionSupported();
    const threshold = getPassThreshold(state.profile.trackMode);
    bodyHtml = `
      <div class="step-label">${stepNames[1]} · 핵심 3문장 · 통과 기준 ${threshold}점 · 2분</div>
      ${lesson.speakingSentences.map((s, idx) => {
        const checked = Boolean(ui.checkedSpeaking[idx]);
        const result = ui.speakingResults[idx];
        const attempts = ui.speakingAttempts[idx] || 0;
        const isListening = ui.listeningIdx === idx;
        return `
          <div class="speaking-card ${checked ? 'checked' : ''}">
            <div class="sentence-en">${escapeHtml(s.en)}</div>
            <div class="sentence-ko">${escapeHtml(s.ko)}</div>
            <div class="speaking-actions">
              <button type="button" class="chip-btn" data-speak="${escapeHtml(s.en)}">🔊 듣기 (${state.profile.ttsRate.toFixed(1)}x)</button>
              ${recSupported
                ? `<button type="button" class="chip-btn rec-btn ${isListening ? 'listening' : ''}" data-rec-speak="${idx}">${isListening ? '⏹ 듣는 중… (중지)' : (result ? '🎤 한 번 더 도전' : '🎤 따라 읽고 채점')}</button>`
                : ''}
              <button type="button" class="chip-btn ${checked ? 'active' : ''}" data-check-speak="${idx}">${checked ? '✅ 완료' : '✓ 체크'}</button>
              <button type="button" class="chip-btn" data-save-review="${idx}">헷갈려요(복습 추가)</button>
            </div>
            ${result ? `
              <div class="speech-result ${result.passed ? 'pass' : ''}">
                <div class="speech-result-head">
                  <span class="score-badge ${result.passed ? 'pass' : 'retry'}">${result.passed ? '⭐ 통과' : '💪 다시 도전'} · ${result.score}점 (${result.matchedCount}/${result.totalCount})</span>
                  <span style="font-size:13px;font-weight:700;">${escapeHtml(result.feedbackKo)}</span>
                </div>
                <div class="word-eval-row">
                  ${result.words.map(w => `<span class="eval-word ${w.matched ? 'ok' : 'miss'}">${escapeHtml(w.word)}</span>`).join('')}
                </div>
                <div class="speech-transcript">인식된 문장: ${escapeHtml(result.transcript || '(들리지 않았어요)')}${attempts >= 2 && !result.passed ? ' · 2번 연습 완료! 다음으로 넘어가도 괜찮아요.' : ''}</div>
              </div>
            ` : ''}
          </div>
        `;
      }).join('')}
      ${!recSupported ? `<div class="speech-hint">※ 마이크 자동 채점은 PC·갤럭시 크롬(Chrome)에서 가장 잘 작동해요. 지금 브라우저에서도 <b>✓ 체크</b> 버튼으로 계속 학습할 수 있어요.</div>` : `<div class="speech-hint">※ ${state.profile.trackMode === 'kids' ? '키즈 모드는 60점 이상이면 통과해요! 주황색 단어만 한 번 더 읽어보세요.' : '일반 모드는 80점 이상이면 통과해요. 내가 말한 문장과 원문을 비교해 보세요.'}</div>`}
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
              <div class="sentence-en">${escapeHtml(ex.en)}</div>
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
        <p style="margin:0 0 18px;font-size:14px;color:var(--muted);">
          틀리거나 "헷갈려요"를 누른 문장은 내일 <strong>복습함</strong>에 자동으로 다시 나와요.
        </p>
        <button type="button" class="btn-primary" id="replayLessonBtn">처음부터 다시 보기</button>
      </div>
    `;
  }

  root.innerHTML = `
    <div class="top-bar">
      <div class="track-pill">${state.profile.trackMode === 'kids' ? '🦊' : '📘'} ${MODE_LABELS[state.profile.trackMode]} ${LEVEL_LABELS[state.profile.level]} · ${lesson.date}</div>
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
          : `<button type="button" class="btn-primary coral" id="goReviewBtn">복습함 보기 →</button>`}
      </div>
    </section>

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

  document.querySelectorAll('[data-speak]').forEach(btn => {
    btn.onclick = () => speakText(btn.dataset.speak, { rate: state.profile.ttsRate, voiceName: state.profile.voiceName || '' });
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

  document.querySelectorAll('[data-lesson]').forEach(btn => {
    btn.onclick = () => {
      ui.selectedLessonId = btn.dataset.lesson;
      resetLessonProgress();
      render();
    };
  });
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
          <p style="margin:0;color:var(--muted);font-size:14px;">퀴즈에서 틀리거나 "헷갈려요"를 누르면 1일·3일·7일 뒤에 자동으로 여기 올라옵니다.</p>
        </div>`
      : due.map(item => `
        <div class="lesson-card" style="padding:20px;">
          <span class="category-chip">${item.stage}일차 복습 · ${escapeHtml(item.kind)}</span>
          <div class="sentence-en" style="margin-bottom:6px;">${escapeHtml(item.en)}</div>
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
  `;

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
    </div>

    <div class="lesson-card">
      <h3 style="margin:0 0 12px;">학습 모드 선택</h3>
      <div class="mode-grid">
        <button type="button" class="mode-card ${state.profile.trackMode === 'kids' ? 'active' : ''}" data-mode-pick="kids">
          <div style="font-size:32px;margin-bottom:6px;">🦊</div>
          <div style="font-weight:900;font-size:18px;">키즈 모드 (10세 전후)</div>
          <div class="sentence-ko">동물·우주·과학 안전 뉴스, 큰 글씨, 스티커 보상</div>
        </button>
        <button type="button" class="mode-card ${state.profile.trackMode === 'general' ? 'active' : ''}" data-mode-pick="general">
          <div style="font-size:32px;margin-bottom:6px;">📘</div>
          <div style="font-weight:900;font-size:18px;">일반 모드 (청소년·성인)</div>
          <div class="sentence-ko">경제·IT·건강·세계 시사, 뉘앙스·핵심 문법 집중</div>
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
      ${renderSpeedPanel(state.profile.ttsRate, 'Practice listening at your own comfortable speed.')}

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
  else if (ui.tab === 'review') renderReviewView(state, root);
  else if (ui.tab === 'record') renderRecordView(state, root);
  else renderSettingsView(state, root);
}

store.subscribe(() => render());
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
store.init();
