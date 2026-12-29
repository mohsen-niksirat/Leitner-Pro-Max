const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(file, names, extra = {}) {
  let code = fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
  // Strip ES Module syntax so the code runs in vm context (Node CJS environment)
  code = code.replace(/^\s*export\s+(default\s+)?/gm, '');
  code = code.replace(/^\s*import\s+.*?from\s+['"][^'"]+['"]\s*;?\s*$/gm, '');
  const context = { console, Math, Date, Promise, Set, Map, Number, String, Array, Object, ...extra };
  vm.createContext(context);
  vm.runInContext(`${code}\nthis.__exports={${names.map(n => `${n}: typeof ${n} !== 'undefined' ? ${n} : undefined`).join(',')}}`, context, { filename: file });
  return context.__exports;
}

// Cross-realm values (vm context) cannot use deepStrictEqual directly; compare via JSON.
const same = (actual, expected, message) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), message);

{
  const { EPUB_SUPPORTED_EXTS, epubFileExt, isSupportedEpubFile, sanitizeEpubHtml, normalizeLangMap, extractEpubMeta } = load('js/reading/epub-engine.js', ['EPUB_SUPPORTED_EXTS', 'epubFileExt', 'isSupportedEpubFile', 'sanitizeEpubHtml', 'normalizeLangMap', 'extractEpubMeta']);

  same(EPUB_SUPPORTED_EXTS, ['epub', 'mobi', 'azw', 'azw3', 'fb2', 'fbz', 'cbz']);
  assert.equal(epubFileExt('My Book.Final.EPUB'), 'epub');
  assert.equal(epubFileExt('noext'), '');
  assert.equal(isSupportedEpubFile('novel.epub'), true);
  assert.equal(isSupportedEpubFile('book.azw3'), true);
  assert.equal(isSupportedEpubFile('paper.pdf'), false);
  assert.equal(isSupportedEpubFile('noext'), false);

  const dirty = '<p onclick="steal()">Hello <b>world</b></p><script>alert(1)</script><a href="javascript:alert(1)">x</a><iframe src="https://evil"></iframe><img src="cover.jpg" onerror="x()">';
  const clean = sanitizeEpubHtml(dirty);
  assert.ok(!/<script/i.test(clean), 'script tag removed');
  assert.ok(!/<iframe/i.test(clean), 'iframe removed');
  assert.ok(!/\sonclick=/i.test(clean), 'onclick removed');
  assert.ok(!/\sonerror=/i.test(clean), 'onerror removed');
  assert.ok(!/javascript:/i.test(clean), 'javascript url neutralized');
  assert.ok(clean.includes('Hello <b>world</b>'), 'safe markup kept');
  assert.ok(clean.includes('src="cover.jpg"'), 'safe attributes kept');
  assert.equal(sanitizeEpubHtml(''), '');
  assert.equal(sanitizeEpubHtml(null), null);

  assert.equal(normalizeLangMap('Persian', 'x'), 'Persian');
  assert.equal(normalizeLangMap({ fa: 'فارسی' }, 'x'), 'فارسی');
  assert.equal(normalizeLangMap(['en'], 'x'), 'en');
  assert.equal(normalizeLangMap(null, 'fallback'), 'fallback');

  const meta = extractEpubMeta({ metadata: { title: { en: 'Deep Work' }, author: [{ name: 'Cal Newport' }, 'Second Author'], language: ['en'] } }, 'file');
  assert.equal(meta.title, 'Deep Work');
  assert.equal(meta.author, 'Cal Newport، Second Author');
  assert.equal(meta.language, 'en');
  const fallbackMeta = extractEpubMeta({}, 'My File');
  assert.equal(fallbackMeta.title, 'My File');
  assert.equal(fallbackMeta.author, '');
}

{
  const { EPUB_SHELF_KEY, EPUB_PREFS_KEY, epubKeys, defaultEpubPrefs, normalizeEpubPrefs } = load('js/reading/epub-store.js', ['EPUB_SHELF_KEY', 'EPUB_PREFS_KEY', 'epubKeys', 'defaultEpubPrefs', 'normalizeEpubPrefs']);

  assert.equal(EPUB_SHELF_KEY, 'epub_shelf');
  assert.equal(EPUB_PREFS_KEY, 'epub_prefs');
  same(epubKeys('abc'), { file: 'epub_file_abc', cover: 'epub_cover_abc', progress: 'epub_progress_abc', notes: 'epub_notes_abc' });
  same(defaultEpubPrefs(), { fontSize: 100, lineHeight: 1.8, flow: 'paginated', unknownWords: false });
  same(normalizeEpubPrefs({ fontSize: 999, lineHeight: 0, flow: 'weird' }), { fontSize: 160, lineHeight: 1.4, flow: 'paginated', unknownWords: false });
  same(normalizeEpubPrefs({ fontSize: '120', lineHeight: '2', flow: 'scrolled' }), { fontSize: 120, lineHeight: 2, flow: 'scrolled', unknownWords: false });
  same(normalizeEpubPrefs({ unknownWords: true }), { fontSize: 100, lineHeight: 1.8, flow: 'paginated', unknownWords: true });
  same(normalizeEpubPrefs(null), { fontSize: 100, lineHeight: 1.8, flow: 'paginated', unknownWords: false });
}

{
  const sentences = load('js/reading/sentences.js', ['extractSentenceWords']);
  const { computeSectionVocab, UNKNOWN_WORD_CLASS } = load('js/reading/epub-vocab.js', ['computeSectionVocab', 'UNKNOWN_WORD_CLASS'], { extractSentenceWords: sentences.extractSentenceWords });

  assert.equal(UNKNOWN_WORD_CLASS, 'epub-unknown-word');
  const fakeDoc = {
    body: {},
    createTreeWalker() {
      const nodes = [
        { nodeValue: 'This is a resilient traveller and a resilient friend.', parentElement: null },
        { nodeValue: 'ignored script content here', parentElement: { closest: () => ({}) } }
      ];
      let i = -1;
      return { nextNode() { i++; return i < nodes.length ? nodes[i] : null; } };
    }
  };
  const stats = computeSectionVocab(fakeDoc, (w) => ['this', 'is', 'a', 'and'].includes(w));
  assert.equal(stats.totalWords, 9);
  assert.equal(stats.uniqueWords, 7);
  assert.equal(stats.knownCount, 4);
  same(stats.unknownWords, [{ word: 'resilient', count: 2 }, { word: 'friend', count: 1 }, { word: 'traveller', count: 1 }]);
  same(computeSectionVocab(null, () => false), { totalWords: 0, uniqueWords: 0, knownCount: 0, unknownWords: [] });
}

console.log('epub unit tests: engine + store + vocab passed');
