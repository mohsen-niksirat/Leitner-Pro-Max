// EPUB FOCUS MODE — حالت تمرکز بلوک/جمله روی سند هر بخش کتاب
import { splitSentenceRanges } from './sentences.js';

export const FOCUS_BLOCK_SELECTOR = 'p, li, blockquote, figcaption, td, pre';
export const FOCUS_BLOCK_CLASS = 'epub-focus-block';
export const FOCUS_ACTIVE_CLASS = 'is-active';
export const SENTENCE_CLASS = 'epub-focus-sentence';
const SENTENCE_ACTIVE_CLASS = 'is-active';

export function collectFocusBlocks(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  const all = Array.from(doc.querySelectorAll(FOCUS_BLOCK_SELECTOR));
  return all.filter(el => {
    if (!el.textContent || el.textContent.trim().length < 2) return false;
    if (el.closest && el.closest('script, style, svg, math')) return false;
    const nested = el.querySelectorAll(FOCUS_BLOCK_SELECTOR);
    for (const child of nested) {
      if (child !== el && child.textContent && child.textContent.trim().length >= 2) return false;
    }
    return true;
  });
}

export function buildFocusCss() {
  return [
    '.epub-focus-block { transition: opacity .22s ease, background-color .22s ease, box-shadow .22s ease; border-radius: 6px; }',
    '.epub-focus-dim .epub-focus-block { opacity: .22; }',
    '.epub-focus-dim .epub-focus-block.is-active { opacity: 1; }',
    '.epub-focus-highlight .epub-focus-block.is-active { background: rgba(108,92,231,.16); box-shadow: 0 0 0 6px rgba(108,92,231,.16); }',
    '.epub-focus-sentence { border-radius: 3px; cursor: pointer; transition: background-color .15s ease, opacity .15s ease; }',
    '.epub-focus-on.epub-focus-sentence-mode .epub-focus-sentence { opacity: .5; }',
    '.epub-focus-on.epub-focus-sentence-mode .epub-focus-sentence.is-active { opacity: 1; background: rgba(253,203,110,.38); box-shadow: 0 0 0 2px rgba(253,203,110,.38); }'
  ].join('\n');
}

export function wrapSentences(block, lang = 'en') {
  if (!block || typeof block.querySelector !== 'function') return 0;
  if (block.querySelector('.' + SENTENCE_CLASS)) return 0;
  const doc = block.ownerDocument;
  if (!doc) return 0;
  const walker = doc.createTreeWalker(block, 4);
  const textNodes = [];
  let full = '';
  let node;
  while ((node = walker.nextNode())) {
    textNodes.push({ node, start: full.length, end: full.length + node.nodeValue.length });
    full += node.nodeValue;
  }
  if (!full.trim()) return 0;
  const ranges = splitSentenceRanges(full, lang);
  if (!ranges.length) return 0;
  const ops = [];
  ranges.forEach((r, sidx) => {
    textNodes.forEach(t => {
      const s = Math.max(r.start, t.start);
      const e = Math.min(r.end, t.end);
      if (e <= s) return;
      ops.push({ node: t.node, start: s - t.start, end: e - t.start, sidx });
    });
  });
  const byNode = new Map();
  ops.forEach(op => {
    if (!byNode.has(op.node)) byNode.set(op.node, []);
    byNode.get(op.node).push(op);
  });
  byNode.forEach((list, original) => {
    list.sort((a, b) => b.start - a.start);
    for (const op of list) {
      let current = original;
      if (op.start > 0) current = current.splitText(op.start);
      const len = op.end - op.start;
      if (len < current.nodeValue.length) current.splitText(len);
      const span = doc.createElement('span');
      span.className = SENTENCE_CLASS;
      span.setAttribute('data-sidx', String(op.sidx));
      const parent = current.parentNode;
      if (!parent) continue;
      parent.insertBefore(span, current);
      span.appendChild(current);
    }
  });
  return ranges.length;
}

export function unwrapSentences(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('.' + SENTENCE_CLASS).forEach(span => {
    const parent = span.parentNode;
    if (!parent) return;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
    try { parent.normalize(); } catch (e) {}
  });
}

export class EpubFocusController {
  constructor(opts = {}) {
    this.getView = opts.getView || (() => null);
    this.getLang = opts.getLang || (() => 'en');
    this.onStateChange = opts.onStateChange || (() => {});
    this.onSentenceActive = opts.onSentenceActive || (() => {});
    this.onBlockActive = opts.onBlockActive || (() => {});
    this.onAction = opts.onAction || (() => {});
    this.active = false;
    this.style = 'dim';
    this.sentenceMode = false;
    this.doc = null;
    this.blocks = [];
    this.blockIndex = -1;
    this.sentenceIndex = -1;
    this._onClick = (e) => this._handleDocClick(e);
    this._onKey = (e) => {
      if (this.handleKeydown(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
  }

  attachDoc(doc) {
    if (this.doc === doc) {
      if (this.active) this._applyToDoc();
      return;
    }
    this.detachDoc();
    this.doc = doc || null;
    if (!doc) return;
    try {
      doc.addEventListener('click', this._onClick);
      doc.addEventListener('keydown', this._onKey);
    } catch (e) {}
    if (this.active) this._applyToDoc();
  }

  detachDoc() {
    if (!this.doc) return;
    try {
      this.doc.removeEventListener('click', this._onClick);
      this.doc.removeEventListener('keydown', this._onKey);
    } catch (e) {}
    this._clearDoc();
    this.doc = null;
    this.blocks = [];
    this.blockIndex = -1;
    this.sentenceIndex = -1;
  }

  setEnabled(on) {
    const next = Boolean(on);
    if (this.active === next) return;
    this.active = next;
    if (this.active) {
      if (!this.doc) {
        const view = this.getView();
        const contents = view && view.renderer && typeof view.renderer.getContents === 'function' ? view.renderer.getContents() : [];
        if (contents[0] && contents[0].doc) this.doc = contents[0].doc;
      }
      this.blockIndex = -1;
      this.sentenceIndex = -1;
      this._applyToDoc();
    } else {
      this.sentenceMode = false;
      this._clearDoc();
      this._emitState();
    }
  }

  setStyle(style) {
    this.style = style === 'highlight' ? 'highlight' : 'dim';
    this._applyStyleClasses();
    this._emitState();
  }

  setSentenceMode(on) {
    const next = Boolean(on);
    if (!this.active || !this.doc) return;
    if (this.sentenceMode === next) return;
    const block = this.blocks[this.blockIndex];
    if (block && !next) unwrapSentences(block);
    this.sentenceMode = next;
    if (this.doc.documentElement) this.doc.documentElement.classList.toggle('epub-focus-sentence-mode', next);
    if (next && block) {
      wrapSentences(block, this.getLang());
      this.sentenceIndex = 0;
      this.activateSentence(0, { scroll: false });
    } else {
      this.sentenceIndex = -1;
      this.onSentenceActive(null);
    }
    this._emitState();
  }

  activateBlock(index, opts = {}) {
    if (!this.active || !this.doc || !this.blocks.length) return;
    const { scroll = true } = opts;
    const idx = Math.max(0, Math.min(this.blocks.length - 1, Number(index) || 0));
    const prev = this.blocks[this.blockIndex];
    if (prev && this.blockIndex !== idx) {
      prev.classList.remove(FOCUS_ACTIVE_CLASS);
      if (this.sentenceMode) unwrapSentences(prev);
    }
    this.blockIndex = idx;
    const block = this.blocks[idx];
    if (!block) return;
    block.classList.add(FOCUS_ACTIVE_CLASS);
    if (this.sentenceMode) {
      wrapSentences(block, this.getLang());
      this.sentenceIndex = 0;
      this.activateSentence(0, { scroll: false });
    } else {
      this.sentenceIndex = -1;
      this.onSentenceActive(null);
    }
    if (scroll) this._scrollTo(block);
    this.onBlockActive({ index: idx, block, total: this.blocks.length });
    this._emitState();
  }

  activateSentence(sidx, opts = {}) {
    const block = this.blocks[this.blockIndex];
    if (!block || !this.sentenceMode) return;
    const spans = Array.from(block.querySelectorAll('.' + SENTENCE_CLASS));
    const ids = Array.from(new Set(spans.map(s => Number(s.getAttribute('data-sidx')) || 0))).sort((a, b) => a - b);
    if (!ids.length) {
      this.sentenceIndex = -1;
      this.onSentenceActive(null);
      return;
    }
    const pos = Math.max(0, Math.min(ids.length - 1, Number(sidx) || 0));
    const activeId = ids[pos];
    spans.forEach(s => s.classList.toggle(SENTENCE_ACTIVE_CLASS, Number(s.getAttribute('data-sidx')) === activeId));
    this.sentenceIndex = pos;
    const activeSpans = spans.filter(s => Number(s.getAttribute('data-sidx')) === activeId);
    const text = activeSpans.map(s => s.textContent).join('').replace(/\s+/g, ' ').trim();
    if (opts.scroll !== false && activeSpans[0]) this._scrollTo(activeSpans[0]);
    this.onSentenceActive({ index: pos, total: ids.length, text, block, spans: activeSpans });
    this._emitState();
  }

  next() {
    if (!this.active || !this.blocks.length) return;
    if (this.sentenceMode) { this.nextSentence(); return; }
    if (this.blockIndex < this.blocks.length - 1) this.activateBlock(this.blockIndex + 1);
  }

  prev() {
    if (!this.active || !this.blocks.length) return;
    if (this.sentenceMode) { this.prevSentence(); return; }
    if (this.blockIndex > 0) this.activateBlock(this.blockIndex - 1);
  }

  nextSentence() {
    const block = this.blocks[this.blockIndex];
    if (!block) return;
    const count = this._sentenceCount(block);
    if (count > 0 && this.sentenceIndex < count - 1) {
      this.activateSentence(this.sentenceIndex + 1);
      return;
    }
    if (this.blockIndex < this.blocks.length - 1) this.activateBlock(this.blockIndex + 1);
  }

  prevSentence() {
    const block = this.blocks[this.blockIndex];
    if (!block) return;
    const count = this._sentenceCount(block);
    if (count > 0 && this.sentenceIndex > 0) {
      this.activateSentence(this.sentenceIndex - 1);
      return;
    }
    if (this.blockIndex > 0) {
      this.activateBlock(this.blockIndex - 1);
      const prevBlock = this.blocks[this.blockIndex];
      const prevCount = this._sentenceCount(prevBlock);
      if (prevCount > 0) this.activateSentence(prevCount - 1);
    }
  }

  getActiveTarget() {
    const block = this.blocks[this.blockIndex] || null;
    if (!block) return null;
    if (this.sentenceMode) {
      const spans = Array.from(block.querySelectorAll('.' + SENTENCE_CLASS + '.' + SENTENCE_ACTIVE_CLASS));
      const text = spans.map(s => s.textContent).join('').replace(/\s+/g, ' ').trim();
      return { type: 'sentence', block, spans, text, index: this.blockIndex };
    }
    return { type: 'block', block, spans: [], text: String(block.textContent || '').replace(/\s+/g, ' ').trim(), index: this.blockIndex };
  }

  handleKeydown(e) {
    if (!this.active || !e) return false;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return false;
    const key = e.key;
    if (key === 'ArrowDown' || key === 'j') { this.next(); return true; }
    if (key === 'ArrowUp' || key === 'k') { this.prev(); return true; }
    if (key === '3') { this.setSentenceMode(!this.sentenceMode); return true; }
    if (key === 'Escape') {
      if (this.sentenceMode) this.setSentenceMode(false);
      else this.setEnabled(false);
      return true;
    }
    if (key === '1') { this.onAction('highlight', this.getActiveTarget()); return true; }
    if (key === '2') { this.onAction('note', this.getActiveTarget()); return true; }
    if (key === ' ') { this.onAction('menu', this.getActiveTarget()); return true; }
    return false;
  }

  _sentenceCount(block) {
    if (!block) return 0;
    return new Set(Array.from(block.querySelectorAll('.' + SENTENCE_CLASS)).map(s => s.getAttribute('data-sidx'))).size;
  }

  _applyToDoc() {
    const doc = this.doc;
    if (!doc || !doc.documentElement) return;
    doc.documentElement.classList.add('epub-focus-on');
    this._applyStyleClasses();
    doc.documentElement.classList.toggle('epub-focus-sentence-mode', this.sentenceMode);
    this.blocks = collectFocusBlocks(doc);
    this.blocks.forEach((el, i) => {
      el.classList.add(FOCUS_BLOCK_CLASS);
      el.setAttribute('data-epub-block', String(i));
    });
    if (!this.blocks.length) {
      this.blockIndex = -1;
      this.sentenceIndex = -1;
      this.onSentenceActive(null);
      this._emitState();
      return;
    }
    const target = this.blockIndex >= 0 && this.blockIndex < this.blocks.length ? this.blockIndex : 0;
    this.blockIndex = -1;
    this.activateBlock(target, { scroll: false });
  }

  _applyStyleClasses() {
    const root = this.doc && this.doc.documentElement;
    if (!root) return;
    root.classList.toggle('epub-focus-dim', this.style === 'dim');
    root.classList.toggle('epub-focus-highlight', this.style === 'highlight');
  }

  _clearDoc() {
    const doc = this.doc;
    if (!doc) return;
    const root = doc.documentElement;
    if (root) root.classList.remove('epub-focus-on', 'epub-focus-dim', 'epub-focus-highlight', 'epub-focus-sentence-mode');
    try { unwrapSentences(doc); } catch (e) {}
    try {
      doc.querySelectorAll('.' + FOCUS_BLOCK_CLASS).forEach(el => {
        el.classList.remove(FOCUS_BLOCK_CLASS, FOCUS_ACTIVE_CLASS);
        el.removeAttribute('data-epub-block');
      });
    } catch (e) {}
    this.blocks = [];
    this.blockIndex = -1;
    this.sentenceIndex = -1;
    this.onSentenceActive(null);
  }

  _scrollTo(el) {
    const view = this.getView();
    try {
      if (view && view.renderer && typeof view.renderer.scrollToAnchor === 'function') {
        Promise.resolve(view.renderer.scrollToAnchor(el)).catch(() => {});
        return;
      }
    } catch (e) {}
    try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
  }

  _handleDocClick(e) {
    if (!this.active || !this.doc) return;
    try {
      const win = this.doc.defaultView;
      const sel = win && win.getSelection ? win.getSelection() : null;
      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    } catch (err) {}
    const raw = e && e.target;
    const target = raw && raw.closest ? raw : null;
    if (!target) return;
    if (target.closest('a[href]')) return;
    if (target.closest('.epub-unknown-word')) return;
    const sentEl = target.closest('.' + SENTENCE_CLASS);
    if (this.sentenceMode && sentEl) {
      const block = sentEl.closest('.' + FOCUS_BLOCK_CLASS);
      const bIdx = block ? this.blocks.indexOf(block) : -1;
      if (bIdx >= 0 && bIdx !== this.blockIndex) this.activateBlock(bIdx, { scroll: false });
      const currentBlock = this.blocks[this.blockIndex];
      if (!currentBlock) return;
      const sidx = Number(sentEl.getAttribute('data-sidx')) || 0;
      const ids = Array.from(new Set(Array.from(currentBlock.querySelectorAll('.' + SENTENCE_CLASS)).map(s => Number(s.getAttribute('data-sidx')) || 0))).sort((a, b) => a - b);
      const pos = ids.indexOf(sidx);
      if (pos >= 0) this.activateSentence(pos, { scroll: false });
      return;
    }
    const blockEl = target.closest('.' + FOCUS_BLOCK_CLASS);
    if (!blockEl) return;
    const idx = this.blocks.indexOf(blockEl);
    if (idx < 0) return;
    if (idx !== this.blockIndex) {
      this.activateBlock(idx, { scroll: false });
      return;
    }
    this.onAction('menu', this.getActiveTarget());
  }

  _emitState() {
    this.onStateChange({
      active: this.active,
      style: this.style,
      sentenceMode: this.sentenceMode,
      blockIndex: this.blockIndex,
      blockCount: this.blocks.length,
      sentenceIndex: this.sentenceIndex
    });
  }
}
