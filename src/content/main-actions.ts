// ============================================================
// MAIN-ACTIONS.TS — Export action handlers (extracted from main.ts)
// ============================================================
// Contains the export-related action handlers and the dependencies they need.
//
// The state these handlers used to carry themselves is gone. They now drive a
// Run through run-lifecycle's interface instead of poking fields, which is what
// makes "a pending request is spent exactly once" a rule rather than a habit
// (ADR-0014). ActionDeps stays here, untouched: the export decision tree belongs
// to this module (ADR-0004), and run-lifecycle has no browser dependency.
// ============================================================

import { type ExportData, type ExportMode, exportXLSX, exportCSV } from "./exporter";
import { isEfakturPage } from "./page-context";
import { showPanel, updatePanelProgress, updatePanelError } from "./ui-badge";
import { getMultiInvoiceNumbers } from "./ui-filters";
import { postToScraper } from "./bridge";
import { debugError, debugLog, debugWarn } from "./debug";
import { getPreferences } from "./preferences";
import {
  findMissingInvoices,
  skippedInvoicesMessage,
  sweptInvoicesMessage,
} from "./scrape-result";
import { failedPeriods, finishedPeriods, missingPeriods } from "./sweep";
import { runLifecycle, type ExportFormat, type StopOptions } from "./run-lifecycle";
import { shouldConfirmBulkDownload } from "../shared/extension-preferences";

// ── Constants ────────────────────────────────────────

const SEARCH_CLICK_DELAY_MS = 100;

// ── Dependencies interface ────────────────────────────
// All browser/DOM dependencies needed by the action functions.
// Injected so tests can stub them without touching the DOM.

export interface ActionDeps {
  postToScraper: (msg: Record<string, unknown>) => void;
  showPanel: () => void;
  updatePanelProgress: (total: number, page: number, elapsed: string, status: string) => void;
  /** Render the panel in its error state (used by the stop path to report cancellation). */
  updatePanelError: (message: string) => void;
  getMultiInvoiceNumbers: () => string[];
  /**
   * True on the e-Faktur PPN grids (Keluaran, Masukan, both Retur).
   *
   * ONE predicate for both features that need it, because they need the SAME
   * four grids: the No. Faktur filter, and the year-wide export. The old bag
   * carried two names for one answer (`isEfakturPage` and `isBatchPage`), and a
   * test double could then describe a page that cannot exist — a grid where the
   * filter applies but the year-wide export does not.
   */
  isEfakturPage: () => boolean;
  /**
   * Whether a bulk download of `count` files must be confirmed first. Injected
   * because the answer comes from the popup preference, which is read
   * synchronously from the preferences snapshot.
   */
  shouldConfirmBulkDownload: (count: number) => boolean;
  /**
   * The stored export mode (raw/cleaned). It lives with the popup's
   * EXPORT_MODE_STORAGE_KEY and the storage listener that maintains it, which is
   * main.ts — so it arrives here as a function rather than as run state.
   */
  getExportMode: () => ExportMode;
  /**
   * Both writers are typed as possibly-async: `exportXLSX` must load the
   * SheetJS chunk before it can write, while `exportCSV` is synchronous and
   * needs no library. The union also lets a test double return nothing.
   */
  exportXLSX: (data: ExportData) => void | Promise<void>;
  exportCSV: (data: ExportData) => void;
}

/**
 * Shown when a stop (button or re-export) cancels a running operation:
 * the aborted run's results are rejected, so the panel must not promise
 * reusable data.
 */
export const SCRAPE_CANCELLED_MESSAGE =
  "Proses dihentikan. Ekspor dan pemeriksaan otomatis dibatalkan. Jalankan ulang untuk memperoleh data lengkap.";

/**
 * Shown when the XLSX export cannot produce a file — in practice a failed
 * load of the SheetJS chunk. The export is fire-and-forget from the click, so
 * without this the failure would be a silent no-op.
 */
export const EXPORT_XLSX_FAILED_MESSAGE =
  "Gagal membuat berkas Excel. Periksa koneksi lalu coba ekspor kembali.";

/**
 * Build a production ActionDeps that calls the real browser globals.
 *
 * `getExportMode` has no default on purpose: the export mode is not run state
 * and not something this module can discover, so a caller that forgets it
 * should fail to compile rather than silently export in the wrong mode.
 */
export function createActionDeps(getExportMode: () => ExportMode): ActionDeps {
  return {
    postToScraper,
    showPanel,
    updatePanelProgress,
    updatePanelError,
    getMultiInvoiceNumbers,
    isEfakturPage: () => isEfakturPage(),
    shouldConfirmBulkDownload: (count) =>
      shouldConfirmBulkDownload(count, getPreferences().bulkConfirmThreshold),
    getExportMode,
    exportXLSX,
    exportCSV,
  };
}

// ── Functions ────────────────────────────────────────

/**
 * Helper: find and click the search/refresh button.
 *
 * `scheduleDelay` defaults to the global setTimeout in production; tests pass
 * a stub to capture the click without touching the DOM timer.
 */
export function triggerSearch(
  scheduleDelay: (fn: () => void, ms: number) => unknown = setTimeout,
  shouldClick: () => boolean = () => true,
): void {
  const searchBtn = Array.from(document.querySelectorAll("button")).find((btn) => {
    // Ignore Cindieh's own injected buttons (they use pi-search/pi-refresh icons)
    if (btn.id?.startsWith("ch-")) return false;
    const text = btn.textContent?.toLowerCase() || "";
    const hasIcon = !!btn.querySelector(".pi-search, .pi-refresh, .pi-filter");
    return text.includes("cari") || text.includes("refresh") || hasIcon;
  }) as HTMLButtonElement;

  if (searchBtn) {
    debugLog("Triggering search via button:", searchBtn.textContent?.trim());
    scheduleDelay(() => {
      if (shouldClick()) searchBtn.click();
    }, SEARCH_CLICK_DELAY_MS);
  } else {
    debugWarn("Could not find search/refresh button");
  }
}

export function applyMultiInvoiceFilter(
  d: Record<string, unknown>[],
  deps: Pick<ActionDeps, "getMultiInvoiceNumbers" | "isEfakturPage"> = {
    getMultiInvoiceNumbers,
    isEfakturPage: () => isEfakturPage(),
  },
): Record<string, unknown>[] {
  // No. Faktur filtering exists for efaktur pages only; on other pages
  // (e.g. withholding slips) pass every row through untouched.
  if (!deps.isEfakturPage()) return d;
  const nums = deps.getMultiInvoiceNumbers();
  if (nums.length === 0) return d;
  const set = new Set(nums.map((n) => n.toLowerCase()));
  return d.filter((r) => set.has(String(r.TaxInvoiceNumber || r.LetterNumber || "").toLowerCase()));
}

/**
 * The START_SCRAPE fields a requested export format implies. On a withholding
 * page the same scrape normally ends in a bulk PDF download, so an XLSX/CSV
 * request has to say "rows only" or the sheet would arrive trailing one PDF per
 * slip. Exported because the INJECTED_READY resend in main.ts must repeat the
 * same intent when the first message was sent before the scraper existed.
 */
export function scrapeIntentForFormat(
  format: "xlsx" | "csv" | "pdf" | null,
): { skipPdf?: boolean } {
  return format && format !== "pdf" ? { skipPdf: true } : {};
}

/**
 * Start a full scrape: show the panel, retire the previous rows, and post
 * START_SCRAPE to the page world.
 *
 * Takes only the three calls a bare scrape uses, so a caller outside the export
 * path (the panel asking for data before it can compare) can supply exactly
 * those rather than a whole ActionDeps it would never touch.
 */
export function startScrape(
  deps: Pick<ActionDeps, "showPanel" | "updatePanelProgress" | "postToScraper">,
  options: { skipPdf?: boolean } = {},
): void {
  deps.showPanel();
  runLifecycle.begin("scrape");
  deps.updatePanelProgress(0, 0, "0s", "Menangkap request dari Angular...");
  deps.postToScraper({ type: "START_SCRAPE", ...options });
}

/**
 * Body of the pre-download confirmation. The threshold that decides WHETHER to
 * ask lives in the popup preference; the wording lives here, next to the flow it
 * interrupts.
 *
 * `skippedNotice` names the filtered numbers the captured data has no row for.
 * It is added to the two standing lines rather than replacing them: "not in the
 * captured rows" and "too old for Coretax to serve" are different reasons a
 * requested file can be absent from a run, and the user needs both.
 */
export function bulkDownloadConfirmMessage(count: number, skippedNotice?: string | null): string {
  const missedSection = skippedNotice ? `\n\n${skippedNotice}` : "";
  return `Anda akan mengunduh ${count} file PDF. Proses ini mungkin memakan waktu beberapa saat.${missedSection}\n\nFaktur yang sudah lama mungkin tidak bisa diunduh dan akan dilewati (skip).\n\nLanjutkan?`;
}

/**
 * What a PDF download scoped by the No. Faktur filter can be told about itself.
 *
 * A filtered list is not guaranteed to sit in the two masa the grid shows, so a
 * download that cannot find the numbers in hand sweeps the year first
 * (ADR-0045). The sweep's dialog is the download's disclosure, and these two
 * facts travel from it to the download.
 */
export interface PdfDownloadOptions {
  /**
   * The confirmation was already answered — by the year-wide sweep's own dialog
   * that this download follows. Its ≥10-file question would ask the same click
   * twice, and the flag is also what keeps the sweep from starting again: a
   * follow-up that reopened the sweep would retry a failed masa forever.
   */
  confirmed?: boolean;
  /**
   * Masa the sweep could not fetch. A requested number from one of them was
   * never searched, which is a different answer from "not in Coretax".
   */
  failedPeriods?: number;
}

/** Shown when the filter names numbers but no row matches any of them. */
export const PDF_FILTER_EMPTY_MESSAGE =
  "Tidak ada faktur yang cocok dengan filter No. Faktur.\nKosongkan filter atau periksa nomor faktur.";

/**
 * Start a bulk PDF download for the given rows: apply the No. Faktur filter,
 * confirm when the count is large, show the panel, and post START_PDF_DOWNLOAD.
 *
 * Returns false when the flow did not start — no invoice matched the filter, or
 * the user cancelled the confirmation — so the caller can tell "nothing
 * started" from "running".
 */
export function startPdfDownload(
  data: Record<string, unknown>[],
  deps: ActionDeps,
  options: PdfDownloadOptions = {},
): boolean {
  const filtered = applyMultiInvoiceFilter(data, deps);
  // Numbers the filter asked for that no captured row carries: those files would
  // just be absent from the run. The panel switches to per-file progress the
  // moment the download starts, so a panel notice could not survive — this has
  // to ride the pre-download dialog, or an alert when the threshold means no
  // dialog appears at all.
  const requested = deps.isEfakturPage() ? deps.getMultiInvoiceNumbers() : [];
  const skippedNotice = options.confirmed
    ? // The rows came from a year-wide sweep, so the answer is about the year and
      // has to name the masa the portal never delivered (ADR-0045).
      sweptInvoicesMessage(requested.length, findMissingInvoices(requested, data), options.failedPeriods ?? 0)
    : skippedInvoicesMessage(requested.length, findMissingInvoices(requested, data));

  if (filtered.length === 0) {
    // After a sweep the useful answer is the sweep's own: nothing matched, and
    // here is what that means for the numbers the user asked for.
    globalThis.alert?.(skippedNotice ?? PDF_FILTER_EMPTY_MESSAGE);
    return false;
  }

  if (!options.confirmed) {
    if (deps.shouldConfirmBulkDownload(filtered.length)) {
      const confirmed = globalThis.confirm?.(bulkDownloadConfirmMessage(filtered.length, skippedNotice));
      if (!confirmed) return false;
    } else if (skippedNotice) {
      globalThis.alert?.(skippedNotice);
    }
  } else if (skippedNotice) {
    // The count was disclosed by the sweep's dialog, but what it found is known
    // only now, and it is the one thing a multi-minute run cannot put in the
    // panel: the panel is about to be replaced by per-file progress.
    globalThis.alert?.(skippedNotice);
  }
  // Hand the request to the completion handler, which diffs it against the rows
  // that were actually downloaded to report the count. Recorded only once the run
  // is really starting, so a declined confirmation leaves nothing behind for a
  // later completion to be measured against.
  runLifecycle.begin("bulk-pdf");
  runLifecycle.noteRequestedInvoices(requested);
  deps.showPanel();
  deps.postToScraper({ type: "START_PDF_DOWNLOAD", data: filtered });
  return true;
}

/**
 * End the Run in flight, the way every stop control does it: abort it in the
 * page world, settle this world's Run, and report the cancellation in the panel.
 *
 * All three steps belong together. A cancelled run emits no completion, so
 * posting STOP_SCRAPE alone would leave `isRunning()` true forever — the panel
 * stuck on "Berhenti" and the next Ctrl+Shift+E refused — which is what the
 * keyboard stop used to do before the three steps were gathered here.
 *
 * `keepRows` is REQUIRED, because it is the one thing the stop controls disagree
 * about and the one thing they used to be cloned to get right: the toolbar
 * button's stop and the stop key drop the rows (nothing is being salvaged),
 * while an export click that doubles as a stop keeps them, so the export the
 * user actually asked for can still be produced (ADR-0022). A fourth stop
 * control therefore has one function to call and one question to answer, and it
 * cannot skip the retirement the life-cycle performs on the way through — that
 * is not a parameter, because no stop is allowed to keep a request.
 */
export function stopRun(
  deps: Pick<ActionDeps, "postToScraper" | "updatePanelError">,
  options: StopOptions,
): void {
  deps.postToScraper({ type: "STOP_SCRAPE" });
  runLifecycle.stop(options);
  deps.updatePanelError(SCRAPE_CANCELLED_MESSAGE);
}

/**
 * How many months one batch export sweeps: a whole tax year, which is the unit
 * a filing is actually prepared in.
 */
export const BATCH_MONTHS = 12;

/**
 * Body of the batch confirmation.
 *
 * The run is long enough -- measured at roughly four minutes under our own
 * pacing for a taxpayer of this size -- that starting it by accident costs a
 * wait and a stop. It says what it will do, that the panel shows progress, and
 * that it can be stopped, none of which the click itself conveys.
 *
 * The resume wording is the same function, because it is the same click: the
 * entry stays "Ekspor 1 Tahun (12 Masa)" and what changes is that the file it
 * finishes is the one a stop interrupted, not a new one. Saying so is the whole
 * disclosure — the alternative, a silent resume, would look like a fresh sweep
 * that finished suspiciously fast.
 */
export function batchConfirmMessage(resume?: { pending: number; finished: number }): string {
  if (resume) {
    return (
      `Melanjutkan ekspor satu tahun: ${resume.finished} masa sudah tersimpan, ` +
      `${resume.pending} masa tersisa akan diambil sekarang.\n\n` +
      "Panel menampilkan progres per masa, dan proses bisa dihentikan kapan saja; " +
      "berhenti lagi tidak menghilangkan masa yang sudah tersimpan.\n\n" +
      "Lanjutkan?"
    );
  }
  return (
    "Ekspor satu tahun mengambil seluruh 12 masa pajak dalam satu file.\n\n" +
    "Prosesnya bisa memakan waktu beberapa menit. Panel menampilkan progres per masa, " +
    "dan proses bisa dihentikan kapan saja.\n\n" +
    "Lanjutkan?"
  );
}

/**
 * Body of the year-wide PDF search's confirmation (ADR-0045).
 *
 * This is the same sweep as the menu's year export, started by a different
 * click, so the dialog has to say the one thing that click does not: the PDFs it
 * asked for may sit in a masa the grid is not showing, and finding them costs the
 * whole year. It also states the file count up front, because the download that
 * follows does not ask again (the sweep's dialog is its confirmation).
 */
export function pdfSweepConfirmMessage(
  count: number,
  resume?: { pending: number; finished: number },
): string {
  const found =
    count === 1
      ? "Nomor faktur yang Anda masukkan belum ada di data saat ini, jadi Cindieh mengambil seluruh 12 masa pajak untuk menemukannya, lalu mengunduh PDF-nya."
      : `${count} nomor faktur yang Anda masukkan belum tentu ada di data saat ini, jadi Cindieh mengambil seluruh 12 masa pajak untuk menemukannya, lalu mengunduh PDF hingga ${count} faktur.`;
  if (resume) {
    return (
      `Melanjutkan pencarian satu tahun: ${resume.finished} masa sudah tersimpan, ` +
      `${resume.pending} masa tersisa akan diambil sebelum PDF diunduh.\n\n` +
      `${found}\n\n` +
      "Panel menampilkan progres per masa, dan proses bisa dihentikan kapan saja; " +
      "berhenti lagi tidak menghilangkan masa yang sudah tersimpan.\n\n" +
      "Lanjutkan?"
    );
  }
  return (
    `${found}\n\n` +
    "Prosesnya bisa memakan waktu beberapa menit. Panel menampilkan progres per masa, " +
    "dan proses bisa dihentikan kapan saja.\n\n" +
    "Lanjutkan?"
  );
}

/**
 * Start a year-wide run: ONE Run that sweeps every tax period of the year.
 *
 * `purpose` is what the finished rows are FOR, and it decides the request the
 * Run carries: the menu's year export writes the spreadsheet, while a filtered
 * PDF download asks for rows only and downloads the matching PDFs itself when the
 * sweep lands (ADR-0045). Nothing else differs — the guards, the resume and the
 * posted message are one flow, so the two entries cannot drift.
 */
function startYearSweep(deps: ActionDeps, purpose: "xlsx" | "pdf"): boolean {
  if (!deps.isEfakturPage()) {
    globalThis.alert?.(
      "Ekspor satu tahun hanya tersedia di halaman e-Faktur: PPN Keluaran, PPN Masukan, atau Retur.",
    );
    return false;
  }
  if (runLifecycle.isRunning()) {
    globalThis.alert?.(
      "Masih ada proses yang berjalan. Hentikan atau tunggu sampai selesai sebelum memulai ekspor satu tahun.",
    );
    return false;
  }
  // A stopped sweep's rows are resumable: the masa it never finished are the
  // only ones worth asking for, and asking for them again as a fresh year would
  // throw away months the taxpayer already paid for in portal requests.
  const kept = runLifecycle.result();
  const pending = kept?.sweep ? missingPeriods(kept.sweep) : [];
  const resuming = pending.length > 0 && Boolean(kept?.data?.length);
  const resume = resuming
    ? {
        pending: pending.length,
        finished: kept?.sweep ? finishedPeriods(kept.sweep).length : 0,
      }
    : undefined;

  const confirmMessage =
    purpose === "pdf"
      ? pdfSweepConfirmMessage(deps.getMultiInvoiceNumbers().length, resume)
      : batchConfirmMessage(resume);
  if (!globalThis.confirm?.(confirmMessage)) return false;

  // What the finished rows are for, stated up front so the completion spends it
  // without a second click: the XLSX export, or the PDFs the filter names. The
  // PDF intent is CONFIMED — the dialog just answered for it, and a follow-up
  // that reopened the sweep could never settle a masa the portal refuses.
  runLifecycle.request(
    purpose === "pdf"
      ? { kind: "export", format: "pdf", confirmed: true }
      : { kind: "export", format: "xlsx" },
  );
  runLifecycle.begin(resuming ? "sweep-resume" : "scrape");
  deps.showPanel();
  deps.updatePanelProgress(0, 0, "0s", "Menangkap request dari Angular...");
  debugLog(
    resuming
      ? `[Cindieh] resuming ${purpose === "pdf" ? "PDF search" : "batch export"} over ${pending.length} periods`
      : `[Cindieh] starting ${purpose === "pdf" ? "PDF search" : "batch export"} over ${BATCH_MONTHS} periods`,
  );
  deps.postToScraper({
    type: "START_SCRAPE",
    skipPdf: true,
    // A resume names the masa it still needs and the year they belong to; the
    // MAIN world narrows both against the grid's own request (ADR-0018).
    ...(resuming
      ? { sweepPeriods: pending, sweepYear: kept?.filenameHint }
      : { batchMonths: BATCH_MONTHS }),
  });
  return true;
}

/**
 * Start a year-wide export: ONE Run that sweeps every tax period of the year.
 *
 * Returns false when the flow did not start -- the page does not support it, a
 * run is already in flight, or the confirmation was declined -- so the caller
 * can tell "nothing started" from "running", exactly as startPdfDownload does.
 *
 * A declined confirmation leaves nothing behind: no Run is begun and nothing is
 * posted, because no completion would ever arrive to settle one.
 *
 * When the rows on hand are a STOPPED sweep, this is the resume: only the masa
 * that never finished are requested, the kept rows and their per-masa counts
 * stay in the Run (`begin("sweep-resume")`, ADR-0023), and nothing is thrown
 * away. A sweep whose union is already whole starts fresh instead, exactly as
 * it did before resuming existed.
 */
export function startBatchExport(deps: ActionDeps): boolean {
  return startYearSweep(deps, "xlsx");
}

/**
 * The filtered PDF download that has to look across the year (ADR-0045).
 *
 * Same Run and same resume as the menu's year export, asked for by the click
 * that wants PDFs: the sweep finishes, and the completion's follow-up downloads
 * the rows the No. Faktur filter names — no spreadsheet is written, because none
 * was asked for.
 */
export function startPdfYearSweep(deps: ActionDeps): boolean {
  return startYearSweep(deps, "pdf");
}

/**
 * Whether a filtered PDF download needs the year first (ADR-0045).
 *
 * True when the filter names numbers the rows on hand do not carry AND the year
 * those rows cover is not already whole. The three consequences are the point:
 *
 * - a completed year sweep downloads straight away, because a number it does not
 *   carry really is absent from that year;
 * - a stopped or partly failed one resumes only its missing masa, which is the
 *   same resume the menu entry offers;
 * - a grid holding only the two months it shows sweeps the rest instead of
 *   reporting ten months of numbers as "not found".
 */
function pdfNeedsYearSweep(deps: ActionDeps): boolean {
  if (!deps.isEfakturPage()) return false;
  const requested = deps.getMultiInvoiceNumbers();
  if (requested.length === 0) return false;
  const held = runLifecycle.result();
  if (held?.sweep && missingPeriods(held.sweep).length === 0) return false;
  return findMissingInvoices(requested, held?.data ?? []).length > 0;
}

/**
 * What a caller already knows about the export it is asking for.
 *
 * `confirmed` is the year-wide sweep's own dialog, arriving at the download it
 * commissioned (ADR-0045). It says two things at once: the user has answered the
 * download's confirmation, and the year has already been swept — so the PDF path
 * must not sweep it again.
 */
export interface ExportActionOptions {
  confirmed?: boolean;
}

/**
 * Common export action handler shared by XLSX, CSV, and PDF.
 *
 * - If already running: stops the run and reports the cancellation, true. The
 *   rows it had collected stay usable, but the requests it carried do not
 *   (ADR-0022): this is the same stop the toolbar and the stop key run, with
 *   the row drop left out.
 * - A filtered PDF download whose numbers are not all in hand sweeps the year
 *   first and comes back here as its own follow-up (ADR-0045).
 * - If data is available: exports immediately (PDF runs its filter +
 *   confirmation flow internally), returns true — or false when that flow
 *   declined it (no invoice matched the filter, or the user cancelled the
 *   confirmation), so the caller can tell "nothing started" from "running".
 * - If no data (XLSX/CSV with a No. Faktur filter): starts a targeted scrape,
 *   true.
 * - Otherwise: records the pending format and starts a scrape, true.
 */
export function handleExportAction(
  format: ExportFormat,
  deps: ActionDeps,
  options: ExportActionOptions = {},
): boolean {
  if (runLifecycle.isRunning()) {
    // The same stop the toolbar button and the stop key run, with the row drop
    // left out: the stopped run emits no completion, so everything it owed dies
    // here (a later scrape must not be diffed against it, and a queued
    // comparison must not be spent on a later lookup's filtered subset —
    // ADR-0022), while the rows stay so the export just asked for can still be
    // produced (ADR-0027).
    stopRun(deps, { keepRows: true });
    return true;
  }

  // A filtered PDF download is the one export that cannot be answered by the
  // rows on hand alone: the grid shows two masa, the pasted list can span
  // twelve (ADR-0045). The sweep comes back through this same function with
  // `confirmed`, which is what stops it from starting another one.
  if (format === "pdf" && !options.confirmed && pdfNeedsYearSweep(deps)) {
    return startPdfYearSweep(deps);
  }

  const result = runLifecycle.result();
  if (result) {
    // PDF runs its own filtering + confirmation flow, and it reports whether it
    // actually started (nothing matched the filter, or the confirmation was
    // cancelled). Propagate that instead of reporting success unconditionally.
    if (format === "pdf") {
      const failedMasa = options.confirmed && result.sweep ? failedPeriods(result.sweep).length : 0;
      return startPdfDownload(result.data, deps, {
        confirmed: options.confirmed,
        failedPeriods: failedMasa,
      });
    }

    const exportData: ExportData = {
      data: result.data,
      fields: result.fields,
      filenameHint: result.filenameHint,
      source: result.source,
      mode: deps.getExportMode(),
      filenamePrefix: getPreferences().filenamePrefix,
      // A stopped sweep's rows are exportable on purpose, and the filename says
      // that is what they are (exporter.ts).
      partialSweep: result.partialSweep,
    };
    if (format === "xlsx") {
      // Async because the writer first loads the SheetJS chunk. Wrapped in
      // Promise.resolve so a synchronous test double is handled too.
      void Promise.resolve(deps.exportXLSX(exportData)).catch((err: unknown) => {
        debugError("Gagal mengekspor ke Excel", err);
        deps.showPanel();
        deps.updatePanelError(EXPORT_XLSX_FAILED_MESSAGE);
      });
    } else {
      deps.exportCSV(exportData);
    }
    return true;
  }

  // No data yet — check the No. Faktur filter (XLSX/CSV only, efaktur pages only)
  if (format !== "pdf" && deps.isEfakturPage()) {
    const nums = deps.getMultiInvoiceNumbers();
    if (nums.length > 0) {
      runLifecycle.begin("targeted");
      deps.showPanel();
      runLifecycle.request({ kind: "export", format });
      // Remember what was asked for: the completion handler diffs it against the
      // rows that arrive and reports the numbers Coretax has no row for.
      runLifecycle.noteRequestedInvoices(nums);
      debugLog("[Cindieh] sending SCRAPE_BY_INVOICES", nums);
      deps.postToScraper({
        type: "SCRAPE_BY_INVOICES",
        invoiceNumbers: nums,
      });
      return true;
    }
  }

  runLifecycle.request({ kind: "export", format });
  startScrape(deps, scrapeIntentForFormat(format));
  return true;
}
