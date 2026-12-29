// SENTENCE UTILITIES — تقسیم جمله، Cloze و استخراج کلمات (بدون وابستگی)
const ABBR_RE = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|No|Fig|Vol)\.$/i;

export function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function splitSentenceRanges(text, lang = 'en') {
  const src = String(text || '');
  if (!src.trim()) return [];
  let parts = [];
  if (typeof Intl !== 'undefined' && Intl && Intl.Segmenter) {
    try {
      const seg = new Intl.Segmenter(lang || 'en', { granularity: 'sentence' });
      for (const s of seg.segment(src)) {
        if (s && typeof s.index === 'number' && s.segment) parts.push({ start: s.index, end: s.index + s.segment.length });
      }
    } catch (e) {
      parts = [];
    }
  }
  if (!parts.length) {
    const re = /[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      if (!m[0]) { re.lastIndex++; continue; }
      parts.push({ start: m.index, end: m.index + m[0].length });
    }
  }
  if (parts.length > 1) {
    const merged = [];
    for (const p of parts) {
      const prev = merged[merged.length - 1];
      if (prev && ABBR_RE.test(src.slice(prev.start, prev.end).trim())) prev.end = p.end;
      else merged.push({ start: p.start, end: p.end });
    }
    parts = merged;
  }
  return parts.map(p => {
    let s = p.start;
    let e = p.end;
    while (s < e && /\s/.test(src[s])) s++;
    while (e > s && /\s/.test(src[e - 1])) e--;
    return { start: s, end: e, text: src.slice(s, e) };
  }).filter(p => p.text.length > 0);
}

export function splitSentences(text, lang = 'en') {
  return splitSentenceRanges(text, lang).map(p => p.text);
}

export function sentenceForRange(text, start, end, lang = 'en') {
  const src = String(text || '');
  const ranges = splitSentenceRanges(src, lang);
  if (!ranges.length) return src.trim();
  const s = Math.max(0, Number(start) || 0);
  const e = Math.max(s, Number(end) || s);
  let best = null;
  let bestOverlap = -1;
  for (const r of ranges) {
    if (r.start <= s && r.end >= e) return r.text;
    const overlap = Math.min(r.end, e) - Math.max(r.start, s);
    if (overlap > bestOverlap) { bestOverlap = overlap; best = r; }
  }
  return best ? best.text : ranges[0].text;
}

export function toCloze(sentence, word) {
  const src = String(sentence || '');
  const w = String(word || '').trim();
  if (!w) return src;
  const exact = new RegExp('\\b' + escapeRegExp(w) + '\\b', 'i');
  if (exact.test(src)) return src.replace(exact, '_____');
  if (w.length >= 4) {
    const stem = escapeRegExp(w.slice(0, Math.max(3, w.length - 2)));
    const prefix = new RegExp('\\b' + stem + '[a-z]*', 'i');
    if (prefix.test(src)) return src.replace(prefix, '_____');
  }
  return src;
}

export function normalizeCardWord(value) {
  return String(value || '').trim()
    .replace(/^[^A-Za-z\u00C0-\u024F']+|[^A-Za-z\u00C0-\u024F']+$/g, '')
    .replace(/\s+/g, ' ');
}

export function extractSentenceWords(sentence) {
  return String(sentence || '').match(/[A-Za-z\u00C0-\u024F]+(?:['’-][A-Za-z\u00C0-\u024F]+)*/g) || [];
}

export function findUnknownWords(sentence, isKnown) {
  const seen = new Set();
  const out = [];
  for (const raw of extractSentenceWords(sentence)) {
    const w = raw.toLowerCase();
    if (w.length < 3 || seen.has(w)) continue;
    seen.add(w);
    if (typeof isKnown === 'function' && isKnown(w)) continue;
    out.push(raw);
  }
  return out;
}
