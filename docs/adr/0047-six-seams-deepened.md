# Six seams deepened after the architecture review

Status: Accepted
Date: 2026-12-17

## Context

The December 2026 architecture review walked the codebase for shallow modules — interfaces nearly as wide as their implementations, decisions smeared across callers, and knowledge leaking across seams — and applied the deletion test to each suspect. Six candidates survived scrutiny; three areas were investigated and deliberately left alone (Run outcome in `run-lifecycle.ts` + `completion-intake.ts`, the item and period loops, and the declared tables in `page-context.ts`, `extension-preferences.ts` and `grid-request.ts`, which are deep declarations rather than behaviour surfaces). This ADR records the six deepenings so future reviews do not re-suggest them, and keeps the settled ADR behaviours they touch explicitly in force.

## Decision

1. **The toolbar Surface owns its buttons.** `button-state.ts` — eleven getter/setter pairs that existed only to break a `ui.ts` ↔ `ui-badge.ts` cycle — is deleted. The module that paints the toolbar buttons (`ui.ts`) now owns their references and their running-state painting behind `setToolbarRunning`; `ui-badge.ts` keeps stats, status text and the failure list and no longer picks a button per Grid kind. This completes ADR-0033 (one owner per Surface); ADR-0025's entry-point naming is untouched.

2. **Captured Grid request and filter state live in one MAIN-world holder.** `scraper-state.ts` owns the captured Grid request and its one-shot subscribers (two-phase store/publish, preserving the order where the reference search observes a capture before waiters wake), the extension filter state (read by the XHR patches as a per-send snapshot — the live record is never handed across the seam again), the Referensi exact filter's token ownership, and the No. Faktur hold-aside, cleared by one `clear()`. `installScraper` derives the `CaptureContext` halves (ADR-0035 names preserved) and the patch/reference-search deps from the holder; the `ScraperEnv` seam (ADR-0038) is unchanged externally.

3. **A Period sweep reads a captured Grid request once.** `readCapturedGridRequest` in `scrape-batch.ts` parses the body a single time and the reading answers the scope verdict, the Sweep's plan (fresh or Resume narrowing), the year, the per-period overrides and the filename hint. The twelve primitives and their caller-side sequencing are gone; `periodPrefix`/`periodCode` are internal. The fact/wording split (`reading.filters` → `describeSweepFilters`) and the log-before-refuse line are preserved, as are ADR-0019's measured refusal, ADR-0041's whole names, ADR-0043's list-shaped period values and ADR-0044's year-as-is case.

4. **The isolated half of a Referensi search is its own module.** `reference-search-ui.ts` owns starting a search (normalise; busy check ahead of the empty value), the hand-back from a panel row (close panel, fill toolbar input else grid input, start — replacing `ui-panel.searchReference`'s CustomEvent forwarder), one busy-suppression rule for progress/ready/error reports (the `busy` error excepted), and the ready wording by mode/truncation/count. `main.ts`'s dispatcher is a thin adapter. The MAIN-world search (`reference-search-run.ts`, ADR-0046) is unchanged; one pinned behaviour survives the move: a start still posts while a Run owns the page, so MAIN remains the one place that refuses a search outright and its busy sentence is shown.

5. **Result-sheet Export has one seam.** `result-export.ts` owns, for both tabs: filename, schema-derived number formats (ADR-0030), the CSV/XLSX choice, the lazy SheetJS load (ADR-0013) and the failure sentence. Tabs keep only their guard, rows, basename and sheet name. `downloadXLSXFile` gained an injectable loader so tests substitute a fake SheetJS adapter. Grid Export (`exportXLSX`/`exportCSV`/`processData`) remains the separate concept it already was.

6. **The portal search-button question is answered once.** Pure `search-button.ts` (`isPortalSearchButton`) is shared by both worlds — the union vocabulary (`cari`/`search`/`refresh`, `pi-search`/`pi-refresh`/`pi-filter`), keeping MAIN's `search` because that copy already ships live in the page. Each world keeps its own adapter: `search-trigger.ts` in the isolated world (find, wait, click only if the caller's guard still allows at click time) and paginator-first eliciting in `scraper-intercept.ts`. `triggerSearch` left `main-actions.ts`.

## Consequences

- No behaviour change was intended or shipped: wording, refusals, request counts and filenames are preserved, and the set was verified against the live portal (17 Dec 2026) after the refactor.
- Test surfaces moved to the deepened interfaces: each new module has its own suite (`scraper-state`, `reference-search-ui`, `result-export`, `search-button`, `search-trigger`, `ui-toolbar`), the old primitive/exporter-writer suites were retargeted (replace, don't layer), and coverage rose enough to raise the ratchet floors to 95.5/90.5/94.8/96.6.
- The failure modes these deepenings remove are structural, not incidental: a forgotten field in a hand-written clear list, a live record mutated under the install wiring, a body re-parsed per question, and two drifting copies of one portal-button question can no longer be reintroduced locally — reintroducing any of them means re-splitting a module named here.
