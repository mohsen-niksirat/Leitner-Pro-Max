// EPUB VOCAB — برجسته‌سازی کلمات ناشناخته و آمار واژگان هر بخش
import { extractSentenceWords } from './sentences.js';

export const UNKNOWN_WORD_CLASS = 'epub-unknown-word';
const WORD_RE = /[A-Za-z\u00C0-\u024F]+(?:['’-][A-Za-z\u00C0-\u024F]+)*/g;

function isSkippedParent(el) {
  if (!el || !el.closest) return false;
  return Boolean(el.closest('script, style, svg, math, .' + UNKNOWN_WORD_CLASS));
}

export function wrapUnknownWords(root, isKnown) {
  if (!root) return 0;
  const doc = root.ownerDocument || root;
  if (!doc || typeof doc.createTreeWalker !== 'function') return 0;
  const walker = doc.createTreeWalker(root, 4);
  const textNodes = [];
  let node;
  while ((node = walker.nextNode())) {
    if (!node.nodeValue || !node.nodeValue.trim()) continue;
    if (isSkippedParent(node.parentElement)) continue;
    textNodes.push(node);
  }
  let wrapped = 0;
  for (const textNode of textNodes) {
    const text = textNode.nodeValue;
    WORD_RE.lastIndex = 0;
    const matches = [];
    let m;
    while ((m = WORD_RE.exec(text)) !== null) {
      const raw = m[0];
      const word = raw.toLowerCase();
      if (word.length < 3) continue;
      if (typeof isKnown === 'function' && isKnown(word)) continue;
      matches.push({ start: m.index, end: m.index + raw.length, word });
    }
    if (!matches.length) continue;
    for (let i = matches.length - 1; i >= 0; i--) {
      const match = matches[i];
      let current = textNode;
      if (match.start > 0) current = current.splitText(match.start);
      const len = match.end - match.start;
      if (len < current.nodeValue.length) current.splitText(len);
      const span = doc.createElement('span');
      span.className = UNKNOWN_WORD_CLASS;
      span.setAttribute('data-word', match.word);
      const parent = current.parentNode;
      if (!parent) continue;
      parent.insertBefore(span, current);
      span.appendChild(current);
      wrapped++;
    }
  }
  return wrapped;
}

export function unwrapUnknownWords(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('.' + UNKNOWN_WORD_CLASS).forEach(span => {
    const parent = span.parentNode;
    if (!parent) return;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
    try { parent.normalize(); } catch (e) {}
  });
}

export function computeSectionVocab(doc, isKnown) {
  const counts = new Map();
  let totalWords = 0;
  if (!doc) return { totalWords: 0, uniqueWords: 0, knownCount: 0, unknownWords: [] };
  const root = doc.body || doc.documentElement;
  if (!root || typeof doc.createTreeWalker !== 'function') return { totalWords: 0, uniqueWords: 0, knownCount: 0, unknownWords: [] };
  const walker = doc.createTreeWalker(root, 4);
  let node;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (parent && parent.closest && parent.closest('script, style, svg, math')) continue;
    const words = extractSentenceWords(node.nodeValue || '');
    for (const raw of words) {
      const w = raw.toLowerCase();
      totalWords++;
      counts.set(w, (counts.get(w) || 0) + 1);
    }
  }
  const unknownWords = [];
  let knownCount = 0;
  counts.forEach((count, word) => {
    const known = typeof isKnown === 'function' ? Boolean(isKnown(word)) : false;
    if (known) knownCount++;
    else unknownWords.push({ word, count });
  });
  unknownWords.sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
  return { totalWords, uniqueWords: counts.size, knownCount, unknownWords };
}
