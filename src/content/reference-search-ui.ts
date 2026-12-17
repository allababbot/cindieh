// ============================================================
// REFERENCE-SEARCH-UI.TS — the isolated world's half of a
// Referensi search (ADR-0046)
// ============================================================
// The search itself lives in the MAIN world (reference-search-run.ts,
// unchanged): it probes with an exact match and otherwise scans the
// shown scope on the client. This module is everything THIS world
// owns around it, gathered in one place:
//
//   - starting a search: normalise the value, post it, and — only
//     when the box was cleared — ask the portal grid to refresh so
//     it reloads unfiltered. The busy rule comes first: while a Run
//     owns the page a clear must not click Cari into it, and the
//     guard is re-checked at click time because a Run can start
//     during the click delay. The message still goes out while
//     busy, so the MAIN world remains the one place that refuses a
//     search outright (its busy sentence is shown by handleError).
//   - handing a reference back from a panel row: close the panel,
//     fill the injected Referensi filter (toolbar box first, grid
//     column second), then start the search. This replaces the
//     ui-panel.searchReference CustomEvent forwarder.
//   - reporting what MAIN says, under ONE busy-suppression rule:
//     while a Run owns the page, progress and ready reports are
//     dropped (a stale report must neither click Cari nor overwrite
//     the Run's status line), and an error is dropped too except
//     the `busy` refusal, which answers a search the user just
//     asked for. Five call-site checks became this one rule.
//   - the ready wording, by mode / truncation / count.
//
// main.ts keeps only the wiring: it hands this module the bridge,
// the Run, the badge's status line and the deferred search-button
// trigger (search-trigger.ts), and its dispatcher becomes a thin
// adapter that forwards each report here.
// ============================================================

import { normalizeReferenceSearchValue } from "./reference-search";
import type { ReferenceSearchTruncation } from "./scraper-types";
import { postToScraper } from "./bridge";
import { runLifecycle } from "./run-lifecycle";
import { updatePanelStatus } from "./ui-badge";
import { closePanel } from "./ui-panel";
import { triggerSearch } from "./search-trigger";

/** The injected Referensi input, as the hand-back needs it. */
export interface ReferenceInputLike {
  value: string;
  dispatchEvent(event: Event): boolean;
}

/** Everything this world needs that is not its own. */
export interface ReferenceSearchUiDeps {
  postToScraper: (msg: Record<string, unknown>) => void;
  /** True while a Run owns the page — the busy rule reads this. */
  isRunning: () => boolean;
  /** Write one line into the badge panel's status. */
  updateStatus: (message: string) => void;
  /**
   * Ask the portal grid to reload its search, deferred with a
   * click-time idle guard (search-trigger.ts). Called when a search
   * is ready, and when the box was cleared.
   */
  refreshGrid: () => void;
  /** Close the panel overlay (the hand-back's first step). */
  closePanel: () => void;
  /** The injected Referensi filter input: toolbar box, else grid column. */
  findReferenceInput: () => ReferenceInputLike | null;
}

/** A progress report from the MAIN world, as this world reads it. */
export interface ReferenceSearchProgressReport {
  value: string;
  scanned: number;
}

/** A finished search's report (ADR-0046). */
export interface ReferenceSearchReadyReport {
  value: string;
  mode: "equals" | "client";
  count: number | null;
  scanned: number;
  truncation: ReferenceSearchTruncation;
}

/** A refused/failed search's report. */
export interface ReferenceSearchErrorReport {
  message: string;
  reason?: string;
}

/**
 * The ready wording, by mode, truncation and count.
 *
 * A zero count is a miss the grid shows as an empty result — unless
 * the scan came up short, where zero matches in the rows pulled prove
 * nothing about the rows never reached. The wording names the bound
 * that fired: the scan cap (narrowing the masa is the remedy) or a
 * server-side short fetch (narrowing would not change it).
 */
export function referenceSearchReadyMessage(report: ReferenceSearchReadyReport): string {
  const { value, mode, count, scanned, truncation } = report;
  if (mode === "client" && truncation === "cap") {
    return count === 0
      ? `Referensi "${value}" tidak ditemukan dalam ${scanned} baris yang diperiksa, tetapi pencarian berhenti di batas pencarian — hasil mungkin belum lengkap. Persempit dengan memilih masa pajak.`
      : `Referensi "${value}": ${count} baris ditemukan, tetapi pencarian berhenti setelah ${scanned} baris diperiksa (batas pencarian). Hasil mungkin belum lengkap — persempit dengan memilih masa pajak.`;
  }
  if (mode === "client" && truncation === "server") {
    return count === 0
      ? `Referensi "${value}" tidak ditemukan dalam ${scanned} baris yang diperiksa, tetapi portal mengirim lebih sedikit baris dari totalnya — hasil mungkin belum lengkap.`
      : `Referensi "${value}": ${count} baris ditemukan dari ${scanned} baris yang diperiksa, tetapi portal mengirim lebih sedikit baris dari totalnya. Hasil mungkin belum lengkap.`;
  }
  if (count === 0) {
    return `Referensi "${value}" tidak ditemukan.`;
  }
  if (mode === "client") {
    return `Referensi "${value}": ${count} baris ditemukan.`;
  }
  return `Referensi "${value}" ditemukan.`;
}

/** One instance of the isolated half: start, hand back, and report handling. */
export interface ReferenceSearchUi {
  /** Normalise and start a search; a cleared box also refreshes the grid (busy-guarded). */
  start(value: string): void;
  /** Close the panel, fill the Referensi filter, and search for the row's reference. */
  handBack(reference: string): void;
  handleProgress(report: ReferenceSearchProgressReport): void;
  handleReady(report: ReferenceSearchReadyReport): void;
  handleError(report: ReferenceSearchErrorReport): void;
}

export function createReferenceSearchUi(deps: ReferenceSearchUiDeps): ReferenceSearchUi {
  function start(value: string): void {
    const normalized = normalizeReferenceSearchValue(value);
    postStart(normalized);
  }

  function postStart(normalized: string): void {
    deps.postToScraper({ type: "START_REFERENCE_SEARCH", value: normalized });

    // Clearing is the one case that goes straight to the click: the MAIN
    // world has dropped its filter and cache, and the portal reloads
    // unfiltered. Never into a Run — the busy check comes BEFORE the
    // empty value, because a Run owns the filter a clear would delete
    // and the grid request its next page is waiting on. The deferred
    // trigger re-checks at click time (ADR-0046).
    if (normalized === "" && !deps.isRunning()) {
      deps.refreshGrid();
    }
  }

  function handBack(reference: string): void {
    // The panel closes first, because the grid it would filter is behind it.
    deps.closePanel();

    const input = deps.findReferenceInput();
    if (input) {
      input.value = reference;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }

    start(reference);
  }

  function handleProgress(report: ReferenceSearchProgressReport): void {
    if (deps.isRunning()) return;
    deps.updateStatus(`Mencari Referensi "${report.value}"... ${report.scanned} baris diperiksa.`);
  }

  function handleReady(report: ReferenceSearchReadyReport): void {
    if (deps.isRunning()) return;
    // The search has its answer: ask the portal grid to show it. In
    // `equals` mode the server filter the MAIN world left in place
    // does the showing; in `client` mode the scanned matches are
    // served into that same request (ADR-0046). The refresh is the
    // deferred, click-time-guarded trigger — a Run starting inside
    // the delay still stops the click.
    deps.refreshGrid();
    deps.updateStatus(referenceSearchReadyMessage(report));
  }

  function handleError(report: ReferenceSearchErrorReport): void {
    // A refusal (`busy`) answers a search asked FOR while a Run owns
    // the page, so it must still be shown; any other error belongs to
    // a search the Run already cancelled and would overwrite its
    // status line (ADR-0046).
    if (deps.isRunning() && report.reason !== "busy") return;
    deps.updateStatus(String(report.message));
  }

  return { start, handBack, handleProgress, handleReady, handleError };
}

/**
 * The production instance: the bridge, the Run, the badge's status
 * line, the deferred search-button trigger and the panel's close —
 * wired once, here, so main.ts only forwards.
 */
export const referenceSearchUi: ReferenceSearchUi = createReferenceSearchUi({
  postToScraper,
  isRunning: () => runLifecycle.isRunning(),
  updateStatus: updatePanelStatus,
  refreshGrid: () => triggerSearch(undefined, () => !runLifecycle.isRunning()),
  closePanel,
  findReferenceInput: () =>
    (document.getElementById("ch-toolbar-filter-reference") as HTMLInputElement | null) ||
    (document.getElementById("ch-grid-filter-reference") as HTMLInputElement | null),
});

/**
 * Hand a panel row's reference back to the portal grid — the tabs'
 * `searchReference` dependency. Thin by design: the behaviour
 * (close, fill, start) is the module's handBack.
 */
export function searchReferenceFromPanel(reference: string): void {
  referenceSearchUi.handBack(reference);
}
