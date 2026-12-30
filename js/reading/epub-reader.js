// EPUB READER — قفسه کتاب و خواننده کتاب‌های الکترونیکی (EPUB/MOBI/AZW3/FB2/CBZ)
// فاز ۱: قفسه، آپلود، رندر، TOC، پیشرفت | فاز ۲: Focus Mode، جمله‌بندی، هایلایت/یادداشت، افزودن به لایتنر، ترجمه، جستجو
import { esc, errMsg, uid } from '../core/utils.js';
import { toast } from '../ui/toast.js';
import { FREQ_T1 } from '../vocabulary/vocabulary.js';
import { Overlayer } from '../vendor/foliate/overlayer.js';
import { listEpubBooks, upsertEpubBook, saveEpubBookFile, getEpubBookFile, getEpubBookCover, getEpubProgress, saveEpubProgress, touchEpubBook, deleteEpubBook, getEpubNotes, saveEpubNotes, getEpubPrefs, saveEpubPrefs, defaultEpubPrefs } from './epub-store.js';
import { openEpubBook, isSupportedEpubFile, EPUB_ACCEPT, epubFileExt } from './epub-engine.js';
import { splitSentences, sentenceForRange, toCloze, normalizeCardWord, findUnknownWords, escapeRegExp } from './sentences.js';
import { EpubFocusController, buildFocusCss } from './epub-focus.js';
import { wrapUnknownWords, unwrapUnknownWords, computeSectionVocab } from './epub-vocab.js';
import { startReadingTimer, stopReadingTimer, noteReadingActivity, formatReadingClock, getReadingSessionSeconds, getReadingStats, computeReadingSummary, formatReadingDuration, buildReadingSeries, setBookFinished, waitForReadingStats } from '../statistics/reading-stats.js';

const EPUB_COLORS = ['#facc15', '#4ade80', '#60a5fa', '#f472b6'];

let epubSession = null;
let _epubLoadToken = 0;
let _epubPrefsCache = null;
let _epubSaveTimer = null;
let _epubCoverUrls = [];
let _epubOpening = false;
let _epubSearchToken = 0;
let _epubSearchTimer = null;

function revokeEpubCoverUrls() {
  _epubCoverUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (e) {} });
  _epubCoverUrls = [];
}

function cssEscapeId(value) {
  return (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(value)) : String(value).replace(/["\\]/g, '\\$&');
}

// ── Shelf ─────────────────────────────────────

export function renderEpubReader(c) {
  if (!c) return;
  if (epubSession && epubSession.book) {
    renderEpubReaderView(c, epubSession);
    return;
  }
  renderEpubShelf(c);
}

function renderEpubShelf(c) {
  const token = ++_epubLoadToken;
  revokeEpubCoverUrls();
  c.innerHTML = `
    <div class="epub-shelf">
      <div class="epub-hero card">
        <div class="epub-hero-text">
          <h3>📖 کتابخانه EPUB</h3>
          <p>کتاب‌های EPUB، MOBI، AZW3، FB2 و CBZ را اضافه کن و همین‌جا در مرورگر بخوان؛ کتاب‌ها، پیشرفت مطالعه، هایلایت‌ها و یادداشت‌ها فقط روی دستگاه خودت ذخیره می‌شوند.</p>
        </div>
        <div class="epub-hero-actions">
          <button type="button" class="btn btn-ghost" id="epubStatsBtn">📈 آمار مطالعه</button>
          <button type="button" class="btn btn-primary" id="epubAddBtn">＋ افزودن کتاب</button>
          <input type="file" id="epubFileInput" accept="${EPUB_ACCEPT}" multiple style="display:none">
        </div>
      </div>
      <div id="epubShelfList" class="epub-shelf-list"><div class="epub-shelf-empty">در حال بارگذاری قفسه…</div></div>
    </div>`;
  const addBtn = c.querySelector('#epubAddBtn');
  const input = c.querySelector('#epubFileInput');
  if (addBtn && input) addBtn.onclick = () => input.click();
  const statsBtn = c.querySelector('#epubStatsBtn');
  if (statsBtn) statsBtn.onclick = () => openEpubReadingStatsModal();
  if (input) input.onchange = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    for (const file of files) await importEpubFile(file);
  };
  const shelfEl = c.querySelector('.epub-shelf');
  if (shelfEl) {
    shelfEl.addEventListener('dragover', e => { e.preventDefault(); shelfEl.classList.add('dragover'); });
    shelfEl.addEventListener('dragleave', () => shelfEl.classList.remove('dragover'));
    shelfEl.addEventListener('drop', async e => {
      e.preventDefault();
      shelfEl.classList.remove('dragover');
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      for (const file of files) await importEpubFile(file);
    });
  }
  loadEpubShelfInto(c, token);
}

async function loadEpubShelfInto(c, token) {
  const listEl = c.querySelector('#epubShelfList');
  if (!listEl) return;
  const shelf = await listEpubBooks();
  let bookStats = {};
  try {
    await waitForReadingStats();
    bookStats = (await getReadingStats()).books;
  } catch (e) { bookStats = {}; }
  if (token !== _epubLoadToken || !listEl.isConnected) return;
  revokeEpubCoverUrls();
  if (!shelf.length) {
    listEl.innerHTML = '<div class="epub-shelf-empty"><div class="epub-empty-icon">📚</div><p>هنوز کتابی اضافه نکرده‌ای</p><p class="epub-empty-sub">روی «افزودن کتاب» بزن یا فایل EPUB را داخل این بخش رها کن</p></div>';
    return;
  }
  listEl.innerHTML = shelf.map(b => epubBookCardHtml(b, bookStats[b.id])).join('');
  listEl.querySelectorAll('[data-epub-open]').forEach(el => {
    el.onclick = () => openEpubFromShelf(el.dataset.epubOpen);
    el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEpubFromShelf(el.dataset.epubOpen); } };
  });
  listEl.querySelectorAll('[data-epub-delete]').forEach(el => {
    el.onclick = (e) => { e.stopPropagation(); confirmDeleteEpubBook(el.dataset.epubDelete); };
  });
  loadEpubCovers(listEl, shelf);
}

async function loadEpubCovers(listEl, shelf) {
  for (const book of shelf) {
    if (!book.hasCover) continue;
    const coverEl = listEl.querySelector('[data-cover-id="' + cssEscapeId(book.id) + '"]');
    if (!coverEl) continue;
    try {
      const blob = await getEpubBookCover(book.id);
      if (!blob || !coverEl.isConnected) continue;
      const url = URL.createObjectURL(blob);
      _epubCoverUrls.push(url);
      coverEl.innerHTML = '<img src="' + url + '" alt="" loading="lazy">';
    } catch (e) {}
  }
}

function epubBookCardHtml(b, bookStats) {
  const pct = Math.round(Math.max(0, Math.min(1, Number(b.progress) || 0)) * 100);
  const finished = Boolean(b.finishedAt);
  const totalSeconds = bookStats && Number(bookStats.totalSeconds) > 0 ? Number(bookStats.totalSeconds) : 0;
  return '<article class="epub-book-card' + (finished ? ' epub-book-done' : '') + '" data-epub-open="' + esc(b.id) + '" tabindex="0" role="button" aria-label="باز کردن ' + esc(b.title) + '">'
    + '<div class="epub-book-cover" data-cover-id="' + esc(b.id) + '">' + (b.hasCover ? '' : '<span class="epub-book-cover-fallback">📖</span>') + (finished ? '<span class="epub-book-finished">✅ تمام‌شده</span>' : '') + '</div>'
    + '<div class="epub-book-meta">'
    + '<strong class="epub-book-title" title="' + esc(b.title) + '">' + esc(b.title) + '</strong>'
    + '<span class="epub-book-author">' + esc(b.author || 'نویسنده نامشخص') + '</span>'
    + '<div class="epub-book-progress"><div class="epub-book-progress-fill" style="width:' + pct + '%"></div></div>'
    + '<div class="epub-book-foot">'
    + '<span class="epub-book-format">' + esc(String(b.format || 'epub').toUpperCase()) + '</span>'
    + (totalSeconds ? '<span class="epub-book-time" title="زمان مطالعه">⏱ ' + esc(formatReadingDuration(totalSeconds)) + '</span>' : '')
    + '<span class="epub-book-pct">' + pct + '٪</span>'
    + '<button type="button" class="epub-book-del" data-epub-delete="' + esc(b.id) + '" title="حذف کتاب" aria-label="حذف ' + esc(b.title) + '">🗑</button>'
    + '</div></div></article>';
}

async function refreshEpubShelf() {
  const c = document.getElementById('content');
  const listEl = c && c.querySelector('#epubShelfList');
  if (listEl) await loadEpubShelfInto(c, _epubLoadToken);
}

async function importEpubFile(file) {
  if (!file) return;
  if (!isSupportedEpubFile(file.name)) {
    toast('فرمت «' + (epubFileExt(file.name) || 'نامشخص') + '» پشتیبانی نمی‌شود', 'error');
    return;
  }
  toast('در حال پردازش «' + file.name + '»…', 'info');
  try {
    const { title, author, language, cover } = await openEpubBook(file);
    const id = uid();
    const entry = {
      id,
      title,
      author,
      language,
      format: epubFileExt(file.name),
      fileName: file.name,
      size: Number(file.size) || 0,
      addedAt: new Date().toISOString(),
      lastOpenedAt: null,
      progress: 0,
      tocLabel: '',
      hasCover: Boolean(cover)
    };
    await saveEpubBookFile(id, file, cover);
    await upsertEpubBook(entry);
    toast('«' + title + '» به کتابخانه اضافه شد', 'success');
    await refreshEpubShelf();
  } catch (e) {
    toast('خطا در افزودن کتاب: ' + errMsg(e), 'error');
  }
}

async function confirmDeleteEpubBook(id) {
  const entry = (await listEpubBooks()).find(b => b.id === id);
  if (!entry) return;
  if (typeof window.confirm === 'function' && !window.confirm('کتاب «' + entry.title + '» از کتابخانه حذف شود؟')) return;
  try {
    await deleteEpubBook(id);
    toast('کتاب حذف شد', 'success');
    await refreshEpubShelf();
  } catch (e) {
    toast('خطا در حذف کتاب: ' + errMsg(e), 'error');
  }
}

// ── Open / Close ──────────────────────────────

async function openEpubFromShelf(id) {
  if (_epubOpening) return;
  const c = document.getElementById('content');
  if (!c) return;
  const entry = (await listEpubBooks()).find(b => b.id === id);
  if (!entry) { toast('کتاب پیدا نشد', 'error'); return; }
  _epubOpening = true;
  toast('در حال باز کردن «' + entry.title + '»…', 'info');
  try {
    const blob = await getEpubBookFile(id);
    if (!blob) { toast('فایل کتاب در حافظه پیدا نشد', 'error'); return; }
    const fileName = entry.fileName || (entry.title + '.' + (entry.format || 'epub'));
    const file = new File([blob], fileName, { type: blob.type || 'application/epub+zip' });
    const { book, title, author, language } = await openEpubBook(file);
    const saved = await getEpubProgress(id);
    const notes = await getEpubNotes(id);
    if (!_epubPrefsCache) _epubPrefsCache = await getEpubPrefs();
    epubSession = {
      id,
      book,
      title: title || entry.title,
      author: author || entry.author || '',
      lang: language || entry.language || 'en',
      view: null,
      cfi: saved && saved.cfi ? saved.cfi : null,
      fraction: saved && typeof saved.fraction === 'number' ? saved.fraction : 0,
      notes,
      focus: null,
      selection: null,
      activeSentence: null,
      blockMenuTarget: null,
      finishedAt: entry.finishedAt || null
    };
    epubSession.focus = createFocusForSession(epubSession);
    startReadingTimer({
      bookId: id,
      title: epubSession.title,
      author: epubSession.author,
      isPaused: () => Boolean(document.querySelector('.modal-overlay')),
      onTick: (sec) => updateEpubSessionTime(sec)
    });
    await touchEpubBook(id, { lastOpenedAt: new Date().toISOString() });
    if (window.currentTab !== 'epubreader') {
      window.currentTab = 'epubreader';
      if (typeof window.render === 'function') window.render();
      return;
    }
    renderEpubReaderView(c, epubSession);
  } catch (e) {
    toast('خطا در باز کردن کتاب: ' + errMsg(e), 'error');
  } finally {
    _epubOpening = false;
  }
}

function destroyEpubView(session) {
  if (!session || !session.view) return;
  const view = session.view;
  session.view = null;
  try { view.close(); } catch (e) {}
  try { view.remove(); } catch (e) {}
}

export function closeEpubSession() {
  if (_epubSaveTimer) { clearTimeout(_epubSaveTimer); _epubSaveTimer = null; }
  if (_epubSearchTimer) { clearTimeout(_epubSearchTimer); _epubSearchTimer = null; }
  _epubSearchToken++;
  try { stopReadingTimer(); } catch (e) {}
  closeEpubPopups();
  const s = epubSession;
  epubSession = null;
  if (!s) return;
  if (s.cfi || s.fraction) {
    try { saveEpubProgress(s.id, { cfi: s.cfi || null, fraction: s.fraction || 0 }).catch(() => {}); } catch (e) {}
  }
  try { if (s.focus) s.focus.detachDoc(); } catch (e) {}
  destroyEpubView(s);
}

function createFocusForSession(session) {
  return new EpubFocusController({
    getView: () => session.view,
    getLang: () => session.lang || 'en',
    onStateChange: (state) => {
      session.focusState = state;
      updateEpubFocusUi(session, state);
    },
    onSentenceActive: (sentence) => {
      session.activeSentence = sentence;
      updateEpubSentenceBar(session, sentence);
    },
    onAction: (action, target) => handleEpubFocusAction(session, action, target)
  });
}

// ── Reader view ───────────────────────────────

function renderEpubReaderView(c, session) {
  destroyEpubView(session);
  session.selection = null;
  session.activeSentence = null;
  c.innerHTML = `
    <div class="epub-reader-shell">
      <div class="epub-toolbar">
        <button type="button" class="btn btn-ghost btn-sm" id="epubBackBtn" title="بازگشت به قفسه">→ قفسه</button>
        <div class="epub-toolbar-title">
          <strong title="${esc(session.title)}">${esc(session.title)}</strong>
          <span>${esc(session.author || '')}</span>
        </div>
        <div class="epub-toolbar-actions">
          <button type="button" class="btn btn-ghost btn-sm" id="epubFocusBtn" title="حالت تمرکز (بلوک/جمله)">🎯 تمرکز</button>
          <button type="button" class="btn btn-ghost btn-sm" id="epubTocBtn" title="فهرست مطالب">📑 فهرست</button>
          <button type="button" class="btn btn-ghost btn-sm" id="epubSearchBtn" title="جستجو در کتاب">🔍 جستجو</button>
          <button type="button" class="btn btn-ghost btn-sm" id="epubNotesBtn" title="هایلایت‌ها و یادداشت‌ها">🖍️ یادداشت‌ها</button>
          <button type="button" class="btn btn-ghost btn-sm" id="epubUnknownBtn" title="برجسته‌سازی کلمات ناشناخته (خارج از کتابخانه)">🔎 کلمات ناشناخته</button>
          <button type="button" class="btn btn-ghost btn-sm" id="epubVocabBtn" title="آمار واژگان این بخش و افزودن دسته‌ای">📊 واژگان فصل</button>
          <button type="button" class="btn btn-ghost btn-sm" id="epubFontDecBtn" title="کوچک‌تر کردن متن" aria-label="کوچک‌تر کردن متن">A−</button>
          <button type="button" class="btn btn-ghost btn-sm" id="epubFontIncBtn" title="بزرگ‌تر کردن متن" aria-label="بزرگ‌تر کردن متن">A+</button>
          <button type="button" class="btn btn-ghost btn-sm" id="epubFlowBtn" title="تغییر حالت صفحه‌ای / اسکرول">📄 صفحه</button>
          <button type="button" class="btn btn-ghost btn-sm" id="epubFinishBtn" title="علامت‌گذاری کتاب به‌عنوان تمام‌شده">✅ اتمام</button>
        </div>
      </div>
      <div class="epub-progress-row">
        <div class="epub-progress-track"><div class="epub-progress-fill" id="epubProgressFill" style="width:0%"></div></div>
        <span class="epub-progress-label" id="epubProgressLabel">۰٪</span>
        <span class="epub-toc-label" id="epubTocLabel"></span>
        <span class="epub-session-time" id="epubSessionTime" title="زمان این جلسه مطالعه">⏱ 00:00</span>
      </div>
      <div class="epub-search-row" id="epubSearchRow" hidden>
        <input type="search" id="epubSearchInput" class="input epub-search-input" placeholder="جستجو در متن کتاب…" dir="ltr" autocomplete="off">
        <button type="button" class="btn btn-ghost btn-sm" id="epubSearchClose" aria-label="بستن جستجو">✕</button>
      </div>
      <div class="epub-search-results" id="epubSearchResults" hidden></div>
      <div class="epub-focus-bar" id="epubFocusBar" hidden>
        <span class="epub-focus-tag">🎯 حالت تمرکز</span>
        <div class="epub-focus-seg">
          <button type="button" data-focus-style="dim" class="active">تاریک کردن اطراف</button>
          <button type="button" data-focus-style="highlight">هایلایت بلوک</button>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="epubSentenceToggle" title="جمله‌بندی (کلید 3)">✂️ جمله‌بندی</button>
        <span class="epub-focus-hint">↑/↓ حرکت • Space منو • 1 هایلایت • 2 یادداشت • 3 جمله • Esc خروج</span>
      </div>
      <div class="epub-stage" id="epubStage">
        <div class="epub-stage-loading" id="epubStageLoading">در حال بارگذاری کتاب…</div>
        <div class="epub-sentence-bar" id="epubSentenceBar" hidden>
          <button type="button" data-epub-sentence-action="translate">🔤 ترجمه جمله</button>
          <button type="button" data-epub-sentence-action="add">➕ افزودن کلمه</button>
          <button type="button" data-epub-sentence-action="speak">🔊 تلفظ</button>
          <button type="button" data-epub-sentence-action="ai">🤖 پرسش از AI</button>
        </div>
      </div>
      <aside class="epub-toc-drawer" id="epubTocDrawer" aria-hidden="true">
        <div class="epub-toc-head"><strong>فهرست مطالب</strong><button type="button" class="btn btn-ghost btn-sm" id="epubTocClose" aria-label="بستن فهرست">✕</button></div>
        <div class="epub-toc-list" id="epubTocList"></div>
      </aside>
    </div>`;
  const stage = c.querySelector('#epubStage');
  const view = document.createElement('foliate-view');
  view.id = 'epubView';
  stage.append(view);
  session.view = view;
  bindEpubToolbar(c, session);
  renderEpubToc(c, session);
  attachEpubViewEvents(view, session);
  updateEpubProgressUi(session.fraction, '');
  updateEpubToolbarLabels();
  updateEpubNotesCount(session);
  updateEpubFocusUi(session, session.focus ? { active: session.focus.active, style: session.focus.style, sentenceMode: session.focus.sentenceMode } : { active: false, style: 'dim', sentenceMode: false });
  updateEpubSentenceBar(session, null);
  updateEpubFinishButton(session);
  updateEpubSessionTime(getReadingSessionSeconds());
  startEpubView(view, session);
}

function bindEpubToolbar(c, session) {
  const backBtn = c.querySelector('#epubBackBtn');
  if (backBtn) backBtn.onclick = () => {
    closeEpubSession();
    renderEpubReader(c);
  };
  const tocBtn = c.querySelector('#epubTocBtn');
  if (tocBtn) tocBtn.onclick = () => {
    const drawer = c.querySelector('#epubTocDrawer');
    if (!drawer) return;
    const open = drawer.classList.toggle('open');
    drawer.setAttribute('aria-hidden', open ? 'false' : 'true');
  };
  const tocClose = c.querySelector('#epubTocClose');
  if (tocClose) tocClose.onclick = () => closeEpubToc(c);
  const fontDec = c.querySelector('#epubFontDecBtn');
  if (fontDec) fontDec.onclick = () => {
    const prefs = _epubPrefsCache || defaultEpubPrefs();
    changeEpubPrefs({ fontSize: prefs.fontSize - 10 });
  };
  const fontInc = c.querySelector('#epubFontIncBtn');
  if (fontInc) fontInc.onclick = () => {
    const prefs = _epubPrefsCache || defaultEpubPrefs();
    changeEpubPrefs({ fontSize: prefs.fontSize + 10 });
  };
  const flowBtn = c.querySelector('#epubFlowBtn');
  if (flowBtn) flowBtn.onclick = () => {
    const prefs = _epubPrefsCache || defaultEpubPrefs();
    changeEpubPrefs({ flow: prefs.flow === 'scrolled' ? 'paginated' : 'scrolled' });
  };
  const focusBtn = c.querySelector('#epubFocusBtn');
  if (focusBtn) focusBtn.onclick = () => {
    if (session.focus) session.focus.setEnabled(!session.focus.active);
  };
  const searchBtn = c.querySelector('#epubSearchBtn');
  if (searchBtn) searchBtn.onclick = () => toggleEpubSearch(c, session);
  const notesBtn = c.querySelector('#epubNotesBtn');
  if (notesBtn) notesBtn.onclick = () => openEpubNotesModal(session);
  c.querySelectorAll('[data-focus-style]').forEach(btn => {
    btn.onclick = () => { if (session.focus) session.focus.setStyle(btn.dataset.focusStyle); };
  });
  const sentenceToggle = c.querySelector('#epubSentenceToggle');
  if (sentenceToggle) sentenceToggle.onclick = () => {
    if (session.focus) session.focus.setSentenceMode(!session.focus.sentenceMode);
  };
  c.querySelectorAll('[data-epub-sentence-action]').forEach(btn => {
    btn.onclick = () => {
      const sentence = session.activeSentence;
      if (!sentence || !sentence.text) return;
      const action = btn.dataset.epubSentenceAction;
      if (action === 'translate') translateEpubText(sentence.text);
      else if (action === 'add') openEpubAddCardModal(session, { word: '', context: sentence.text });
      else if (action === 'speak') speakEpubText(sentence.text);
      else if (action === 'ai') askAiAboutText(session, sentence.text);
    };
  });
  const unknownBtn = c.querySelector('#epubUnknownBtn');
  if (unknownBtn) unknownBtn.onclick = async () => {
    const prefs = _epubPrefsCache || defaultEpubPrefs();
    const next = !prefs.unknownWords;
    await changeEpubPrefs({ unknownWords: next });
    const count = refreshUnknownWords(session);
    toast(next ? (count ? count + ' کلمه ناشناخته برجسته شد' : 'کلمه ناشناخته‌ای در این بخش نیست') : 'برجسته‌سازی کلمات ناشناخته خاموش شد', 'info');
  };
  const vocabBtn = c.querySelector('#epubVocabBtn');
  if (vocabBtn) vocabBtn.onclick = () => openEpubVocabModal(session);
  const finishBtn = c.querySelector('#epubFinishBtn');
  if (finishBtn) finishBtn.onclick = () => toggleEpubFinished(session);
  const searchInput = c.querySelector('#epubSearchInput');
  if (searchInput) {
    searchInput.oninput = () => {
      clearTimeout(_epubSearchTimer);
      _epubSearchTimer = setTimeout(() => runEpubSearch(session, searchInput.value), 400);
    };
    searchInput.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(_epubSearchTimer);
        runEpubSearch(session, searchInput.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        toggleEpubSearch(c, session);
      }
    };
  }
  const searchClose = c.querySelector('#epubSearchClose');
  if (searchClose) searchClose.onclick = () => toggleEpubSearch(c, session);
}

function closeEpubToc(c) {
  const drawer = c.querySelector('#epubTocDrawer');
  if (!drawer) return;
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
}

function renderEpubToc(c, session) {
  const listEl = c.querySelector('#epubTocList');
  if (!listEl) return;
  const toc = session.book && Array.isArray(session.book.toc) ? session.book.toc : [];
  if (!toc.length) {
    listEl.innerHTML = '<div class="epub-toc-empty">فهرست مطالب برای این کتاب موجود نیست</div>';
    return;
  }
  const build = (items) => items.map(item => {
    const label = esc(item.label || 'بدون عنوان');
    const href = esc(item.href || '');
    const sub = item.subitems && item.subitems.length ? '<div class="epub-toc-sub">' + build(item.subitems) + '</div>' : '';
    return '<div class="epub-toc-item"><button type="button" class="epub-toc-link" data-epub-href="' + href + '">' + label + '</button>' + sub + '</div>';
  }).join('');
  listEl.innerHTML = build(toc);
  listEl.querySelectorAll('[data-epub-href]').forEach(btn => {
    btn.onclick = async () => {
      try { await session.view.goTo(btn.dataset.epubHref); } catch (e) {}
      closeEpubToc(c);
    };
  });
}

// ── View events & preferences ─────────────────

function attachEpubViewEvents(view, session) {
  view.addEventListener('relocate', (e) => {
    if (epubSession !== session) return;
    const detail = e.detail || {};
    const fraction = Number(detail.fraction) || 0;
    const tocLabel = (detail.tocItem && detail.tocItem.label) || '';
    session.cfi = detail.cfi || session.cfi || null;
    session.fraction = fraction;
    updateEpubProgressUi(fraction, tocLabel);
    scheduleEpubProgressSave(session, { cfi: session.cfi, fraction, tocLabel });
    hideEpubSelectionToolbar();
    hideEpubBlockMenu();
  });
  view.addEventListener('load', (e) => {
    if (epubSession !== session) return;
    const doc = e.detail && e.detail.doc;
    if (doc) {
      try { doc.addEventListener('keydown', handleEpubNavKey); } catch (err) {}
      try {
        doc.addEventListener('mouseup', () => setTimeout(() => handleEpubSelection(session), 10));
        doc.addEventListener('touchend', () => setTimeout(() => handleEpubSelection(session), 150));
        doc.addEventListener('keyup', () => setTimeout(() => handleEpubSelection(session), 10));
      } catch (err) {}
      if (session.focus) session.focus.attachDoc(doc);
      try { doc.addEventListener('click', (ev) => handleUnknownWordClick(session, ev)); } catch (err) {}
      try { ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev => doc.addEventListener(ev, noteReadingActivity, { passive: true })); } catch (err) {}
      applyUnknownWordsToDoc(session, doc);
    }
    applyEpubPrefsToView(session);
  });
  view.addEventListener('create-overlay', () => {
    if (epubSession !== session) return;
    (session.notes || []).forEach(n => {
      try { view.addAnnotation({ value: n.cfi, color: n.color || '#facc15', note: n.note || '' }); } catch (e) {}
    });
  });
  view.addEventListener('draw-annotation', (e) => {
    const detail = e.detail || {};
    if (typeof detail.draw !== 'function') return;
    const color = (detail.annotation && detail.annotation.color) || '#facc15';
    try { detail.draw(Overlayer.highlight, { color }); } catch (err) {}
  });
  view.addEventListener('show-annotation', (e) => {
    if (epubSession !== session) return;
    const cfi = e.detail && e.detail.value;
    const note = (session.notes || []).find(n => n.cfi === cfi);
    if (note) openEpubNoteModal(session, note, { existing: true });
  });
  view.addEventListener('error', (e) => {
    console.error('[EPUB] view error', e && e.detail);
  });
}

async function startEpubView(view, session) {
  try {
    await view.open(session.book);
    if (epubSession !== session) return;
    try {
      await view.init({ lastLocation: session.cfi || undefined, showTextStart: !session.cfi });
    } catch (e) {
      session.cfi = null;
      await view.init({ showTextStart: true });
    }
    if (epubSession !== session) return;
    applyEpubPrefsToView(session);
    updateEpubToolbarLabels();
    const loading = document.getElementById('epubStageLoading');
    if (loading) loading.remove();
  } catch (e) {
    console.error('[EPUB] open failed', e);
    toast('خطا در نمایش کتاب: ' + errMsg(e), 'error');
  }
}

function buildEpubCss(prefs) {
  return 'html { font-size: ' + prefs.fontSize + '% !important; }\nbody { line-height: ' + prefs.lineHeight + ' !important; }\n' + buildFocusCss();
}

function applyEpubPrefsToView(session) {
  const view = session && session.view;
  if (!view || !view.renderer) return;
  const prefs = _epubPrefsCache || defaultEpubPrefs();
  try {
    view.renderer.setAttribute('flow', prefs.flow === 'scrolled' ? 'scrolled' : 'paginated');
    view.renderer.setAttribute('max-inline-size', '720px');
    view.renderer.setStyles(buildEpubCss(prefs));
  } catch (e) {}
}

async function changeEpubPrefs(patch) {
  _epubPrefsCache = await saveEpubPrefs(patch);
  if (epubSession) applyEpubPrefsToView(epubSession);
  updateEpubToolbarLabels();
  return _epubPrefsCache;
}

function updateEpubToolbarLabels() {
  const prefs = _epubPrefsCache || defaultEpubPrefs();
  const flowBtn = document.getElementById('epubFlowBtn');
  if (flowBtn) flowBtn.textContent = prefs.flow === 'scrolled' ? '📜 اسکرول' : '📄 صفحه';
  const unknownBtn = document.getElementById('epubUnknownBtn');
  if (unknownBtn) unknownBtn.classList.toggle('active', Boolean(prefs.unknownWords));
}

function updateEpubProgressUi(fraction, tocLabel) {
  const pct = Math.max(0, Math.min(100, Math.round((Number(fraction) || 0) * 100)));
  const fill = document.getElementById('epubProgressFill');
  const label = document.getElementById('epubProgressLabel');
  const tocEl = document.getElementById('epubTocLabel');
  if (fill) fill.style.width = pct + '%';
  if (label) label.textContent = pct + '٪';
  if (tocEl && tocLabel) tocEl.textContent = tocLabel;
}

function updateEpubSessionTime(seconds) {
  const el = document.getElementById('epubSessionTime');
  if (el) el.textContent = '⏱ ' + formatReadingClock(seconds);
}

function updateEpubFinishButton(session) {
  const btn = document.getElementById('epubFinishBtn');
  if (!btn) return;
  const done = Boolean(session && session.finishedAt);
  btn.classList.toggle('active', done);
  btn.textContent = done ? '✅ تمام‌شده' : '✅ اتمام';
}

async function toggleEpubFinished(session) {
  if (!session) return;
  const next = !session.finishedAt;
  const at = next ? new Date().toISOString() : null;
  try {
    await touchEpubBook(session.id, { finishedAt: at });
    session.finishedAt = at;
    await setBookFinished(session.id, next, { title: session.title, author: session.author });
  } catch (e) {
    toast('خطا در ذخیره وضعیت اتمام: ' + errMsg(e), 'error');
    return;
  }
  updateEpubFinishButton(session);
  toast(next ? 'کتاب به‌عنوان «تمام‌شده» علامت خورد ✅' : 'علامت اتمام برداشته شد', next ? 'success' : 'info');
}

async function openEpubReadingStatsModal() {
  closeEpubModals();
  let stats = null;
  try {
    await waitForReadingStats();
    stats = await getReadingStats();
  } catch (e) { stats = null; }
  const summary = computeReadingSummary(stats);
  const series = buildReadingSeries(stats, 14);
  const maxSec = Math.max(1, ...series.map(s => s.seconds));
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay epub-modal-overlay';
  overlay.id = 'epubReadingStatsModal';
  overlay.innerHTML = '<div class="modal epub-modal epub-stats-modal" role="dialog" aria-modal="true">'
    + '<div class="epub-modal-head"><h3>📈 آمار مطالعه کتاب‌ها</h3><button type="button" class="btn btn-ghost btn-sm" id="epubStatsClose" aria-label="بستن">✕</button></div>'
    + '<div class="reading-stats-grid">'
    + '<div class="reading-stat"><strong>' + esc(formatReadingDuration(summary.todaySeconds)) + '</strong><span>امروز</span></div>'
    + '<div class="reading-stat"><strong>' + esc(formatReadingDuration(summary.totalSeconds)) + '</strong><span>مجموع مطالعه</span></div>'
    + '<div class="reading-stat"><strong>' + summary.readingDays + '</strong><span>روز مطالعه</span></div>'
    + '<div class="reading-stat"><strong>' + summary.finishedCount + '</strong><span>کتاب تمام‌شده</span></div>'
    + '</div>'
    + '<div class="reading-stats-bars">' + series.map(s => '<div class="reading-stats-bar" title="' + esc(s.date + ' — ' + formatReadingDuration(s.seconds)) + '"><div class="reading-stats-bar-fill" style="height:' + Math.round((s.seconds / maxSec) * 100) + '%"></div><span>' + esc(s.label.slice(3)) + '</span></div>').join('') + '</div>'
    + (summary.books.length
      ? '<div class="reading-stats-books">' + summary.books.map(b => '<div class="reading-stats-book"><strong dir="ltr">' + esc(b.title) + '</strong><span>⏱ ' + esc(formatReadingDuration(b.totalSeconds)) + ' • ' + b.readingDays + ' روز' + (b.finished ? ' • ✅ تمام‌شده' : '') + '</span></div>').join('') + '</div>'
      : '<div class="epub-toc-empty">هنوز کتابی مطالعه نشده است</div>')
    + '</div>';
  document.body.appendChild(overlay);
  overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  const closeBtn = overlay.querySelector('#epubStatsClose');
  if (closeBtn) closeBtn.onclick = () => overlay.remove();
}

function scheduleEpubProgressSave(session, progress) {
  if (_epubSaveTimer) clearTimeout(_epubSaveTimer);
  _epubSaveTimer = setTimeout(async () => {
    _epubSaveTimer = null;
    if (epubSession !== session) return;
    try {
      await saveEpubProgress(session.id, progress);
      await touchEpubBook(session.id, { progress: progress.fraction || 0, tocLabel: progress.tocLabel || '', lastOpenedAt: new Date().toISOString() });
    } catch (e) {}
  }, 500);
}

function handleEpubNavKey(e) {
  if (!epubSession || !epubSession.view) return;
  if (window.currentTab !== 'epubreader') return;
  if (e.defaultPrevented) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  if (epubSession.focus && epubSession.focus.active && epubSession.focus.handleKeydown(e)) {
    e.preventDefault();
    return;
  }
  if (e.key === 'ArrowRight') {
    e.preventDefault();
    try { epubSession.view.goRight(); } catch (err) {}
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    try { epubSession.view.goLeft(); } catch (err) {}
  }
}

// ── Focus Mode UI ─────────────────────────────

function updateEpubFocusUi(session, state) {
  if (epubSession !== session) return;
  const st = state || { active: false, style: 'dim', sentenceMode: false };
  const focusBtn = document.getElementById('epubFocusBtn');
  if (focusBtn) focusBtn.classList.toggle('active', Boolean(st.active));
  const bar = document.getElementById('epubFocusBar');
  if (bar) bar.hidden = !st.active;
  document.querySelectorAll('[data-focus-style]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.focusStyle === st.style);
  });
  const sentBtn = document.getElementById('epubSentenceToggle');
  if (sentBtn) sentBtn.classList.toggle('active', Boolean(st.sentenceMode));
  if (!st.active) hideEpubBlockMenu();
}

function updateEpubSentenceBar(session, sentence) {
  if (epubSession !== session) return;
  const bar = document.getElementById('epubSentenceBar');
  if (!bar) return;
  const show = Boolean(sentence && sentence.text && session.focus && session.focus.active && session.focus.sentenceMode);
  bar.hidden = !show;
}

function handleEpubFocusAction(session, action, target) {
  if (epubSession !== session || !target) return;
  if (action === 'highlight') {
    addEpubAnnotation(session, { cfi: getTargetCfi(session, target), text: target.text, note: '', color: '#facc15' }).then((note) => {
      if (note) toast('هایلایت ذخیره شد', 'success');
    });
  } else if (action === 'note') {
    openEpubNoteModal(session, { cfi: getTargetCfi(session, target), text: target.text, note: '', color: '#facc15' });
  } else if (action === 'menu') {
    showEpubBlockMenu(session, target);
  }
}

function epubCurrentContent(session) {
  const view = session && session.view;
  if (!view || !view.renderer || typeof view.renderer.getContents !== 'function') return null;
  try { return view.renderer.getContents()[0] || null; } catch (e) { return null; }
}

function getTargetCfi(session, target) {
  const content = epubCurrentContent(session);
  if (!content || !content.doc || !target || !target.block) return null;
  try {
    const range = content.doc.createRange();
    if (target.type === 'sentence' && target.spans && target.spans.length) {
      range.setStartBefore(target.spans[0]);
      range.setEndAfter(target.spans[target.spans.length - 1]);
    } else {
      range.selectNodeContents(target.block);
    }
    return session.view.getCFI(content.index, range);
  } catch (e) {
    return null;
  }
}

// ── Selection toolbar & translation ───────────

function closestFocusBlock(node, doc) {
  let el = node && node.nodeType === 1 ? node : node && node.parentElement;
  while (el && el !== doc.body) {
    if (el.matches && el.matches('p, li, blockquote, h1, h2, h3, h4, h5, h6, figcaption, td, pre')) return el;
    el = el.parentElement;
  }
  return doc.body;
}

function handleEpubSelection(session) {
  if (epubSession !== session || !session.view) return;
  const content = epubCurrentContent(session);
  if (!content || !content.doc) { hideEpubSelectionToolbar(); return; }
  let sel;
  try { sel = content.doc.defaultView.getSelection(); } catch (e) { return hideEpubSelectionToolbar(); }
  if (!sel || sel.isCollapsed || !sel.rangeCount) { hideEpubSelectionToolbar(); return; }
  const range = sel.getRangeAt(0);
  const text = String(sel.toString() || '').replace(/\s+/g, ' ').trim();
  if (!text) { hideEpubSelectionToolbar(); return; }
  const block = closestFocusBlock(range.commonAncestorContainer, content.doc);
  let sentence = text;
  if (block) {
    try {
      const pre = content.doc.createRange();
      pre.selectNodeContents(block);
      pre.setEnd(range.startContainer, range.startOffset);
      const start = pre.toString().length;
      const end = start + range.toString().length;
      sentence = sentenceForRange(block.textContent || '', start, end, session.lang || 'en');
    } catch (e) {
      sentence = text;
    }
  }
  let cfi = null;
  try { cfi = session.view.getCFI(content.index, range); } catch (e) { cfi = null; }
  const iframe = content.doc.defaultView.frameElement;
  const iframeRect = iframe ? iframe.getBoundingClientRect() : { left: 0, top: 0 };
  const rect = range.getBoundingClientRect();
  session.selection = {
    text,
    sentence,
    cfi,
    index: content.index,
    x: iframeRect.left + rect.left + rect.width / 2,
    yTop: iframeRect.top + rect.top,
    yBottom: iframeRect.top + rect.bottom
  };
  showEpubSelectionToolbar(session);
}

function ensureEpubSelToolbar() {
  let bar = document.getElementById('epubSelToolbar');
  if (bar) return bar;
  bar = document.createElement('div');
  bar.id = 'epubSelToolbar';
  bar.className = 'epub-sel-toolbar';
  bar.innerHTML = '<button type="button" data-epub-sel="translate">🔤 ترجمه</button>'
    + '<button type="button" data-epub-sel="add">➕ به لایتنر</button>'
    + '<button type="button" data-epub-sel="highlight">🖍️ هایلایت</button>'
    + '<button type="button" data-epub-sel="note">📝 یادداشت</button>';
  document.body.appendChild(bar);
  bar.querySelectorAll('[data-epub-sel]').forEach(btn => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.onclick = () => { if (epubSession) handleEpubSelectionAction(epubSession, btn.dataset.epubSel); };
  });
  return bar;
}

function showEpubSelectionToolbar(session) {
  const sel = session && session.selection;
  if (!sel) return;
  const bar = ensureEpubSelToolbar();
  const half = 150;
  const left = Math.max(half + 8, Math.min(window.innerWidth - half - 8, sel.x));
  const top = sel.yTop > 80 ? sel.yTop - 52 : Math.min(window.innerHeight - 60, sel.yBottom + 12);
  bar.style.left = left + 'px';
  bar.style.top = Math.max(8, top) + 'px';
  bar.classList.add('visible');
}

function hideEpubSelectionToolbar() {
  const bar = document.getElementById('epubSelToolbar');
  if (bar) bar.classList.remove('visible');
  if (epubSession) epubSession.selection = null;
}

async function handleEpubSelectionAction(session, action) {
  const sel = session.selection;
  hideEpubSelectionToolbar();
  if (!sel) return;
  if (action === 'translate') {
    translateEpubText(sel.text);
    return;
  }
  if (action === 'add') {
    openEpubAddCardModal(session, { word: sel.text.split(/\s+/)[0] || '', context: sel.sentence || sel.text });
    return;
  }
  if (action === 'highlight') {
    if (!sel.cfi) { toast('موقعیت انتخاب مشخص نشد', 'error'); return; }
    const note = await addEpubAnnotation(session, { cfi: sel.cfi, text: sel.text, note: '', color: '#facc15' });
    if (note) toast('هایلایت ذخیره شد', 'success');
    try { session.view.deselect(); } catch (e) {}
    return;
  }
  if (action === 'note') {
    if (!sel.cfi) { toast('موقعیت انتخاب مشخص نشد', 'error'); return; }
    openEpubNoteModal(session, { cfi: sel.cfi, text: sel.text, note: '', color: '#facc15' });
  }
}

function ensureEpubTransPopup() {
  let popup = document.getElementById('epubTransPopup');
  if (popup) return popup;
  popup = document.createElement('div');
  popup.id = 'epubTransPopup';
  popup.className = 'epub-trans-popup';
  document.body.appendChild(popup);
  return popup;
}

function hideEpubTransPopup() {
  const popup = document.getElementById('epubTransPopup');
  if (popup) popup.classList.remove('visible');
}

async function translateEpubText(text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  const popup = ensureEpubTransPopup();
  popup.innerHTML = '<div class="epub-trans-loading">در حال ترجمه…</div>';
  popup.classList.add('visible');
  try {
    const fn = typeof window.fetchTranslation === 'function' ? window.fetchTranslation : null;
    const translated = fn ? await Promise.resolve(fn(clean.slice(0, 500))).catch(() => null) : null;
    popup.innerHTML = '<div class="epub-trans-head"><span>🌐 ترجمه</span><button type="button" class="epub-pop-close" data-epub-close-pop aria-label="بستن">✕</button></div>'
      + '<div class="epub-trans-src" dir="ltr">' + esc(clean) + '</div>'
      + '<div class="epub-trans-dst" dir="rtl">' + esc(translated || 'ترجمه‌ای دریافت نشد') + '</div>'
      + (translated ? '<div class="epub-trans-actions"><button type="button" class="btn btn-sm btn-ghost" id="epubTransCopy">📋 کپی ترجمه</button><button type="button" class="btn btn-sm btn-ghost" id="epubTransSpeak">🔊 خواندن</button></div>' : '');
    const closeBtn = popup.querySelector('[data-epub-close-pop]');
    if (closeBtn) closeBtn.onclick = () => hideEpubTransPopup();
    const copyBtn = popup.querySelector('#epubTransCopy');
    if (copyBtn) copyBtn.onclick = () => {
      try { navigator.clipboard?.writeText(translated); toast('ترجمه کپی شد', 'success'); } catch (e) {}
    };
    const speakBtn = popup.querySelector('#epubTransSpeak');
    if (speakBtn) speakBtn.onclick = () => speakEpubText(clean);
  } catch (e) {
    popup.innerHTML = '<div class="epub-trans-loading">خطا در ترجمه</div>';
  }
}

function speakEpubText(text) {
  try {
    if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(String(text || ''));
    u.lang = 'en-US';
    u.rate = 0.95;
    speechSynthesis.speak(u);
  } catch (e) {}
}

// ── Block actions menu ────────────────────────

function ensureEpubBlockMenu() {
  let menu = document.getElementById('epubBlockMenu');
  if (menu) return menu;
  menu = document.createElement('div');
  menu.id = 'epubBlockMenu';
  menu.className = 'epub-block-menu';
  menu.hidden = true;
  menu.innerHTML = '<button type="button" data-epub-block-action="highlight">🖍️ هایلایت</button>'
    + '<button type="button" data-epub-block-action="note">📝 یادداشت</button>'
    + '<button type="button" data-epub-block-action="translate">🔤 ترجمه</button>'
    + '<button type="button" data-epub-block-action="sentence">✂️ جمله‌بندی</button>'
    + '<button type="button" data-epub-block-action="add">➕ افزودن کلمه</button>'
    + '<button type="button" data-epub-block-action="ai">🤖 پرسش از AI</button>'
    + '<button type="button" data-epub-block-action="close">✖</button>';
  document.body.appendChild(menu);
  menu.querySelectorAll('[data-epub-block-action]').forEach(btn => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.onclick = () => { if (epubSession) handleEpubBlockMenuAction(epubSession, btn.dataset.epubBlockAction); };
  });
  return menu;
}

function showEpubBlockMenu(session, target) {
  const menu = ensureEpubBlockMenu();
  if (!menu || !target || !target.block) return;
  session.blockMenuTarget = target;
  const content = epubCurrentContent(session);
  const iframe = content && content.doc && content.doc.defaultView ? content.doc.defaultView.frameElement : null;
  const iframeRect = iframe ? iframe.getBoundingClientRect() : { left: 0, top: 0 };
  let rect = { left: 0, top: 0, bottom: 0 };
  try { rect = target.block.getBoundingClientRect(); } catch (e) {}
  const x = Math.max(12, Math.min(window.innerWidth - 260, iframeRect.left + rect.left));
  const y = iframeRect.top + rect.bottom + 8;
  menu.style.left = x + 'px';
  menu.style.top = Math.min(window.innerHeight - 60, Math.max(8, y)) + 'px';
  const sentenceBtn = menu.querySelector('[data-epub-block-action="sentence"]');
  if (sentenceBtn) sentenceBtn.textContent = session.focus && session.focus.sentenceMode ? '✂️ خروج از جمله‌بندی' : '✂️ جمله‌بندی';
  menu.hidden = false;
  menu.classList.add('visible');
}

function hideEpubBlockMenu() {
  const menu = document.getElementById('epubBlockMenu');
  if (menu) {
    menu.classList.remove('visible');
    menu.hidden = true;
  }
  if (epubSession) epubSession.blockMenuTarget = null;
}

function handleEpubBlockMenuAction(session, action) {
  const target = session.blockMenuTarget;
  hideEpubBlockMenu();
  if (action === 'close' || !target) return;
  if (action === 'highlight') {
    addEpubAnnotation(session, { cfi: getTargetCfi(session, target), text: target.text, note: '', color: '#facc15' }).then((note) => {
      if (note) toast('هایلایت ذخیره شد', 'success');
    });
  } else if (action === 'note') {
    openEpubNoteModal(session, { cfi: getTargetCfi(session, target), text: target.text, note: '', color: '#facc15' });
  } else if (action === 'translate') {
    translateEpubText(String(target.text || '').slice(0, 500));
  } else if (action === 'sentence') {
    if (session.focus) session.focus.setSentenceMode(!session.focus.sentenceMode);
  } else if (action === 'add') {
    const sentence = (splitSentences(target.text || '', session.lang || 'en')[0] || target.text || '').slice(0, 400);
    openEpubAddCardModal(session, { word: '', context: sentence });
  } else if (action === 'ai') {
    askAiAboutText(session, target.text);
  }
}

// ── Annotations (highlights & notes) ──────────

async function addEpubAnnotation(session, data) {
  if (!data || !data.cfi) { toast('موقعیت انتخاب مشخص نشد', 'error'); return null; }
  const note = {
    id: uid(),
    cfi: data.cfi,
    text: data.text || '',
    note: data.note || '',
    color: data.color || '#facc15',
    createdAt: new Date().toISOString()
  };
  session.notes = Array.isArray(session.notes) ? session.notes : [];
  session.notes.push(note);
  await saveEpubNotes(session.id, session.notes);
  try { await session.view.addAnnotation({ value: note.cfi, color: note.color, note: note.note }); } catch (e) {}
  updateEpubNotesCount(session);
  return note;
}

async function deleteEpubAnnotation(session, id) {
  const note = (session.notes || []).find(n => n.id === id);
  if (!note) return;
  session.notes = session.notes.filter(n => n.id !== id);
  await saveEpubNotes(session.id, session.notes);
  try { await session.view.deleteAnnotation({ value: note.cfi }); } catch (e) {}
  updateEpubNotesCount(session);
  toast('یادداشت حذف شد', 'info');
}

function updateEpubNotesCount(session) {
  const btn = document.getElementById('epubNotesBtn');
  if (!btn) return;
  const count = Array.isArray(session.notes) ? session.notes.length : 0;
  btn.textContent = count ? '🖍️ یادداشت‌ها (' + count + ')' : '🖍️ یادداشت‌ها';
}

function closeEpubModals() {
  document.querySelectorAll('.epub-modal-overlay').forEach(el => el.remove());
}

function closeEpubPopups() {
  hideEpubSelectionToolbar();
  hideEpubBlockMenu();
  hideEpubTransPopup();
  closeEpubModals();
}

function openEpubNoteModal(session, data, opts = {}) {
  closeEpubModals();
  hideEpubSelectionToolbar();
  hideEpubBlockMenu();
  const existing = Boolean(opts.existing && data && data.id);
  const initialColor = (data && data.color) || '#facc15';
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay epub-modal-overlay';
  overlay.id = 'epubNoteModal';
  overlay.innerHTML = '<div class="modal epub-modal" role="dialog" aria-modal="true">'
    + '<h3>' + (existing ? '📝 ویرایش یادداشت' : '📝 یادداشت جدید') + '</h3>'
    + '<div class="epub-note-quote" dir="ltr">' + esc(String((data && data.text) || '').slice(0, 400)) + '</div>'
    + '<textarea id="epubNoteText" class="input epub-modal-textarea" rows="4" placeholder="یادداشت خود را بنویسید...">' + esc((data && data.note) || '') + '</textarea>'
    + '<div class="epub-color-row">' + EPUB_COLORS.map(c => '<button type="button" class="epub-color-dot' + (c === initialColor ? ' active' : '') + '" data-epub-color="' + c + '" style="--dot:' + c + '" aria-label="رنگ هایلایت"></button>').join('') + '</div>'
    + '<div class="epub-modal-actions">'
    + (existing ? '<button type="button" class="btn btn-sm btn-danger" id="epubNoteDelete">حذف</button>' : '')
    + '<button type="button" class="btn btn-sm btn-ghost" id="epubNoteCancel">انصراف</button>'
    + '<button type="button" class="btn btn-sm btn-primary" id="epubNoteSave">ذخیره</button>'
    + '</div></div>';
  document.body.appendChild(overlay);
  let color = initialColor;
  overlay.querySelectorAll('[data-epub-color]').forEach(btn => {
    btn.onclick = () => {
      color = btn.dataset.epubColor;
      overlay.querySelectorAll('[data-epub-color]').forEach(b => b.classList.toggle('active', b === btn));
    };
  });
  overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  overlay.querySelector('#epubNoteCancel').onclick = () => overlay.remove();
  overlay.querySelector('#epubNoteSave').onclick = async () => {
    const noteText = overlay.querySelector('#epubNoteText').value.trim();
    if (existing) {
      const target = (session.notes || []).find(n => n.id === data.id);
      if (target) {
        target.note = noteText;
        target.color = color;
        await saveEpubNotes(session.id, session.notes);
        try {
          await session.view.deleteAnnotation({ value: target.cfi });
          await session.view.addAnnotation({ value: target.cfi, color, note: noteText });
        } catch (e) {}
      }
    } else {
      const created = await addEpubAnnotation(session, { cfi: data && data.cfi, text: data && data.text, note: noteText, color });
      if (created) {
        try { session.view.deselect(); } catch (e) {}
      }
    }
    overlay.remove();
    toast('یادداشت ذخیره شد', 'success');
  };
  const delBtn = overlay.querySelector('#epubNoteDelete');
  if (delBtn) delBtn.onclick = async () => {
    await deleteEpubAnnotation(session, data.id);
    overlay.remove();
  };
}

function openEpubNotesModal(session) {
  closeEpubModals();
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay epub-modal-overlay';
  overlay.id = 'epubNotesModal';
  const notes = (session.notes || []).slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  overlay.innerHTML = '<div class="modal epub-modal epub-notes-modal" role="dialog" aria-modal="true">'
    + '<div class="epub-modal-head"><h3>🖍️ هایلایت‌ها و یادداشت‌های کتاب</h3><button type="button" class="btn btn-ghost btn-sm" id="epubNotesClose" aria-label="بستن">✕</button></div>'
    + '<div class="epub-notes-list">' + (notes.length ? notes.map(n => '<div class="epub-note-item" data-note-id="' + esc(n.id) + '">'
      + '<span class="epub-note-color" style="background:' + esc(n.color || '#facc15') + '"></span>'
      + '<div class="epub-note-body"><p class="epub-note-excerpt" dir="ltr">' + esc(String(n.text || '').slice(0, 220)) + '</p>' + (n.note ? '<p class="epub-note-text">' + esc(n.note) + '</p>' : '') + '</div>'
      + '<div class="epub-note-actions"><button type="button" class="btn btn-sm btn-ghost" data-note-go="' + esc(n.id) + '">رفتن</button><button type="button" class="btn btn-sm btn-ghost epub-note-del" data-note-del="' + esc(n.id) + '">حذف</button></div>'
      + '</div>').join('') : '<div class="epub-toc-empty">هنوز هایلایت یا یادداشتی ثبت نشده است</div>') + '</div>'
    + '</div>';
  document.body.appendChild(overlay);
  overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  overlay.querySelector('#epubNotesClose').onclick = () => overlay.remove();
  overlay.querySelectorAll('[data-note-go]').forEach(btn => {
    btn.onclick = async () => {
      const note = notes.find(x => x.id === btn.dataset.noteGo);
      overlay.remove();
      if (note) { try { await session.view.goTo(note.cfi); } catch (e) {} }
    };
  });
  overlay.querySelectorAll('[data-note-del]').forEach(btn => {
    btn.onclick = async () => {
      await deleteEpubAnnotation(session, btn.dataset.noteDel);
      overlay.remove();
      openEpubNotesModal(session);
    };
  });
}

// ── Add to Leitner ────────────────────────────

function epubIsKnownWord(w) {
  const word = String(w || '').toLowerCase();
  if (!word) return true;
  try {
    if (window.cardRepository && typeof window.cardRepository.get === 'function') {
      const repo = window.cardRepository.get();
      if (repo && typeof repo.exists === 'function' && repo.exists(word)) return true;
    }
  } catch (e) {}
  try { if (typeof window.wordExists === 'function' && window.wordExists(word)) return true; } catch (e) {}
  try { if (FREQ_T1 && typeof FREQ_T1.has === 'function' && FREQ_T1.has(word)) return true; } catch (e) {}
  return false;
}

function openEpubAddCardModal(session, opts = {}) {
  closeEpubModals();
  hideEpubSelectionToolbar();
  hideEpubBlockMenu();
  const sentence = String(opts.context || '').replace(/\s+/g, ' ').trim();
  const initialWord = normalizeCardWord(opts.word || '') || (findUnknownWords(sentence, epubIsKnownWord)[0] || '');
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay epub-modal-overlay';
  overlay.id = 'epubAddModal';
  overlay.innerHTML = '<div class="modal epub-modal" role="dialog" aria-modal="true">'
    + '<h3>➕ افزودن به لایتنر</h3>'
    + '<div class="epub-form-row"><label for="epubCardWord">کلمه</label><input id="epubCardWord" class="input" value="' + esc(initialWord) + '" placeholder="کلمه انگلیسی" dir="ltr" autocomplete="off"></div>'
    + '<div class="epub-form-row"><label for="epubCardTrans">ترجمه</label><input id="epubCardTrans" class="input" placeholder="در حال دریافت ترجمه…" dir="rtl" autocomplete="off"></div>'
    + '<div class="epub-form-row"><label for="epubCardContext">جمله (Context)</label><textarea id="epubCardContext" class="input epub-modal-textarea" rows="3" dir="ltr">' + esc(sentence) + '</textarea></div>'
    + '<label class="epub-cloze-toggle"><input type="checkbox" id="epubCardCloze" checked> جای خالی در جمله (Cloze)</label>'
    + '<div class="epub-card-chips" id="epubCardChips"></div>'
    + '<div class="epub-modal-actions">'
    + '<button type="button" class="btn btn-sm btn-ghost" id="epubCardCancel">انصراف</button>'
    + '<button type="button" class="btn btn-sm btn-ghost" id="epubCardAddLT">افزودن به حافظه بلندمدت</button>'
    + '<button type="button" class="btn btn-sm btn-primary" id="epubCardAdd">افزودن به لایتنر</button>'
    + '</div></div>';
  document.body.appendChild(overlay);
  const wordEl = overlay.querySelector('#epubCardWord');
  const transEl = overlay.querySelector('#epubCardTrans');
  const ctxEl = overlay.querySelector('#epubCardContext');
  const clozeEl = overlay.querySelector('#epubCardCloze');
  const chipsEl = overlay.querySelector('#epubCardChips');
  let dictInfo = null;
  let lookupToken = 0;
  let lookupTimer = null;

  const renderChips = () => {
    const unknown = findUnknownWords(ctxEl.value, epubIsKnownWord).slice(0, 8);
    chipsEl.innerHTML = unknown.length
      ? unknown.map(w => '<button type="button" class="epub-card-chip" data-chip-word="' + esc(w) + '">' + esc(w) + '</button>').join('')
      : '<span class="epub-card-chip-hint">کلمه ناشناخته‌ای در این جمله پیدا نشد</span>';
    chipsEl.querySelectorAll('[data-chip-word]').forEach(chip => {
      chip.onclick = () => {
        wordEl.value = chip.dataset.chipWord;
        lookupWord();
      };
    });
  };
  const lookupWord = async () => {
    const w = normalizeCardWord(wordEl.value);
    const token = ++lookupToken;
    dictInfo = null;
    if (!w) { transEl.placeholder = 'ترجمه را وارد کنید'; return; }
    transEl.placeholder = 'در حال دریافت ترجمه…';
    try {
      const transFn = typeof window.fetchTranslation === 'function' ? window.fetchTranslation : null;
      const dictFn = typeof window.fetchDictionary === 'function' ? window.fetchDictionary : null;
      const [trans, dict] = await Promise.all([
        transFn ? Promise.resolve(transFn(w)).catch(() => null) : Promise.resolve(null),
        dictFn ? Promise.resolve(dictFn(w)).catch(() => null) : Promise.resolve(null)
      ]);
      if (token !== lookupToken) return;
      dictInfo = dict || null;
      if (trans && !transEl.value.trim()) transEl.value = trans;
      transEl.placeholder = dict ? 'ترجمه' : 'ترجمه را وارد کنید';
    } catch (e) {
      if (token === lookupToken) transEl.placeholder = 'ترجمه را وارد کنید';
    }
  };
  wordEl.oninput = () => {
    clearTimeout(lookupTimer);
    if (wordEl.value.trim().length >= 2) lookupTimer = setTimeout(lookupWord, 450);
  };
  ctxEl.oninput = () => renderChips();
  overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  overlay.querySelector('#epubCardCancel').onclick = () => overlay.remove();
  renderChips();
  lookupWord();
  const addCard = async (target) => {
    const word = normalizeCardWord(wordEl.value);
    if (!word) { toast('کلمه را وارد کن', 'error'); wordEl.focus(); return; }
    const rawContext = ctxEl.value.replace(/\s+/g, ' ').trim();
    const context = clozeEl.checked ? toCloze(rawContext, word) : rawContext;
    const d = dictInfo || {};
    const meanings = Array.isArray(d.meanings) ? d.meanings : [];
    const factory = typeof window.createCard === 'function' ? window.createCard : null;
    const cardData = {
      word,
      translation: transEl.value.trim(),
      ipa: d.phonetic || d.phoneticBr || d.phoneticUs || '',
      partOfSpeech: (meanings[0] && meanings[0].partOfSpeech) || '',
      definitions: meanings.flatMap(m => m.definitions || []).slice(0, 6),
      examples: meanings.flatMap(m => m.examples || []).slice(0, 4),
      synonyms: meanings.flatMap(m => m.synonyms || []).slice(0, 6),
      audioUs: d.audioUs || '',
      audioBr: d.audioBr || '',
      context,
      source: 'EPUB: ' + (session.title || ''),
      tags: ['کتاب']
    };
    const card = factory ? factory(cardData) : Object.assign({ id: uid() }, cardData);
    const res = typeof window.repoAdd === 'function' ? window.repoAdd(card, target) : null;
    if (res && res.added) {
      try { if (typeof window.trackWordAdded === 'function') window.trackWordAdded(); } catch (e) {}
      try { if (typeof window.save === 'function') window.save(); } catch (e) {}
      toast('«' + word + '» به ' + (target === 'longTerm' ? 'حافظه بلندمدت' : 'لایتنر') + ' اضافه شد', 'success');
      overlay.remove();
      refreshUnknownWords(session);
    } else {
      toast('این کلمه از قبل در ' + (target === 'longTerm' ? 'حافظه بلندمدت' : 'کتابخانه') + ' وجود دارد', 'info');
    }
  };
  overlay.querySelector('#epubCardAdd').onclick = () => addCard('words');
  overlay.querySelector('#epubCardAddLT').onclick = () => addCard('longTerm');
}

// ── Search in book ────────────────────────────

function toggleEpubSearch(c, session) {
  const row = c.querySelector('#epubSearchRow');
  const results = c.querySelector('#epubSearchResults');
  if (!row) return;
  const willShow = row.hidden;
  row.hidden = !willShow;
  if (results) results.hidden = !willShow;
  if (willShow) {
    const input = row.querySelector('#epubSearchInput');
    if (input) { input.focus(); input.select(); }
  } else {
    clearEpubSearch(session);
    const input = row.querySelector('#epubSearchInput');
    if (input) input.value = '';
    if (results) results.innerHTML = '';
  }
}

function clearEpubSearch(session) {
  _epubSearchToken++;
  try { if (session && session.view && typeof session.view.clearSearch === 'function') session.view.clearSearch(); } catch (e) {}
}

async function runEpubSearch(session, query) {
  const resultsEl = document.getElementById('epubSearchResults');
  if (!resultsEl || !session.view) return;
  const q = String(query || '').trim();
  if (!q) { clearEpubSearch(session); resultsEl.innerHTML = ''; return; }
  const token = ++_epubSearchToken;
  resultsEl.innerHTML = '<div class="epub-search-hint">در حال جستجو…</div>';
  const items = [];
  try {
    for await (const r of session.view.search({ query: q })) {
      if (token !== _epubSearchToken || epubSession !== session) return;
      if (r === 'done') break;
      if (r && Array.isArray(r.subitems)) {
        r.subitems.forEach(s => items.push({ cfi: s.cfi, excerpt: s.excerpt || '', label: r.label || '' }));
        renderEpubSearchResults(resultsEl, items, q, session);
      }
    }
    if (token !== _epubSearchToken) return;
    if (!items.length) resultsEl.innerHTML = '<div class="epub-search-hint">نتیجه‌ای پیدا نشد</div>';
  } catch (e) {
    if (token === _epubSearchToken) resultsEl.innerHTML = '<div class="epub-search-hint">خطا در جستجو: ' + esc(errMsg(e)) + '</div>';
  }
}

function renderEpubSearchResults(resultsEl, items, q, session) {
  const re = new RegExp('(' + escapeRegExp(q) + ')', 'ig');
  resultsEl.innerHTML = items.slice(0, 80).map((it, i) => {
    const excerpt = esc(it.excerpt || '').replace(re, '<mark>$1</mark>');
    return '<button type="button" class="epub-search-item" data-epub-search-idx="' + i + '">'
      + (it.label ? '<span class="epub-search-label">' + esc(it.label) + '</span>' : '')
      + '<span class="epub-search-excerpt" dir="ltr">' + excerpt + '</span></button>';
  }).join('');
  resultsEl.querySelectorAll('[data-epub-search-idx]').forEach(btn => {
    btn.onclick = async () => {
      const it = items[Number(btn.dataset.epubSearchIdx)];
      if (!it) return;
      try { await session.view.goTo(it.cfi); } catch (e) {}
    };
  });
}

// ── Unknown words highlight & chapter vocabulary ──

function applyUnknownWordsToDoc(session, doc) {
  if (epubSession !== session || !doc || !doc.body) return;
  const prefs = _epubPrefsCache || defaultEpubPrefs();
  unwrapUnknownWords(doc.body);
  if (!prefs.unknownWords) return;
  const count = wrapUnknownWords(doc.body, epubIsKnownWord);
  const unknownBtn = document.getElementById('epubUnknownBtn');
  if (unknownBtn) unknownBtn.textContent = count ? '🔎 کلمات ناشناخته (' + count + ')' : '🔎 کلمات ناشناخته';
}

function refreshUnknownWords(session) {
  const content = epubCurrentContent(session);
  const prefs = _epubPrefsCache || defaultEpubPrefs();
  let count = 0;
  if (content && content.doc && content.doc.body) {
    unwrapUnknownWords(content.doc.body);
    if (prefs.unknownWords) count = wrapUnknownWords(content.doc.body, epubIsKnownWord);
  }
  const unknownBtn = document.getElementById('epubUnknownBtn');
  if (unknownBtn) {
    unknownBtn.classList.toggle('active', Boolean(prefs.unknownWords));
    unknownBtn.textContent = prefs.unknownWords && count ? '🔎 کلمات ناشناخته (' + count + ')' : '🔎 کلمات ناشناخته';
  }
  return count;
}

function handleUnknownWordClick(session, e) {
  if (epubSession !== session) return;
  const raw = e && e.target;
  const el = raw && raw.closest ? raw.closest('.epub-unknown-word') : null;
  if (!el) return;
  const word = el.getAttribute('data-word') || String(el.textContent || '').trim();
  if (!word) return;
  let sentence = word;
  try {
    const doc = el.ownerDocument;
    const block = el.closest('p, li, blockquote, figcaption, td, pre, h1, h2, h3, h4, h5, h6') || doc.body;
    const pre = doc.createRange();
    pre.selectNodeContents(block);
    pre.setEndBefore(el);
    const start = pre.toString().length;
    sentence = sentenceForRange(block.textContent || '', start, start + String(el.textContent || word).length, session.lang || 'en');
  } catch (err) {
    sentence = word;
  }
  openEpubAddCardModal(session, { word, context: sentence });
}

function openEpubVocabModal(session) {
  const content = epubCurrentContent(session);
  if (!content || !content.doc) { toast('محتوای فصل در دسترس نیست', 'error'); return; }
  closeEpubModals();
  const stats = computeSectionVocab(content.doc, epubIsKnownWord);
  const top = stats.unknownWords.slice(0, 80);
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay epub-modal-overlay';
  overlay.id = 'epubVocabModal';
  overlay.innerHTML = '<div class="modal epub-modal epub-vocab-modal" role="dialog" aria-modal="true">'
    + '<div class="epub-modal-head"><h3>📊 واژگان این بخش</h3><button type="button" class="btn btn-ghost btn-sm" id="epubVocabClose" aria-label="بستن">✕</button></div>'
    + '<div class="epub-vocab-stats">'
    + '<div class="epub-vocab-stat"><strong>' + stats.totalWords + '</strong><span>کل کلمات</span></div>'
    + '<div class="epub-vocab-stat"><strong>' + stats.uniqueWords + '</strong><span>کلمه یکتا</span></div>'
    + '<div class="epub-vocab-stat epub-vocab-stat-warn"><strong>' + stats.unknownWords.length + '</strong><span>ناشناخته</span></div>'
    + '</div>'
    + (top.length
      ? '<div class="epub-vocab-tools"><button type="button" class="btn btn-ghost btn-sm" id="epubVocabAll">انتخاب همه</button><button type="button" class="btn btn-ghost btn-sm" id="epubVocabNone">لغو انتخاب</button></div>'
        + '<div class="epub-vocab-list">' + top.map(it => '<label class="epub-vocab-item"><input type="checkbox" data-vocab-word="' + esc(it.word) + '" checked><span class="epub-vocab-word" dir="ltr">' + esc(it.word) + '</span><span class="epub-vocab-count">' + it.count + '×</span></label>').join('') + '</div>'
        + '<div class="epub-modal-actions">'
        + '<button type="button" class="btn btn-sm btn-ghost" id="epubVocabCancel">انصراف</button>'
        + '<button type="button" class="btn btn-sm btn-ghost" id="epubVocabToForge">⚒️ ارسال به وکب فورج</button>'
        + '<button type="button" class="btn btn-sm btn-primary" id="epubVocabAdd">➕ افزودن به لایتنر</button>'
        + '</div>'
      : '<div class="epub-toc-empty">کلمه ناشناخته‌ای در این بخش پیدا نشد 🎉</div>')
    + '</div>';
  document.body.appendChild(overlay);
  overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  overlay.querySelector('#epubVocabClose').onclick = () => overlay.remove();
  const cancelBtn = overlay.querySelector('#epubVocabCancel');
  if (cancelBtn) cancelBtn.onclick = () => overlay.remove();
  const allBtn = overlay.querySelector('#epubVocabAll');
  if (allBtn) allBtn.onclick = () => overlay.querySelectorAll('[data-vocab-word]').forEach(cb => { cb.checked = true; });
  const noneBtn = overlay.querySelector('#epubVocabNone');
  if (noneBtn) noneBtn.onclick = () => overlay.querySelectorAll('[data-vocab-word]').forEach(cb => { cb.checked = false; });
  const selectedWords = () => Array.from(overlay.querySelectorAll('[data-vocab-word]:checked')).map(cb => cb.dataset.vocabWord);
  const addBtn = overlay.querySelector('#epubVocabAdd');
  if (addBtn) addBtn.onclick = () => {
    const words = selectedWords();
    if (!words.length) { toast('کلمه‌ای انتخاب نشده', 'info'); return; }
    let added = 0;
    const factory = typeof window.createCard === 'function' ? window.createCard : null;
    words.forEach(word => {
      const cardData = { word, source: 'EPUB: ' + (session.title || ''), tags: ['کتاب', 'واژگان فصل'] };
      const card = factory ? factory(cardData) : Object.assign({ id: uid() }, cardData);
      const res = typeof window.repoAdd === 'function' ? window.repoAdd(card, 'words') : null;
      if (res && res.added) added++;
    });
    if (added) {
      try {
        if (typeof window.trackWordAdded === 'function') {
          for (let i = 0; i < added; i++) window.trackWordAdded();
        }
      } catch (e) {}
      try { if (typeof window.save === 'function') window.save(); } catch (e) {}
    }
    toast(added ? added + ' کلمه به لایتنر اضافه شد' : 'همه کلمات انتخابی از قبل در کتابخانه بودند', added ? 'success' : 'info');
    overlay.remove();
    refreshUnknownWords(session);
  };
  const forgeBtn = overlay.querySelector('#epubVocabToForge');
  if (forgeBtn) forgeBtn.onclick = () => {
    const words = selectedWords();
    if (!words.length) { toast('کلمه‌ای انتخاب نشده', 'info'); return; }
    let added = 0;
    try {
      if (typeof window.vfAddCards === 'function') {
        added = window.vfAddCards(words.map(word => ({ word, source: session.title || 'EPUB', tags: ['کتاب'] })));
      }
    } catch (e) {}
    toast(added ? added + ' کلمه به وکب فورج ارسال شد' : 'کلمات در وکب فورج موجود بودند', added ? 'success' : 'info');
    overlay.remove();
  };
}

function askAiAboutText(session, text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return;
  const prompt = 'درباره این بخش از کتاب «' + (session.title || '') + '» توضیح بده؛ اگر نکته گرامری یا واژگانی مهمی دارد بگو:\n\n"' + clean.slice(0, 1500) + '"';
  hideEpubBlockMenu();
  hideEpubSelectionToolbar();
  try { window.__epubPendingAiPrompt = prompt; } catch (e) {}
  if (window.currentTab !== 'aichat') {
    window.currentTab = 'aichat';
    if (typeof window.render === 'function') window.render();
  } else {
    try { window.__epubPendingAiPrompt = ''; } catch (e) {}
    if (typeof window._aiChatSendPrompt === 'function') window._aiChatSendPrompt(prompt);
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('keydown', handleEpubNavKey);
}
