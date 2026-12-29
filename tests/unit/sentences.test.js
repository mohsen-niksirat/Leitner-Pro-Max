const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(file, names, extra = {}) {
  let code = fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
  // Strip ES Module syntax so the code runs in vm context (Node CJS environment)
  code = code.replace(/^\s*export\s+(default\s+)?/gm, '');
  code = code.replace(/^\s*import\s+.*?from\s+['"][^'"]+['"]\s*;?\s*$/gm, '');
  const context = { console, Math, Date, Promise, Set, Map, Number, String, Array, Object, RegExp, ...extra };
  vm.createContext(context);
  vm.runInContext(`${code}\nthis.__exports={${names.map(n => `${n}: typeof ${n} !== 'undefined' ? ${n} : undefined`).join(',')}}`, context, { filename: file });
  return context.__exports;
}

const NAMES = ['splitSentenceRanges', 'splitSentences', 'sentenceForRange', 'toCloze', 'normalizeCardWord', 'extractSentenceWords', 'findUnknownWords', 'escapeRegExp'];
const same = (actual, expected, message) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), message);

{
  const s = load('js/reading/sentences.js', NAMES);

  same(s.splitSentences('Chapter One begins here. This is the second sentence! Is it?'), ['Chapter One begins here.', 'This is the second sentence!', 'Is it?']);
  same(s.splitSentences('Dr. Smith went home. He slept.'), ['Dr. Smith went home.', 'He slept.']);
  same(s.splitSentences('   '), []);
  assert.equal(s.splitSentences('').length, 0);

  const ranges = s.splitSentenceRanges('Hi there. Bye.');
  same(ranges, [{ start: 0, end: 9, text: 'Hi there.' }, { start: 10, end: 14, text: 'Bye.' }]);

  assert.equal(s.sentenceForRange('One. Two three. Four.', 6, 9), 'Two three.');
  assert.equal(s.sentenceForRange('Only one sentence here', 3, 6), 'Only one sentence here');

  assert.equal(s.toCloze('This is the second sentence.', 'second'), 'This is the _____ sentence.');
  assert.equal(s.toCloze('This is the second sentence.', 'Second'), 'This is the _____ sentence.');
  assert.equal(s.toCloze('He walked home slowly.', 'walk'), 'He _____ home slowly.');
  assert.equal(s.toCloze('No match here.', 'zebra'), 'No match here.');
  assert.equal(s.toCloze('', 'word'), '');
  assert.equal(s.toCloze('Keep as is.', ''), 'Keep as is.');

  assert.equal(s.normalizeCardWord('  "Resilient,"  '), 'Resilient');
  assert.equal(s.normalizeCardWord("don't!"), "don't");
  assert.equal(s.normalizeCardWord(''), '');

  same(s.extractSentenceWords("Don't stop—it's fine."), ["Don't", 'stop', "it's", 'fine']);
  same(s.findUnknownWords('This is a resilient traveller.', (w) => ['this', 'is', 'a'].includes(w)), ['resilient', 'traveller']);
  assert.equal(s.escapeRegExp('a.b*c?'), 'a\\.b\\*c\\?');
}

{
  // Fallback path without Intl.Segmenter (regex + abbreviation merge)
  const fb = load('js/reading/sentences.js', NAMES, { Intl: undefined });
  same(fb.splitSentences('Hello world. Second one! Third?'), ['Hello world.', 'Second one!', 'Third?']);
  same(fb.splitSentences('Dr. Smith went home. He slept.'), ['Dr. Smith went home.', 'He slept.']);
  same(fb.splitSentences('She said "Go." Then she left.'), ['She said "Go."', 'Then she left.']);
}

console.log('sentence unit tests: split/cloze/words passed');
