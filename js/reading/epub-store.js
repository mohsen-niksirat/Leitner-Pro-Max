// EPUB READER STORAGE — قفسه، فایل کتاب، پیشرفت و تنظیمات در IndexedDB
import { idbGet, idbPut, idbDelete } from '../storage/indexeddb.js';

export const EPUB_SHELF_KEY = 'epub_shelf';
export const EPUB_PREFS_KEY = 'epub_prefs';

export function epubKeys(id) {
  return {
    file: 'epub_file_' + id,
    cover: 'epub_cover_' + id,
    progress: 'epub_progress_' + id,
    notes: 'epub_notes_' + id
  };
}

export function defaultEpubPrefs() {
  return { fontSize: 100, lineHeight: 1.8, flow: 'paginated', unknownWords: false };
}

export function normalizeEpubPrefs(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const clamp = (value, min, max, fallback) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };
  return {
    fontSize: clamp(p.fontSize, 80, 160, 100),
    lineHeight: clamp(p.lineHeight, 1.4, 2.4, 1.8),
    flow: p.flow === 'scrolled' ? 'scrolled' : 'paginated',
    unknownWords: Boolean(p.unknownWords)
  };
}

export async function getEpubPrefs() {
  try {
    return normalizeEpubPrefs(await idbGet(EPUB_PREFS_KEY));
  } catch (e) {
    return defaultEpubPrefs();
  }
}

export async function saveEpubPrefs(patch) {
  const current = await getEpubPrefs();
  const next = normalizeEpubPrefs({ ...current, ...(patch || {}) });
  try {
    await idbPut(EPUB_PREFS_KEY, next);
  } catch (e) {}
  return next;
}

export async function listEpubBooks() {
  try {
    const shelf = await idbGet(EPUB_SHELF_KEY);
    if (!Array.isArray(shelf)) return [];
    return shelf.slice().sort((a, b) => {
      const ta = String(a.lastOpenedAt || a.addedAt || '');
      const tb = String(b.lastOpenedAt || b.addedAt || '');
      return tb.localeCompare(ta);
    });
  } catch (e) {
    return [];
  }
}

export async function upsertEpubBook(entry) {
  if (!entry || !entry.id) throw new Error('شناسه کتاب نامعتبر است');
  const shelf = await listEpubBooks();
  const idx = shelf.findIndex(b => b.id === entry.id);
  if (idx >= 0) shelf[idx] = { ...shelf[idx], ...entry };
  else shelf.push(entry);
  await idbPut(EPUB_SHELF_KEY, shelf);
  return shelf;
}

export async function touchEpubBook(id, patch) {
  const shelf = await listEpubBooks();
  const idx = shelf.findIndex(b => b.id === id);
  if (idx < 0) return null;
  shelf[idx] = { ...shelf[idx], ...(patch || {}) };
  await idbPut(EPUB_SHELF_KEY, shelf);
  return shelf[idx];
}

export async function saveEpubBookFile(id, blob, coverBlob) {
  await idbPut(epubKeys(id).file, blob);
  if (coverBlob) await idbPut(epubKeys(id).cover, coverBlob);
}

export async function getEpubBookFile(id) {
  return idbGet(epubKeys(id).file);
}

export async function getEpubBookCover(id) {
  try {
    return await idbGet(epubKeys(id).cover);
  } catch (e) {
    return null;
  }
}

export async function getEpubProgress(id) {
  try {
    const p = await idbGet(epubKeys(id).progress);
    return p && typeof p === 'object' ? p : null;
  } catch (e) {
    return null;
  }
}

export async function saveEpubProgress(id, progress) {
  const current = (await getEpubProgress(id)) || {};
  const next = { ...current, ...(progress || {}), updatedAt: new Date().toISOString() };
  await idbPut(epubKeys(id).progress, next);
  return next;
}

export async function getEpubNotes(id) {
  try {
    const notes = await idbGet(epubKeys(id).notes);
    return Array.isArray(notes) ? notes : [];
  } catch (e) {
    return [];
  }
}

export async function saveEpubNotes(id, notes) {
  const list = Array.isArray(notes) ? notes : [];
  await idbPut(epubKeys(id).notes, list);
  return list;
}

export async function deleteEpubBook(id) {
  const keys = epubKeys(id);
  await Promise.all([keys.file, keys.cover, keys.progress, keys.notes].map(k => idbDelete(k).catch(() => {})));
  const shelf = (await listEpubBooks()).filter(b => b.id !== id);
  await idbPut(EPUB_SHELF_KEY, shelf);
  return shelf;
}
