// @ts-check
// EPUB reader: phase 1 (import → shelf → read → TOC → progress) and phase 2 (focus mode, sentence split, add to Leitner, highlights/notes, search)
const { test, expect } = require('@playwright/test');
const path = require('node:path');

const FIXTURE = path.join(__dirname, 'fixtures', 'sample.epub');

async function openEpubTab(page) {
  await page.evaluate(() => {
    const btn = document.querySelector('[data-tab="epubreader"]');
    if (btn) btn.click();
  });
  await expect(page.locator('#epubAddBtn')).toBeVisible();
}

async function readIdbKey(page, key) {
  return page.evaluate((k) => new Promise((resolve) => {
    try {
      const req = indexedDB.open('leitnerDB', 1);
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('data')) return resolve(null);
        const tx = db.transaction('data', 'readonly');
        const g = tx.objectStore('data').get(k);
        g.onsuccess = () => resolve(g.result ?? null);
        g.onerror = () => resolve(null);
      };
    } catch (e) {
      resolve(null);
    }
  }), key);
}

function currentBookText(page) {
  return page.evaluate(() => {
    const v = document.querySelector('foliate-view#epubView');
    const c = v && v.renderer && v.renderer.getContents && v.renderer.getContents()[0];
    return c && c.doc && c.doc.body ? c.doc.body.textContent : '';
  });
}

function selectParagraph(page, needle) {
  return page.evaluate((text) => {
    const v = document.querySelector('foliate-view#epubView');
    const doc = v.renderer.getContents()[0].doc;
    const p = [...doc.querySelectorAll('p')].find(el => el.textContent.includes(text));
    if (!p) return false;
    const range = doc.createRange();
    range.selectNodeContents(p);
    const sel = doc.defaultView.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    doc.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    return true;
  }, needle);
}

test.describe('EPUB reader', () => {
  test('import, shelf, read, sanitize, TOC, font size and persistence', async ({ page }) => {
    test.setTimeout(180000);
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    await page.goto('/');
    await expect(page.locator('#hamBtn')).toBeVisible();
    await openEpubTab(page);
    await expect(page.locator('.epub-shelf-empty')).toBeVisible();

    await page.setInputFiles('#epubFileInput', FIXTURE);
    const card = page.locator('.epub-book-card');
    await expect(card).toHaveCount(1, { timeout: 20000 });
    await expect(card.locator('.epub-book-title')).toHaveText('Sample EPUB for Leitner');
    await expect(card.locator('.epub-book-author')).toHaveText('Test Author');

    await card.click();
    await expect(page.locator('foliate-view#epubView')).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => currentBookText(page), { timeout: 30000 }).toContain('Chapter One begins here');

    const sanitized = await page.evaluate(() => {
      const v = document.querySelector('foliate-view#epubView');
      const doc = v.renderer.getContents()[0].doc;
      const p = [...doc.querySelectorAll('p')].find(el => el.textContent.includes('third paragraph'));
      let iframePwned = false;
      try { iframePwned = Boolean(doc.defaultView.__epubPwned); } catch (e) { iframePwned = true; }
      return {
        pwned: Boolean(window.__epubPwned),
        scripts: doc.querySelectorAll('script').length,
        hasOnclick: p ? p.hasAttribute('onclick') : true,
        thirdParagraphVisible: Boolean(p),
        iframePwned
      };
    });
    expect(sanitized).toEqual({ pwned: false, scripts: 0, hasOnclick: false, thirdParagraphVisible: true, iframePwned: false });

    const shelf = await readIdbKey(page, 'epub_shelf');
    expect(Array.isArray(shelf)).toBe(true);
    expect(shelf[0].title).toBe('Sample EPUB for Leitner');
    const bookId = shelf[0].id;
    await expect.poll(async () => {
      const prog = await readIdbKey(page, `epub_progress_${bookId}`);
      return prog && typeof prog.fraction === 'number' ? prog.fraction : -1;
    }, { timeout: 10000 }).toBeGreaterThanOrEqual(0);
    const progress = await readIdbKey(page, `epub_progress_${bookId}`);
    expect(progress.cfi).toBeTruthy();

    await page.click('#epubTocBtn');
    await expect(page.locator('#epubTocDrawer')).toHaveClass(/open/);
    await expect(page.locator('.epub-toc-link')).toHaveCount(2);
    await page.locator('.epub-toc-link', { hasText: 'Chapter Two' }).click();
    await expect.poll(async () => currentBookText(page), { timeout: 30000 }).toContain('Chapter Two begins here');
    await expect(page.locator('#epubTocDrawer')).not.toHaveClass(/open/);

    const fontSize = () => page.evaluate(() => {
      const v = document.querySelector('foliate-view#epubView');
      const doc = v.renderer.getContents()[0].doc;
      return parseFloat(doc.defaultView.getComputedStyle(doc.documentElement).fontSize);
    });
    const before = await fontSize();
    await page.click('#epubFontIncBtn');
    await expect.poll(fontSize, { timeout: 5000 }).toBeGreaterThan(before);

    await page.click('#epubBackBtn');
    await expect(page.locator('.epub-book-card')).toHaveCount(1);
    await page.reload();
    await expect(page.locator('#hamBtn')).toBeVisible();
    await openEpubTab(page);
    await expect(page.locator('.epub-book-card')).toHaveCount(1);
    await expect(page.locator('.epub-book-title')).toHaveText('Sample EPUB for Leitner');

    const errToasts = await page.locator('#toasts .toast-error').count();
    expect(errToasts).toBe(0);
    expect(pageErrors).toEqual([]);
  });

  test('focus mode, sentence split, add to Leitner, highlight/note and search', async ({ page }) => {
    test.setTimeout(180000);
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost') || url.startsWith('blob:') || url.startsWith('data:')) return route.continue();
      return route.abort();
    });

    await page.goto('/');
    await expect(page.locator('#hamBtn')).toBeVisible();
    await openEpubTab(page);
    await page.setInputFiles('#epubFileInput', FIXTURE);
    const card = page.locator('.epub-book-card');
    await expect(card).toHaveCount(1, { timeout: 20000 });
    await card.click();
    await expect.poll(async () => currentBookText(page), { timeout: 30000 }).toContain('Chapter One begins here');

    // ── Focus mode: first block becomes active ──
    await page.click('#epubFocusBtn');
    await expect(page.locator('#epubFocusBar')).toBeVisible();
    const activeBlockText = () => page.evaluate(() => {
      const v = document.querySelector('foliate-view#epubView');
      const doc = v.renderer.getContents()[0].doc;
      const active = doc.querySelector('.epub-focus-block.is-active');
      return active ? active.textContent.replace(/\s+/g, ' ').trim() : '';
    });
    await expect.poll(async () => page.evaluate(() => {
      const v = document.querySelector('foliate-view#epubView');
      const doc = v.renderer.getContents()[0].doc;
      return doc.documentElement.classList.contains('epub-focus-on');
    })).toBe(true);
    await expect.poll(activeBlockText).toContain('Chapter One begins here. This is the second sentence of the first paragraph.');

    await page.keyboard.press('ArrowDown');
    await expect.poll(activeBlockText).toContain('second paragraph of chapter one');
    await page.keyboard.press('ArrowUp');
    await expect.poll(activeBlockText).toContain('Chapter One begins here');

    // ── Sentence split (key 3) ──
    await page.keyboard.press('3');
    await expect(page.locator('#epubSentenceToggle')).toHaveClass(/active/);
    const sentenceState = () => page.evaluate(() => {
      const v = document.querySelector('foliate-view#epubView');
      const doc = v.renderer.getContents()[0].doc;
      const spans = [...doc.querySelectorAll('.epub-focus-sentence')];
      const ids = new Set(spans.map(s => s.getAttribute('data-sidx')));
      const active = spans.filter(s => s.classList.contains('is-active')).map(s => s.textContent).join('').replace(/\s+/g, ' ').trim();
      return { sentences: ids.size, active };
    });
    await expect.poll(sentenceState).toEqual({ sentences: 3, active: 'Chapter One begins here.' });
    await page.keyboard.press('ArrowDown');
    await expect.poll(sentenceState).toEqual({ sentences: 3, active: 'This is the second sentence of the first paragraph.' });
    await expect(page.locator('#epubSentenceBar')).toBeVisible();

    // ── Add word to Leitner with sentence context + cloze ──
    await page.click('[data-epub-sentence-action="add"]');
    await expect(page.locator('#epubAddModal')).toBeVisible();
    await page.fill('#epubCardWord', 'second');
    await page.fill('#epubCardTrans', 'دوم');
    await page.click('#epubCardAdd');
    await expect(page.locator('#epubAddModal')).toHaveCount(0);
    const words = await page.evaluate(() => (window.S.words || []).map(w => ({ word: w.word, translation: w.translation, context: w.context, source: w.source, tags: w.tags })));
    expect(words.length).toBe(1);
    expect(words[0].word).toBe('second');
    expect(words[0].translation).toBe('دوم');
    expect(words[0].context).toBe('This is the _____ sentence of the first paragraph.');
    expect(words[0].source).toContain('EPUB: Sample EPUB for Leitner');
    expect(words[0].tags).toContain('کتاب');

    // ── Highlight via selection toolbar ──
    expect(await selectParagraph(page, 'third paragraph')).toBe(true);
    await expect(page.locator('#epubSelToolbar')).toHaveClass(/visible/, { timeout: 5000 });
    await page.click('[data-epub-sel="highlight"]');
    const shelf = await readIdbKey(page, 'epub_shelf');
    const bookId = shelf[0].id;
    await expect.poll(async () => {
      const notes = await readIdbKey(page, `epub_notes_${bookId}`);
      return Array.isArray(notes) ? notes.length : 0;
    }, { timeout: 10000 }).toBe(1);
    const notesAfterHighlight = await readIdbKey(page, `epub_notes_${bookId}`);
    expect(notesAfterHighlight[0].text).toContain('third paragraph');
    expect(notesAfterHighlight[0].cfi).toBeTruthy();

    // ── Note via selection toolbar ──
    expect(await selectParagraph(page, 'third paragraph')).toBe(true);
    await expect(page.locator('#epubSelToolbar')).toHaveClass(/visible/, { timeout: 5000 });
    await page.click('[data-epub-sel="note"]');
    await expect(page.locator('#epubNoteModal')).toBeVisible();
    await page.fill('#epubNoteText', 'یادداشت تست');
    await page.click('#epubNoteSave');
    await expect(page.locator('#epubNoteModal')).toHaveCount(0);
    await expect.poll(async () => {
      const notes = await readIdbKey(page, `epub_notes_${bookId}`);
      return Array.isArray(notes) ? notes.length : 0;
    }, { timeout: 10000 }).toBe(2);
    const notesAfterNote = await readIdbKey(page, `epub_notes_${bookId}`);
    expect(notesAfterNote.some(n => n.note === 'یادداشت تست')).toBe(true);

    // ── Notes list modal ──
    await page.click('#epubNotesBtn');
    await expect(page.locator('#epubNotesModal')).toBeVisible();
    await expect(page.locator('.epub-note-item')).toHaveCount(2);
    await page.click('#epubNotesClose');
    await expect(page.locator('#epubNotesModal')).toHaveCount(0);

    // ── Search in book ──
    await page.click('#epubSearchBtn');
    await expect(page.locator('#epubSearchRow')).toBeVisible();
    await page.fill('#epubSearchInput', 'traveller');
    await page.press('#epubSearchInput', 'Enter');
    await expect(page.locator('.epub-search-item').first()).toBeVisible({ timeout: 15000 });
    await page.locator('.epub-search-item').first().click();
    await page.click('#epubSearchClose');
    await expect(page.locator('#epubSearchRow')).toBeHidden();

    // ── Escape exits sentence mode, then focus mode ──
    await page.keyboard.press('Escape');
    await expect(page.locator('#epubSentenceToggle')).not.toHaveClass(/active/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#epubFocusBar')).toBeHidden();
    await expect.poll(async () => page.evaluate(() => {
      const v = document.querySelector('foliate-view#epubView');
      const doc = v.renderer.getContents()[0].doc;
      return doc.documentElement.classList.contains('epub-focus-on');
    })).toBe(false);

    const errToasts = await page.locator('#toasts .toast-error').count();
    expect(errToasts).toBe(0);
    expect(pageErrors).toEqual([]);
  });

  test('unknown words, chapter vocab modal and ask AI', async ({ page }) => {
    test.setTimeout(180000);
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost') || url.startsWith('blob:') || url.startsWith('data:')) return route.continue();
      return route.abort();
    });

    await page.goto('/');
    await expect(page.locator('#hamBtn')).toBeVisible();
    await openEpubTab(page);
    await page.setInputFiles('#epubFileInput', FIXTURE);
    const card = page.locator('.epub-book-card');
    await expect(card).toHaveCount(1, { timeout: 20000 });
    await card.click();
    await expect.poll(async () => currentBookText(page), { timeout: 30000 }).toContain('Chapter One begins here');

    // toggle unknown-word highlighting
    await page.click('#epubUnknownBtn');
    await expect(page.locator('#epubUnknownBtn')).toHaveClass(/active/);
    const unknownWords = () => page.evaluate(() => {
      const v = document.querySelector('foliate-view#epubView');
      const doc = v.renderer.getContents()[0].doc;
      return [...doc.querySelectorAll('.epub-unknown-word')].map(s => s.getAttribute('data-word'));
    });
    await expect.poll(unknownWords, { timeout: 10000 }).toContain('traveller');

    // clicking an unknown word opens the add modal with word + sentence context
    await page.evaluate(() => {
      const v = document.querySelector('foliate-view#epubView');
      const doc = v.renderer.getContents()[0].doc;
      const el = [...doc.querySelectorAll('.epub-unknown-word')].find(s => s.getAttribute('data-word') === 'traveller');
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await expect(page.locator('#epubAddModal')).toBeVisible();
    await expect(page.locator('#epubCardWord')).toHaveValue('traveller');
    expect(await page.locator('#epubCardContext').inputValue()).toContain('curious traveller who collects rare words');
    await page.click('#epubCardCancel');
    await expect(page.locator('#epubAddModal')).toHaveCount(0);

    // chapter vocabulary modal adds selected unknown words to Leitner
    await page.click('#epubVocabBtn');
    await expect(page.locator('#epubVocabModal')).toBeVisible();
    await expect(page.locator('.epub-vocab-stats')).toContainText('ناشناخته');
    await expect(page.locator('[data-vocab-word]').first()).toBeVisible();
    await page.click('#epubVocabAdd');
    await expect(page.locator('#epubVocabModal')).toHaveCount(0);
    const words = await page.evaluate(() => (window.S.words || []).map(w => w.word));
    expect(words).toContain('traveller');
    expect(words).toContain('resilient');
    await expect.poll(unknownWords, { timeout: 10000 }).not.toContain('traveller');

    // Focus mode → Space opens block menu → Ask AI switches to the AI tab and sends the passage
    await page.click('#epubFocusBtn');
    await expect(page.locator('#epubFocusBar')).toBeVisible();
    await page.keyboard.press('Space');
    await expect(page.locator('#epubBlockMenu')).toBeVisible();
    await page.click('[data-epub-block-action="ai"]');
    await expect.poll(async () => page.evaluate(() => window.currentTab), { timeout: 10000 }).toBe('aichat');
    await expect.poll(async () => page.locator('#content').innerText(), { timeout: 15000 }).toContain('Chapter One begins here');

    expect(pageErrors).toEqual([]);
  });

  test('import tab extracts vocabulary from EPUB', async ({ page }) => {
    test.setTimeout(180000);
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    await page.goto('/');
    await expect(page.locator('#hamBtn')).toBeVisible();
    await page.evaluate(() => {
      const btn = document.querySelector('[data-tab="import"]');
      if (btn) btn.click();
    });
    await expect(page.locator('#fileInput')).toHaveCount(1);
    await page.setInputFiles('#fileInput', FIXTURE);
    await expect(page.locator('.text-word').first()).toBeVisible({ timeout: 30000 });
    const wordsText = await page.locator('.text-selectable').innerText();
    expect(wordsText).toContain('resilient');
    expect(wordsText).toContain('traveller');
    expect(pageErrors).toEqual([]);
  });

  test('tracks reading time, shows reading stats and marks a book finished', async ({ page }) => {
    test.setTimeout(180000);
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    await page.goto('/');
    await expect(page.locator('#hamBtn')).toBeVisible();
    await openEpubTab(page);
    await page.setInputFiles('#epubFileInput', FIXTURE);
    const card = page.locator('.epub-book-card');
    await expect(card).toHaveCount(1, { timeout: 20000 });
    const shelf0 = await readIdbKey(page, 'epub_shelf');
    const bookId = shelf0[0].id;

    // open the book → the foreground timer starts ticking
    await card.click();
    await expect(page.locator('foliate-view#epubView')).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => currentBookText(page), { timeout: 30000 }).toContain('Chapter One begins here');
    await expect(page.locator('#epubSessionTime')).toContainText('⏱');
    await page.waitForTimeout(2500);

    // back to the shelf flushes the session into reading_stats
    await page.click('#epubBackBtn');
    await expect(page.locator('#epubAddBtn')).toBeVisible({ timeout: 10000 });
    await expect.poll(async () => {
      const stats = await readIdbKey(page, 'reading_stats');
      return stats && stats.books && stats.books[bookId] ? stats.books[bookId].totalSeconds : -1;
    }, { timeout: 15000 }).toBeGreaterThanOrEqual(1);
    const statsAfter = await readIdbKey(page, 'reading_stats');
    const todayKey = new Date().toISOString().slice(0, 10);
    expect(statsAfter.daily[todayKey]).toBeGreaterThanOrEqual(1);
    expect(statsAfter.books[bookId].title).toBe('Sample EPUB for Leitner');

    // the shelf card shows the accumulated reading time
    await expect(page.locator('.epub-book-card .epub-book-time')).toContainText('⏱', { timeout: 10000 });

    // reading stats modal opens from the shelf
    await page.click('#epubStatsBtn');
    await expect(page.locator('#epubReadingStatsModal')).toBeVisible();
    await expect(page.locator('#epubReadingStatsModal')).toContainText('Sample EPUB for Leitner');
    await expect(page.locator('#epubReadingStatsModal .reading-stats-bar')).toHaveCount(14);
    await page.click('#epubStatsClose');
    await expect(page.locator('#epubReadingStatsModal')).toHaveCount(0);

    // reopen → mark the book as finished → badge + persisted finishedAt
    await page.locator('.epub-book-card').click();
    await expect(page.locator('foliate-view#epubView')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#epubFinishBtn')).toContainText('اتمام');
    await page.click('#epubFinishBtn');
    await expect(page.locator('#epubFinishBtn')).toContainText('تمام‌شده', { timeout: 10000 });
    await expect.poll(async () => {
      const shelf = await readIdbKey(page, 'epub_shelf');
      return shelf && shelf[0] && shelf[0].finishedAt ? 'yes' : 'no';
    }, { timeout: 10000 }).toBe('yes');
    await expect.poll(async () => {
      const stats = await readIdbKey(page, 'reading_stats');
      return Boolean(stats && stats.books && stats.books[bookId] && stats.books[bookId].finishedAt);
    }, { timeout: 10000 }).toBe(true);
    await page.click('#epubBackBtn');
    await expect(page.locator('.epub-book-card .epub-book-finished')).toBeVisible({ timeout: 10000 });

    // statistics tab renders the reading stats card
    await page.evaluate(() => { window.ensureChartJs = async () => {}; });
    await page.evaluate(() => {
      const btn = document.querySelector('[data-tab="stats"]');
      if (btn) btn.click();
    });
    await expect(page.locator('#readingStatsCard')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#readingStatsBody')).toContainText('Sample EPUB for Leitner', { timeout: 15000 });
    await expect(page.locator('#readingStatsBody .reading-stat')).toHaveCount(4);

    expect(pageErrors).toEqual([]);
  });
});

test.describe('EPUB reader — mobile viewport', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('shelf, reader and focus mode work on a phone-sized screen', async ({ page }) => {
    test.setTimeout(180000);
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    await page.goto('/');
    await expect(page.locator('#hamBtn')).toBeVisible();
    await openEpubTab(page);
    await expect(page.locator('#epubAddBtn')).toBeVisible();
    await page.setInputFiles('#epubFileInput', FIXTURE);
    const card = page.locator('.epub-book-card');
    await expect(card).toHaveCount(1, { timeout: 20000 });
    await card.tap();
    await expect(page.locator('foliate-view#epubView')).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => currentBookText(page), { timeout: 30000 }).toContain('Chapter One begins here');
    await expect(page.locator('#epubFocusBtn')).toBeVisible();
    await page.locator('#epubFocusBtn').tap();
    await expect(page.locator('#epubFocusBar')).toBeVisible();
    await page.evaluate(() => {
      const v = document.querySelector('foliate-view#epubView');
      const doc = v.renderer.getContents()[0].doc;
      const p = [...doc.querySelectorAll('p')].find(el => el.textContent.includes('second paragraph'));
      p.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await expect.poll(async () => page.evaluate(() => {
      const v = document.querySelector('foliate-view#epubView');
      const doc = v.renderer.getContents()[0].doc;
      const active = doc.querySelector('.epub-focus-block.is-active');
      return active ? active.textContent.replace(/\s+/g, ' ').trim() : '';
    })).toContain('second paragraph of chapter one');
    expect(pageErrors).toEqual([]);
  });
});
