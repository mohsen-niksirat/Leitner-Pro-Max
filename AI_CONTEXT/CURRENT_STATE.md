# Current State — Leitner Pro Max

## Repository State
- **Branch**: `main`
- **Base Commit**: `078a8623fd5186133a64edf4e54bbd7a7f585a37`
- **PWA / App Release Version**: `5.6.0` (aligned across `js/config.js` and `service-worker.js`).

## Recent Improvements & Bug Fixes
0. **EPUB Reader — Phase 1–3 (`js/reading/epub-*.js`, `sentences.js`, `js/vendor/foliate/`, `css/epub-reader.css`, `tests/epub.spec.js`)**:
   - New `epubreader` tab (group «خواندن»): bookshelf backed by IndexedDB keys (`epub_shelf`, `epub_file_<id>`, `epub_cover_<id>`, `epub_progress_<id>`, `epub_notes_<id>`, `epub_prefs`) via `epub-store.js`; book blobs stay out of `S` state snapshots.
   - `epub-engine.js` wraps vendored foliate-js (`view.js` + `epub.js`, `paginator.js`, `mobi.js`, `fb2.js`, `comic-book.js`, `vendor/zip.js`, `vendor/fflate.js`, pinned commit `78914aef`) with metadata normalization and a `transformTarget` HTML sanitizer (strips scripts, iframes, `on*` handlers, `javascript:` URLs).
   - Reader view: `<foliate-view>` with TOC drawer, progress bar, font size (A−/A+) and page/scroll flow toggle persisted in `epub_prefs`, CFI progress saved debounced to IndexedDB, arrow-key page navigation, cleanup via `closeEpubSession()` when leaving the tab.
   - Focus Mode (`epub-focus.js` `EpubFocusController`): block-by-block reading (p/li/blockquote/figcaption/td/pre; headings skipped), dim or highlight styles, ↑/↓/j/k navigation, `Space` block menu, `1` highlight, `2` note, `3` sentence mode, `Esc` exit; click/tap activates blocks (second tap opens the block menu); scrolling via `renderer.scrollToAnchor(el)`.
   - Sentence Split (`sentences.js`): `Intl.Segmenter` sentence ranges with regex + abbreviation fallback, `wrapSentences`/`unwrapSentences` wrap sentence ranges across inline markup into `.epub-focus-sentence` spans; sentence bar offers translate sentence, add word (with sentence context + cloze), TTS and Ask AI.
   - Highlights & notes: selection toolbar (translate / add to Leitner / highlight / note) positioned from the iframe selection rect; annotations stored in `epub_notes_<id>` (CFI, text, note, color) and rendered through `view.addAnnotation` + `Overlayer.highlight`; `show-annotation` opens the note editor; notes list modal supports go-to and delete.
   - Add to Leitner modal: prefills word/sentence, shows unknown-word chips (`findUnknownWords` + `FREQ_T1` + `wordExists`/repo `exists`), async dictionary/translation enrichment, cloze toggle, adds via `repoAdd(createCard(...), 'words'|'longTerm')` with `source: 'EPUB: <title>'` and `tags: ['کتاب']`.
   - In-book search: `view.search({ query })` results list with excerpts, click-to-jump, clear via `view.clearSearch()`.
   - Phase 3: unknown-word highlighting (`epub-vocab.js` `wrapUnknownWords`/`unwrapUnknownWords`/`computeSectionVocab`; toolbar toggle persisted as `epub_prefs.unknownWords`, click on an unknown word opens the add-card modal with sentence context, highlights refresh after adding cards); per-chapter vocabulary modal (total/unique/unknown stats, checkbox list, batch add to Leitner or send to VocabForge via `vfAddCards`); Ask-AI from block menu / sentence bar (`window.__epubPendingAiPrompt` + `ai-manager.js` `window._aiChatSendPrompt`, consumed after `init()`); `.epub` accepted in the import tab (`js/vocabulary/import.js` extracts text via `openEpubBook` + `section.createDocument()`).
   - `js/storage/indexeddb.js` gained `idbDelete(key)`. New `tests/unit/epub.test.js` and `tests/unit/sentences.test.js` (8 unit suites total) and `tests/epub.spec.js` E2E (5 tests: phase 1, phase 2, phase 3 unknown words/vocab/Ask-AI, import-tab EPUB extraction, mobile viewport).
1. **High-Precision PDF Word Layer (`js/pdf/reader.js`, `css/reading.css`, `js/core/dependencies.js`)**:
   - Replaced the conflicting dual text layer implementation with `buildPdfWordLayer(textContent, viewport, textLayer)`, which merges kerned PDF text fragments on the same baseline and renders each word as an individually positioned `<span class="pdf-word-span" data-word="...">` using percentage-locked coordinates (`left%`, `top%`, `width%`, `height%`).
   - Added high-DPI (`devicePixelRatio`) canvas rendering, zoom controls (`−`, `100%`, `＋`), instant single-click lookup toggle (`⚡ کلیک آنی`), and in-canvas word search with match cycling.
   - Removed duplicate `extractPdfTextPages` call during `openPDF(file)` and configured minified `pdf.worker.min.js`.
2. **Non-Blocking Boot & Sidebar Initialization (`index.html`, `js/core/boot.js`)**:
   - Made Google Fonts loading non-render-blocking (`media="print" onload="this.media='all'"`) and deferred `#hamBtn` visibility until `bootApp()` finishes wiring navigation handlers.
3. **Design System, Dark/Light Theme Tokens & Fluid Motion (`css/*.css`)**:
   - Unified semantic theme tokens (`--accent-gradient`, `--sidebar-bg`, `--sidebar-border`, `--spring`) across all 7 themes (`dark`, `light`, `ocean`, `forest`, `sunset`, `lavender`, `high-contrast`).
   - Eliminated hardcoded purple gradients/glows (`#7c6cf0`, `rgba(108,92,231,...)`) and duplicate CSS rule blocks in `css/base.css` and `css/learning.css`.

## Observed Technical & Build Status
- **Syntax Check**: Passing (`npm run syntax`)
- **Unit Test Suite**: Passing (`npm run test:unit` — 8/8 test files passed: `contracts.test.js`, `epub.test.js`, `modules.test.js`, `performance.test.js`, `repositories.test.js`, `runtime-guards.test.js`, `sentences.test.js`, `services.test.js`).
- **Playwright E2E Verification**:
  - `tests/pdf.spec.js`, `tests/pdf-hit-test.spec.js`, `tests/pdf-selection.spec.js`: 7/7 passing.
  - `tests/epub.spec.js`: 5 tests passing — Phase 1 (import, shelf, reader, sanitizer, TOC, font size, persistence), Phase 2 (focus mode, sentence split, add to Leitner, highlight/note, notes modal, search), Phase 3 (unknown words, chapter vocab modal, Ask AI), import-tab EPUB extraction, and mobile-viewport smoke.
  - `tests/smoke.spec.js`: Full tab navigation (including `epubreader`) and review workflow verified.
