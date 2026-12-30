// READING STATISTICS — آمار زمان مطالعه کتاب‌ها (IndexedDB + تایمر foreground)
import { idbGet, idbPut } from '../storage/indexeddb.js';

export const READING_STATS_KEY = 'reading_stats';
export const READING_IDLE_LIMIT_MS = 5 * 60 * 1000;
export const READING_CHECKPOINT_MS = 15000;
export const READING_MIN_SESSION_SECONDS = 30;

export function readingDateKey(date) {
  const d = date instanceof Date ? date : (date ? new Date(date) : new Date());
  return d.toISOString().slice(0, 10);
}

export function normalizeReadingStats(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const daily = {};
  if (src.daily && typeof src.daily === 'object') {
    for (const key of Object.keys(src.daily)) {
      const n = Number(src.daily[key]);
      if (n > 0 && /^\d{4}-\d{2}-\d{2}$/.test(key)) daily[key] = Math.round(n);
    }
  }
  const books = {};
  if (src.books && typeof src.books === 'object') {
    for (const id of Object.keys(src.books)) {
      const b = src.books[id];
      if (!b || typeof b !== 'object') continue;
      const days = {};
      if (b.days && typeof b.days === 'object') {
        for (const dk of Object.keys(b.days)) {
          const n = Number(b.days[dk]);
          if (n > 0 && /^\d{4}-\d{2}-\d{2}$/.test(dk)) days[dk] = Math.round(n);
        }
      }
      books[id] = {
        title: String(b.title || 'کتاب'),
        author: String(b.author || ''),
        totalSeconds: Math.max(0, Math.round(Number(b.totalSeconds) || 0)),
        days,
        lastReadAt: b.lastReadAt || null,
        finishedAt: b.finishedAt || null
      };
    }
  }
  return { daily, books, updatedAt: src.updatedAt || null };
}

export function applyReadingTime(stats, entry) {
  const s = stats && typeof stats === 'object' ? stats : normalizeReadingStats(null);
  if (!s.daily) s.daily = {};
  if (!s.books) s.books = {};
  const e = entry || {};
  const bookId = String(e.bookId || '');
  const seconds = Math.max(0, Math.round(Number(e.seconds) || 0));
  if (!bookId || seconds <= 0) return s;
  const date = e.date || readingDateKey();
  s.daily[date] = Math.round((Number(s.daily[date]) || 0) + seconds);
  const prev = s.books[bookId] || { title: 'کتاب', author: '', totalSeconds: 0, days: {}, lastReadAt: null, finishedAt: null };
  const book = { ...prev, days: { ...(prev.days || {}) } };
  if (e.title) book.title = String(e.title);
  if (e.author) book.author = String(e.author);
  book.totalSeconds = Math.round((Number(book.totalSeconds) || 0) + seconds);
  book.lastReadAt = e.at || new Date().toISOString();
  const daySeconds = Math.max(0, Math.round(Number(e.daySeconds) || 0));
  if (daySeconds > 0) book.days[date] = Math.round((Number(book.days[date]) || 0) + daySeconds);
  else if (book.days[date]) book.days[date] = Math.round(Number(book.days[date]) + seconds);
  s.books[bookId] = book;
  s.updatedAt = new Date().toISOString();
  return s;
}

export function formatReadingDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return total + ' ثانیه';
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return minutes + ' دقیقه';
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem ? hours + ' ساعت ' + rem + ' دقیقه' : hours + ' ساعت';
}

export function formatReadingClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h ? h + ':' + mm + ':' + ss : mm + ':' + ss;
}

export function computeReadingSummary(stats, todayKeyStr) {
  const s = normalizeReadingStats(stats);
  const today = todayKeyStr || readingDateKey();
  const dayKeys = Object.keys(s.daily).filter(k => s.daily[k] > 0).sort();
  let totalSeconds = 0;
  dayKeys.forEach(k => { totalSeconds += s.daily[k]; });
  const books = Object.keys(s.books).map(id => {
    const b = s.books[id];
    return {
      id,
      title: b.title,
      author: b.author,
      totalSeconds: b.totalSeconds,
      readingDays: Object.keys(b.days || {}).filter(k => b.days[k] > 0).length,
      lastReadAt: b.lastReadAt,
      finishedAt: b.finishedAt,
      finished: Boolean(b.finishedAt)
    };
  }).sort((a, b) => String(b.lastReadAt || '').localeCompare(String(a.lastReadAt || '')) || b.totalSeconds - a.totalSeconds);
  return {
    todaySeconds: s.daily[today] || 0,
    totalSeconds,
    readingDays: dayKeys.length,
    finishedCount: books.filter(b => b.finished).length,
    books
  };
}

export function buildReadingSeries(stats, days = 14, todayKeyStr) {
  const s = normalizeReadingStats(stats);
  const out = [];
  const count = Math.max(1, Math.round(Number(days) || 14));
  const base = todayKeyStr ? new Date(todayKeyStr + 'T00:00:00Z') : new Date();
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(base.getTime() - i * 86400000);
    const key = d.toISOString().slice(0, 10);
    out.push({ date: key, label: key.slice(5), seconds: s.daily[key] || 0 });
  }
  return out;
}

export async function getReadingStats() {
  try {
    return normalizeReadingStats(await idbGet(READING_STATS_KEY));
  } catch (e) {
    return normalizeReadingStats(null);
  }
}

export async function saveReadingStats(stats) {
  const norm = normalizeReadingStats(stats);
  await idbPut(READING_STATS_KEY, norm);
  return norm;
}

let _statsQueue = Promise.resolve();

export function updateReadingStats(mutator) {
  const run = async () => {
    const stats = await getReadingStats();
    const result = typeof mutator === 'function' ? mutator(stats) : stats;
    const saved = normalizeReadingStats(result || stats);
    await saveReadingStats(saved);
    return saved;
  };
  _statsQueue = _statsQueue.then(run, run);
  return _statsQueue;
}

export function recordReadingTime(entry) {
  return updateReadingStats(stats => applyReadingTime(stats, entry));
}

export function waitForReadingStats() {
  return _statsQueue.then(() => {}, () => {});
}

export function setBookFinished(bookId, finished, meta = {}) {
  return updateReadingStats(stats => {
    const s = normalizeReadingStats(stats);
    const id = String(bookId || '');
    if (!id) return s;
    const prev = s.books[id] || { title: meta.title || 'کتاب', author: meta.author || '', totalSeconds: 0, days: {}, lastReadAt: null, finishedAt: null };
    const book = { ...prev, days: { ...(prev.days || {}) } };
    if (meta.title) book.title = String(meta.title);
    if (meta.author) book.author = String(meta.author);
    book.finishedAt = finished ? new Date().toISOString() : null;
    s.books[id] = book;
    s.updatedAt = new Date().toISOString();
    return s;
  });
}

// ── Foreground reading timer ──────────────────

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];
let _timer = null;

function nowMs() { return Date.now(); }

function attachTimerListeners(t) {
  if (typeof window === 'undefined') return;
  t._onActivity = () => { if (_timer === t) t.lastActivityAt = nowMs(); };
  ACTIVITY_EVENTS.forEach(ev => {
    try { window.addEventListener(ev, t._onActivity, { passive: true, capture: true }); } catch (e) {}
  });
  t._onVisibility = () => {
    if (_timer !== t) return;
    if (document.hidden) {
      checkpointTimer(t, true);
      t.hidden = true;
    } else {
      t.hidden = false;
      t.lastCheckpointAt = nowMs();
      t.lastActivityAt = nowMs();
    }
  };
  try { document.addEventListener('visibilitychange', t._onVisibility); } catch (e) {}
}

function detachTimerListeners(t) {
  if (typeof window === 'undefined' || !t) return;
  ACTIVITY_EVENTS.forEach(ev => {
    try { window.removeEventListener(ev, t._onActivity, { capture: true }); } catch (e) {}
  });
  try { document.removeEventListener('visibilitychange', t._onVisibility); } catch (e) {}
}

function flushTimer(t) {
  if (!t || t.pendingSeconds <= 0) return;
  const seconds = t.pendingSeconds;
  t.pendingSeconds = 0;
  const reachedDay = t.sessionSeconds >= READING_MIN_SESSION_SECONDS;
  let daySeconds = 0;
  if (reachedDay) {
    if (!t.dayCounted) {
      t.dayCounted = true;
      daySeconds = t.sessionSeconds;
    } else {
      daySeconds = seconds;
    }
  }
  recordReadingTime({
    bookId: t.bookId,
    title: t.title,
    author: t.author,
    seconds,
    date: readingDateKey(),
    daySeconds
  }).catch(() => {});
}

function checkpointTimer(t, flushNow) {
  if (!t) return;
  const now = nowMs();
  const idle = now - t.lastActivityAt > READING_IDLE_LIMIT_MS;
  let paused = Boolean(t.hidden);
  if (!paused && typeof t.isPaused === 'function') {
    try { paused = Boolean(t.isPaused()); } catch (e) { paused = false; }
  }
  if (!idle && !paused) {
    let delta = Math.round((now - t.lastCheckpointAt) / 1000);
    if (delta < 0) delta = 0;
    if (delta > 20) delta = 20;
    if (delta > 0) {
      t.pendingSeconds += delta;
      t.sessionSeconds += delta;
    }
  }
  t.lastCheckpointAt = now;
  if (typeof t.onTick === 'function') {
    try { t.onTick(t.sessionSeconds); } catch (e) {}
  }
  if (flushNow || now - t.lastFlushAt >= READING_CHECKPOINT_MS) {
    t.lastFlushAt = now;
    flushTimer(t);
  }
}

export function startReadingTimer(opts = {}) {
  stopReadingTimer();
  const bookId = String(opts.bookId || '');
  if (!bookId) return null;
  const now = nowMs();
  const t = {
    bookId,
    title: opts.title || 'کتاب',
    author: opts.author || '',
    sessionSeconds: 0,
    pendingSeconds: 0,
    lastActivityAt: now,
    lastCheckpointAt: now,
    lastFlushAt: now,
    dayCounted: false,
    hidden: typeof document !== 'undefined' ? Boolean(document.hidden) : false,
    onTick: typeof opts.onTick === 'function' ? opts.onTick : null,
    isPaused: typeof opts.isPaused === 'function' ? opts.isPaused : null,
    intervalId: null
  };
  _timer = t;
  attachTimerListeners(t);
  if (typeof setInterval === 'function') {
    t.intervalId = setInterval(() => { if (_timer === t) checkpointTimer(t, false); }, 1000);
  }
  return t;
}

export function noteReadingActivity() {
  if (_timer) _timer.lastActivityAt = nowMs();
}

export function getReadingSessionSeconds() {
  return _timer ? _timer.sessionSeconds : 0;
}

export function stopReadingTimer() {
  const t = _timer;
  _timer = null;
  if (!t) return 0;
  try { if (t.intervalId) clearInterval(t.intervalId); } catch (e) {}
  checkpointTimer(t, true);
  detachTimerListeners(t);
  return t.sessionSeconds;
}
