import { SEED_LESSONS } from '../data/seed-lessons.js';
import { clampRate, getDefaultRate } from './tts.js';
import { upsertReviewItem, markReviewAnswer } from './srs.js';
import { fetchDailyFeedLessons } from './daily-feed.js';

const STORAGE_KEY = 'daily_english_state_v1';

export function getTodayStr(now = new Date()) {
  const tzOffsetMs = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - tzOffsetMs).toISOString().slice(0, 10);
}

function defaultState() {
  return {
    user: null,
    mode: 'local', // 'local' | 'firebase'
    profile: {
      trackMode: 'kids',
      level: 'beginner',
      ttsRate: 0.85,
      streak: 0,
      lastStudyDate: null,
      totalCompleted: 0,
      stickers: [],
    },
    completedLessons: {},
    reviewQueue: [],
    lessons: SEED_LESSONS,
  };
}

function isValidFirebaseConfig(cfg) {
  return Boolean(cfg && cfg.apiKey && cfg.authDomain && cfg.projectId && cfg.appId);
}

function getYesterdayStr(todayStr) {
  const [y, m, d] = todayStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

export function computeStreak(prevStreak, lastStudyDate, todayStr) {
  if (lastStudyDate === todayStr) return Math.max(1, prevStreak || 0);
  if (lastStudyDate === getYesterdayStr(todayStr)) return (prevStreak || 0) + 1;
  return 1;
}

export function createStore(firebaseConfig = null) {
  let state = defaultState();
  let fb = null; // { auth, db, authMod, fsMod }
  const listeners = new Set();

  function notify() {
    for (const fn of listeners) fn(getState());
  }

  function loadLocal() {
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      state = {
        ...defaultState(),
        profile: {
          ...defaultState().profile,
          ...(parsed.profile || {}),
          ttsRate: clampRate(parsed.profile?.ttsRate, getDefaultRate(parsed.profile?.trackMode || 'kids')),
        },
        completedLessons: parsed.completedLessons || {},
        reviewQueue: Array.isArray(parsed.reviewQueue) ? parsed.reviewQueue : [],
        lessons: SEED_LESSONS,
      };
    } catch {
      // Ignore corrupt local storage and use defaults
    }
  }

  function saveLocal() {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        profile: state.profile,
        completedLessons: state.completedLessons,
        reviewQueue: state.reviewQueue,
      }));
    } catch {
      // Ignore quota errors
    }
  }

  async function syncToCloud() {
    if (!fb || !state.user) return;
    const { db, fsMod } = fb;
    try {
      await fsMod.setDoc(fsMod.doc(db, 'users', state.user.uid), {
        profile: state.profile,
        completedLessons: state.completedLessons,
        reviewQueue: state.reviewQueue,
        updatedAt: new Date().toISOString(),
      }, { merge: true });
    } catch {
      // Fallback safely to local state if offline
    }
  }

  async function loadFromCloud(uid) {
    if (!fb) return;
    const { db, fsMod } = fb;
    try {
      const snap = await fsMod.getDoc(fsMod.doc(db, 'users', uid));
      if (snap.exists()) {
        const data = snap.data();
        state.profile = {
          ...state.profile,
          ...(data.profile || {}),
          ttsRate: clampRate(data.profile?.ttsRate, getDefaultRate(data.profile?.trackMode || state.profile.trackMode)),
        };
        state.completedLessons = { ...state.completedLessons, ...(data.completedLessons || {}) };
        if (Array.isArray(data.reviewQueue) && data.reviewQueue.length > 0) {
          state.reviewQueue = data.reviewQueue;
        }
        saveLocal();
      } else {
        await syncToCloud();
      }
      // Load dynamic lessons if published in Firestore
      const lessonsSnap = await fsMod.getDocs(fsMod.collection(db, 'lessons'));
      if (!lessonsSnap.empty) {
        const remote = [];
        lessonsSnap.forEach(docSnap => remote.push(docSnap.data()));
        const byId = new Map(state.lessons.map(l => [l.id, l]));
        for (const r of remote) {
          if (r && r.id && r.titleEn) byId.set(r.id, r);
        }
        state.lessons = Array.from(byId.values()).sort((a, b) => {
          const dateCmp = (b.date || '').localeCompare(a.date || '');
          if (dateCmp !== 0) return dateCmp;
          if (Boolean(b.isDailyNews) !== Boolean(a.isDailyNews)) return b.isDailyNews ? 1 : -1;
          return 0;
        });
      }
    } catch {
      // Offline / rule error keeps seed lessons and local state working
    }
  }

  function getState() {
    return {
      ...state,
      profile: { ...state.profile, stickers: [...(state.profile.stickers || [])] },
      completedLessons: { ...state.completedLessons },
      reviewQueue: [...state.reviewQueue],
    };
  }

  async function mergeDailyFeed() {
    const daily = await fetchDailyFeedLessons('./src/data/daily-feed.json');
    if (daily.length === 0) return;
    const byId = new Map(SEED_LESSONS.map(l => [l.id, l]));
    for (const item of daily) {
      if (item && item.id && item.titleEn) byId.set(item.id, item);
    }
    state.lessons = Array.from(byId.values()).sort((a, b) => {
      const dateCmp = (b.date || '').localeCompare(a.date || '');
      if (dateCmp !== 0) return dateCmp;
      if (Boolean(b.isDailyNews) !== Boolean(a.isDailyNews)) return b.isDailyNews ? 1 : -1;
      return 0;
    });
  }

  async function init() {
    loadLocal();
    await mergeDailyFeed();
    if (isValidFirebaseConfig(firebaseConfig) && typeof window !== 'undefined') {
      try {
        const [appMod, authMod, fsMod] = await Promise.all([
          import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
          import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js'),
          import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js'),
        ]);
        const app = appMod.initializeApp(firebaseConfig);
        const auth = authMod.getAuth(app);
        const db = fsMod.getFirestore(app);
        fb = { auth, db, authMod, fsMod };
        state.mode = 'firebase';

        await new Promise(resolve => {
          authMod.onAuthStateChanged(auth, async user => {
            state.user = user ? {
              uid: user.uid,
              displayName: user.displayName || '학습자',
              email: user.email || '',
              photoURL: user.photoURL || '',
            } : null;
            if (user) {
              await loadFromCloud(user.uid);
            }
            notify();
            resolve();
          });
        });
      } catch {
        state.mode = 'local';
      }
    }
    notify();
    return getState();
  }

  async function signInWithGoogle() {
    if (!fb) {
      return { ok: false, reason: 'firebase_not_configured' };
    }
    try {
      const provider = new fb.authMod.GoogleAuthProvider();
      await fb.authMod.signInWithPopup(fb.auth, provider);
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err?.message || 'signin_failed' };
    }
  }

  async function signOut() {
    if (fb && fb.auth) {
      await fb.authMod.signOut(fb.auth);
    }
    state.user = null;
    notify();
  }

  function updateProfile(patch) {
    const nextMode = patch.trackMode ?? state.profile.trackMode;
    const nextRate = patch.ttsRate !== undefined
      ? clampRate(patch.ttsRate, getDefaultRate(nextMode))
      : state.profile.ttsRate;
    state.profile = {
      ...state.profile,
      ...patch,
      trackMode: nextMode,
      ttsRate: nextRate,
    };
    saveLocal();
    syncToCloud();
    notify();
    return getState();
  }

  function completeLesson(lessonId, score, todayStr = getTodayStr()) {
    const alreadyDone = Boolean(state.completedLessons[lessonId]);
    state.completedLessons[lessonId] = {
      score,
      completedAt: todayStr,
    };
    const nextStreak = computeStreak(state.profile.streak, state.profile.lastStudyDate, todayStr);
    const stickers = [...(state.profile.stickers || [])];
    if (!stickers.some(s => s.date === todayStr)) {
      const pool = ['⭐', '🌟', '🚀', '🦄', '🐳', '🍀', '🏆'];
      stickers.push({ date: todayStr, icon: pool[stickers.length % pool.length], lessonId });
    }
    state.profile = {
      ...state.profile,
      streak: nextStreak,
      lastStudyDate: todayStr,
      totalCompleted: alreadyDone ? state.profile.totalCompleted : (state.profile.totalCompleted || 0) + 1,
      stickers,
    };
    saveLocal();
    syncToCloud();
    notify();
    return getState();
  }

  function addReviewItem(item, todayStr = getTodayStr()) {
    state.reviewQueue = upsertReviewItem(state.reviewQueue, item, todayStr);
    saveLocal();
    syncToCloud();
    notify();
    return getState();
  }

  function answerReview(itemId, correct, todayStr = getTodayStr()) {
    state.reviewQueue = markReviewAnswer(state.reviewQueue, itemId, correct, todayStr);
    saveLocal();
    syncToCloud();
    notify();
    return getState();
  }

  function getLessonsForTrack(mode, level) {
    return state.lessons
      .filter(l => l.mode === mode && l.level === level)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    init,
    getState,
    subscribe,
    signInWithGoogle,
    signOut,
    updateProfile,
    completeLesson,
    addReviewItem,
    answerReview,
    getLessonsForTrack,
  };
}
