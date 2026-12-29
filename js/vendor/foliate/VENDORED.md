# foliate-js (vendored)

Source: https://github.com/johnfactotum/foliate-js
Pinned commit: `78914aef4466eb960965702401634c2cb348e9b1`
License: MIT (see `LICENSE` in this folder)

Files copied: `view.js`, `epub.js`, `epubcfi.js`, `paginator.js`, `fixed-layout.js`,
`overlayer.js`, `progress.js`, `search.js`, `text-walker.js`, `mobi.js`, `fb2.js`,
`comic-book.js`, `tts.js`, `vendor/zip.js`, `vendor/fflate.js`.

`pdf.js` and `vendor/pdfjs/` are intentionally omitted: PDF files are handled by
Leitner's own PDF reader (`js/pdf/`), and `js/reading/epub-engine.js` rejects PDF
input before `makeBook()` is called.

To update: replace these files with the same set from a newer commit, re-run the
EPUB Playwright spec, and update the pinned commit above.
