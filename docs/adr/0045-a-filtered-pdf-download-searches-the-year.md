# A filtered PDF download searches the year, not the two months on screen

The No. Faktur filter takes a list of invoice numbers from the Wajib Pajak's own
records, and that list is usually a month's, a quarter's, or a year's work. The
grid it is pasted into shows **two masa at a time**. So a filtered PDF download
could only ever serve the numbers that happened to sit in those two months: the
rest were reported as "tidak ada di data yang sudah diambil" while the files
existed, one `TD.007MM` code away.

The alternative — asking the portal for one invoice number at a time — was
measured and does not work. `inputinvoice/list` carries the number as its only
filter, and the portal **silently re-applies the grid's default masa**, so a
targeted request for a January invoice answers with the default month. That is
also why the targeted lookup (`SCRAPE_BY_INVOICES`) is not a cross-month
mechanism, and why it is not used for PDF (the numbers filter ROWS there, they do
not become requests).

What does work is already built: the year-wide sweep (ADR-0018, ADR-0044). One
Run asks the grid for every masa of the year, into one accumulator, with the
per-masa counts that say what arrived.

Decision:

1. **On an e-Faktur grid, a PDF download whose filter names numbers the rows on
   hand do not carry sweeps the year first.** The numbers are then a filter over
   the whole year's rows, and only the matches are downloaded. This is the one
   export the rows on hand cannot answer, because the rows on hand are two
   months by construction.
2. **The sweep is the same Run as the menu's year export, with a different
   intent.** `startBatchExport` and the PDF entry share one flow
   (`startYearSweep`); the intent decides what the finished rows are for: the
   spreadsheet, or the PDFs. A PDF request therefore writes **no XLSX** — it asks
   for rows only (`skipPdf`) and downloads the filtered rows on completion.
3. **The completion hands the download back as a follow-up, already confirmed.**
   `runLifecycle.request({ kind: "export", format: "pdf", confirmed: true })` is
   spent by `applyReport`, which calls the same export decision tree the buttons
   use. `confirmed` does two things: the ≥10-file dialog is not asked a second
   time (the sweep's dialog disclosed the count), and the PDF path does **not**
   start another sweep. Without the second, a masa the portal keeps refusing
   would be retried forever, one 12-masa run after another.
4. **The sweep is skipped when it cannot add an answer.** If the rows on hand
   already carry every number the filter names, the download starts immediately;
   if they carry a COMPLETE year sweep, a number they do not carry really is
   absent from that year, and the download reports it skipped. A stopped or
   partly failed year resumes only its missing masa — the same resume the menu
   entry offers.
5. **The notice distinguishes absent from unknown.** After a year-wide search a
   number is absent from the whole year (`sweptInvoicesMessage`), except when a
   masa FAILED: that month was never searched, so a number from it is unknown,
   and the notice says so rather than telling the user a file does not exist
   (ADR-0023 treats a failed masa as resumable for exactly this reason).

Consequences:

- A pasted Jan–Dec list downloads Jan–Dec PDFs from one click, on any e-Faktur
  PPN grid. The dialog says the year is being fetched, why, how many files at
  most, and that it can be stopped.
- A single number from the month already on screen still costs the dialog, but
  not the sweep: the two months on hand answer it (rule 4).
- Stopping the sweep is the ordinary stop: the Run is salvaged (ADR-0020), the
  pending PDF export is retired (ADR-0022), and **nothing downloads by itself**.
  The kept masa are resumable, and the same filter click resumes them.
- The number of portal requests is the sweep's, not the filter's: twelve (or
  one, on a grid already showing the year, ADR-0044) before the first PDF. That
  is why the dialog exists and why the resume uses the masa that already
  finished.
- The PDF run itself is unchanged: it replaces the reusable rows with the rows
  it downloaded, and drops the sweep counts with them (ADR-0023), so a later
  click starts from what it holds rather than pretending the subset is a year.
- A withheld spreadsheet is a feature, not an omission: the click asked for
  PDFs, and a file nobody requested is a surprise in the Downloads folder.
- The follow-up reuses the sweep's captured grid request, the same
  `lastCaptured` every bulk PDF uses. The sweep itself would still run without it
  (it subscribes to the next capture), so a lost capture store makes the sweep
  finish and only THEN fails the download with "Tidak ada data request yang
  tersimpan" — the failure this feature shipped with once, pinned now by
  `scraper-install.unit.test.ts`.
