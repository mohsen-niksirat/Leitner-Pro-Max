const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(file, names, extra = {}) {
  let code = fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
  // Strip ES Module syntax so the code runs in vm context (Node CJS environment)
  code = code.replace(/^\s*export\s+(default\s+)?/gm, '');
  code = code.replace(/^\s*import\s+.*?from\s+['"][^'"]+['"]\s*;?\s*$/gm, '');
  const context = {
    console, Math, Date, Promise, Set, Map, Number, String, Array, Object, JSON,
    idbGet: async () => null,
    idbPut: async () => {},
    idbDelete: async () => {},
    ...extra
  };
  vm.createContext(context);
  vm.runInContext(`${code}\nthis.__exports={${names.map(n => `${n}: typeof ${n} !== 'undefined' ? ${n} : undefined`).join(',')}}`, context, { filename: file });
  return context.__exports;
}

const same = (actual, expected, message) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), message);

{
  const {
    READING_STATS_KEY, READING_IDLE_LIMIT_MS, READING_CHECKPOINT_MS, READING_MIN_SESSION_SECONDS,
    readingDateKey, normalizeReadingStats, applyReadingTime, formatReadingDuration, formatReadingClock,
    computeReadingSummary, buildReadingSeries
  } = load('js/statistics/reading-stats.js', [
    'READING_STATS_KEY', 'READING_IDLE_LIMIT_MS', 'READING_CHECKPOINT_MS', 'READING_MIN_SESSION_SECONDS',
    'readingDateKey', 'normalizeReadingStats', 'applyReadingTime', 'formatReadingDuration', 'formatReadingClock',
    'computeReadingSummary', 'buildReadingSeries'
  ]);

  assert.equal(READING_STATS_KEY, 'reading_stats');
  assert.equal(READING_IDLE_LIMIT_MS, 300000);
  assert.equal(READING_CHECKPOINT_MS, 15000);
  assert.equal(READING_MIN_SESSION_SECONDS, 30);

  assert.equal(readingDateKey(new Date('2026-12-30T10:00:00Z')), '2026-12-30');

  // normalizeReadingStats — empty / dirty input
  same(normalizeReadingStats(null), { daily: {}, books: {}, updatedAt: null });
  same(normalizeReadingStats('nope'), { daily: {}, books: {}, updatedAt: null });
  const normalized = normalizeReadingStats({
    daily: { '2026-12-30': '120', '2026-12-29': 0, 'bad-key': 50, '2026-12-28': -5 },
    books: {
      b1: { title: 'Book One', author: 'Writer', totalSeconds: '300', days: { '2026-12-30': 300, 'bad': 9 }, lastReadAt: '2026-12-30T09:00:00.000Z', finishedAt: null },
      b2: 'broken'
    }
  });
  same(normalized.daily, { '2026-12-30': 120 });
  assert.equal(Object.keys(normalized.books).length, 1);
  assert.equal(normalized.books.b1.title, 'Book One');
  assert.equal(normalized.books.b1.totalSeconds, 300);
  same(normalized.books.b1.days, { '2026-12-30': 300 });
  assert.equal(normalized.books.b1.finishedAt, null);

  // applyReadingTime — short session counts time but not the reading day
  const stats = normalizeReadingStats(null);
  applyReadingTime(stats, { bookId: 'b1', title: 'Book One', author: 'Writer', seconds: 20, date: '2026-12-30', at: '2026-12-30T10:00:00.000Z' });
  assert.equal(stats.daily['2026-12-30'], 20);
  assert.equal(stats.books.b1.totalSeconds, 20);
  assert.equal(stats.books.b1.title, 'Book One');
  assert.equal(stats.books.b1.author, 'Writer');
  assert.equal(stats.books.b1.lastReadAt, '2026-12-30T10:00:00.000Z');
  same(stats.books.b1.days, {});

  // applyReadingTime — crossing the 30s threshold backfills the day
  applyReadingTime(stats, { bookId: 'b1', seconds: 15, date: '2026-12-30', daySeconds: 35 });
  assert.equal(stats.daily['2026-12-30'], 35);
  assert.equal(stats.books.b1.totalSeconds, 35);
  same(stats.books.b1.days, { '2026-12-30': 35 });

  // applyReadingTime — later seconds on an already-counted day are added to the day
  applyReadingTime(stats, { bookId: 'b1', seconds: 10, date: '2026-12-30' });
  assert.equal(stats.books.b1.totalSeconds, 45);
  assert.equal(stats.books.b1.days['2026-12-30'], 45);

  // applyReadingTime — invalid entries are ignored
  const before = JSON.stringify(stats);
  applyReadingTime(stats, { bookId: '', seconds: 10 });
  applyReadingTime(stats, { bookId: 'b1', seconds: 0 });
  applyReadingTime(stats, null);
  assert.equal(JSON.stringify(stats), before);

  // formatReadingDuration
  assert.equal(formatReadingDuration(0), '0 ثانیه');
  assert.equal(formatReadingDuration(45), '45 ثانیه');
  assert.equal(formatReadingDuration(59), '59 ثانیه');
  assert.equal(formatReadingDuration(60), '1 دقیقه');
  assert.equal(formatReadingDuration(125), '2 دقیقه');
  assert.equal(formatReadingDuration(3600), '1 ساعت');
  assert.equal(formatReadingDuration(3720), '1 ساعت 2 دقیقه');
  assert.equal(formatReadingDuration(-10), '0 ثانیه');

  // formatReadingClock
  assert.equal(formatReadingClock(0), '00:00');
  assert.equal(formatReadingClock(65), '01:05');
  assert.equal(formatReadingClock(600), '10:00');
  assert.equal(formatReadingClock(3725), '1:02:05');

  // computeReadingSummary
  const summaryStats = normalizeReadingStats({
    daily: { '2026-12-28': 100, '2026-12-29': 200, '2026-12-30': 50 },
    books: {
      b1: { title: 'Book One', author: 'Writer', totalSeconds: 350, days: { '2026-12-28': 100, '2026-12-29': 200, '2026-12-30': 50 }, lastReadAt: '2026-12-29T10:00:00.000Z', finishedAt: null },
      b2: { title: 'Book Two', author: '', totalSeconds: 30, days: {}, lastReadAt: '2026-12-30T10:00:00.000Z', finishedAt: '2026-12-30T11:00:00.000Z' }
    }
  });
  const summary = computeReadingSummary(summaryStats, '2026-12-30');
  assert.equal(summary.todaySeconds, 50);
  assert.equal(summary.totalSeconds, 350);
  assert.equal(summary.readingDays, 3);
  assert.equal(summary.finishedCount, 1);
  assert.equal(summary.books.length, 2);
  assert.equal(summary.books[0].id, 'b2');
  assert.equal(summary.books[0].finished, true);
  assert.equal(summary.books[1].id, 'b1');
  assert.equal(summary.books[1].readingDays, 3);
  assert.equal(summary.books[1].finished, false);
  const emptySummary = computeReadingSummary(null, '2026-12-30');
  same({ today: emptySummary.todaySeconds, total: emptySummary.totalSeconds, days: emptySummary.readingDays, finished: emptySummary.finishedCount, books: emptySummary.books }, { today: 0, total: 0, days: 0, finished: 0, books: [] });

  // buildReadingSeries
  const series = buildReadingSeries(summaryStats, 3, '2026-12-30');
  same(series, [
    { date: '2026-12-28', label: '12-28', seconds: 100 },
    { date: '2026-12-29', label: '12-29', seconds: 200 },
    { date: '2026-12-30', label: '12-30', seconds: 50 }
  ]);
  const emptySeries = buildReadingSeries(null, 2, '2026-12-30');
  same(emptySeries.map(s => s.seconds), [0, 0]);
}

(async () => {
  const { getReadingStats, saveReadingStats, recordReadingTime, setBookFinished } = load('js/statistics/reading-stats.js', ['getReadingStats', 'saveReadingStats', 'recordReadingTime', 'setBookFinished'], {
    idbGet: async () => null,
    idbPut: async () => {}
  });
  const initial = await getReadingStats();
  same(initial, { daily: {}, books: {}, updatedAt: null });
  const saved = await saveReadingStats({ daily: { '2026-12-30': 90 }, books: {} });
  assert.equal(saved.daily['2026-12-30'], 90);

  // setBookFinished toggles finishedAt through the in-memory idb stub (get returns null → starts empty)
  const finished = await setBookFinished('b9', true, { title: 'Done Book', author: 'A' });
  assert.equal(finished.books.b9.title, 'Done Book');
  assert.ok(finished.books.b9.finishedAt, 'finishedAt set');
  const unfin = await setBookFinished('b9', false);
  assert.equal(unfin.books.b9.finishedAt, null);

  // recordReadingTime is queued and resolves with normalized stats
  const rec = await recordReadingTime({ bookId: 'b9', title: 'Done Book', seconds: 40, date: '2026-12-30', daySeconds: 40 });
  assert.equal(rec.books.b9.totalSeconds, 40);
  assert.equal(rec.books.b9.days['2026-12-30'], 40);
  console.log('reading-stats unit tests passed');
})().catch(e => { console.error(e); process.exit(1); });
