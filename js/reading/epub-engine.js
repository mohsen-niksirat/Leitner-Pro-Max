// EPUB ENGINE — پل بین Leitner و foliate-js (باز کردن، متادیتا، سانیتایز)
import { makeBook } from '../vendor/foliate/view.js';

export const EPUB_SUPPORTED_EXTS = ['epub', 'mobi', 'azw', 'azw3', 'fb2', 'fbz', 'cbz'];
export const EPUB_ACCEPT = '.epub,.mobi,.azw,.azw3,.fb2,.fbz,.cbz';

export function epubFileExt(name) {
  const m = /\.([a-z0-9]+)$/i.exec(String(name || '').trim());
  return m ? m[1].toLowerCase() : '';
}

export function isSupportedEpubFile(name) {
  return EPUB_SUPPORTED_EXTS.includes(epubFileExt(name));
}

// حذف عناصر و attributeهای خطرناک از HTML/XHTML کتاب بدون دست‌زدن به ساختار اصلی سند
export function sanitizeEpubHtml(html) {
  if (typeof html !== 'string' || !html) return html;
  let out = html;
  out = out.replace(/<(script|iframe|object|embed|applet|base|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  out = out.replace(/<(script|iframe|object|embed|applet|base|form)\b[^>]*\/?>/gi, '');
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh[^>]*>/gi, '');
  out = out.replace(/\s+on[a-z]{3,}\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/\s+(href|src|xlink:href|action|formaction|poster|background)\s*=\s*(["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"']*\2/gi, ' $1="#"');
  out = out.replace(/\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  return out;
}

export function attachEpubSanitizer(book) {
  const target = book && book.transformTarget;
  if (!target || typeof target.addEventListener !== 'function') return;
  target.addEventListener('data', (event) => {
    const detail = event && event.detail;
    if (!detail || detail.data == null) return;
    detail.data = Promise.all([Promise.resolve(detail.data), Promise.resolve(detail.type)]).then(async ([data, type]) => {
      if (!/html/i.test(String(type || ''))) return data;
      let html = null;
      if (typeof data === 'string') html = data;
      else if (data && typeof data.text === 'function') html = await data.text();
      if (html == null) return data;
      return sanitizeEpubHtml(html);
    });
  });
}

export function normalizeLangMap(value, fallback = '') {
  if (value == null) return fallback;
  if (typeof value === 'string') return value.trim() || fallback;
  if (Array.isArray(value)) {
    for (const item of value) {
      const s = normalizeLangMap(item, '');
      if (s) return s;
    }
    return fallback;
  }
  if (typeof value === 'object') {
    if (typeof value.en === 'string' && value.en.trim()) return value.en.trim();
    for (const key of Object.keys(value)) {
      const s = normalizeLangMap(value[key], '');
      if (s) return s;
    }
  }
  return fallback;
}

export function extractEpubMeta(book, fallbackTitle = 'کتاب') {
  const md = (book && book.metadata) || {};
  const title = normalizeLangMap(md.title, fallbackTitle).replace(/\s+/g, ' ').trim() || fallbackTitle;
  const authorsRaw = md.author;
  const list = Array.isArray(authorsRaw) ? authorsRaw : authorsRaw ? [authorsRaw] : [];
  const authors = list
    .map(a => (typeof a === 'string' ? a : a && (a.name || normalizeLangMap(a.name, ''))))
    .map(a => String(a || '').trim())
    .filter(Boolean);
  const language = normalizeLangMap(md.language, '');
  return { title, author: authors.join('، '), language };
}

export async function openEpubBook(file) {
  if (!file) throw new Error('فایلی انتخاب نشده است');
  if (!isSupportedEpubFile(file.name || '')) throw new Error('فرمت فایل پشتیبانی نمی‌شود؛ EPUB، MOBI، AZW3، FB2 یا CBZ انتخاب کن');
  const book = await makeBook(file);
  attachEpubSanitizer(book);
  const meta = extractEpubMeta(book, String(file.name || 'کتاب').replace(/\.[^.]+$/, ''));
  let cover = null;
  try {
    cover = await book.getCover?.();
  } catch (e) {
    cover = null;
  }
  if (!(cover instanceof Blob)) cover = null;
  return { book, title: meta.title, author: meta.author, language: meta.language, cover };
}
