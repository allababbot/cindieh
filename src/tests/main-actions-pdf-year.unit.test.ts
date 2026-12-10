// Unit tests for the cross-period PDF download in main-actions.ts (ADR-0045).
//
// The portal's grid shows two masa while a pasted No. Faktur list can span
// twelve, so a filtered PDF download that cannot find its numbers in hand asks
// for the whole year first — the same sweep the menu's year export runs, with
// the download as its follow-up instead of a spreadsheet. What matters here is
// the seam: when the year is NOT swept (rows in hand already answer, or the year
// is already whole), when it is, and that the follow-up cannot start a second
// sweep on a masa the portal keeps failing.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../content/ui-filters", () => ({
  getMultiInvoiceNumbers: () => [],
}));
vi.mock("../content/run-lifecycle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../content/run-lifecycle")>();
  return { ...actual, runLifecycle: actual.createRunLifecycle() };
});

import {
  handleExportAction,
  pdfSweepConfirmMessage,
  startPdfYearSweep,
  PDF_FILTER_EMPTY_MESSAGE,
  type ActionDeps,
} from "../content/main-actions";
import { runLifecycle } from "../content/run-lifecycle";
import { sweepOf, type PeriodCount } from "../content/sweep";
import type { ExportMode } from "../content/exporter";
import type { ScrapeComplete } from "../content/scraper-types";

/** The twelve codes of one year, oldest first. */
const YEAR_PLAN = Array.from({ length: 12 }, (_, i) => `TD.007${String(i + 1).padStart(2, "0")}`);

function makeDeps(overrides: Partial<ActionDeps> = {}): ActionDeps {
  return {
    postToScraper: vi.fn(),
    showPanel: vi.fn(),
    updatePanelProgress: vi.fn(),
    updatePanelError: vi.fn(),
    getMultiInvoiceNumbers: vi.fn(() => ["INV-001"]),
    isEfakturPage: vi.fn(() => true),
    shouldConfirmBulkDownload: vi.fn(() => true),
    getExportMode: vi.fn<() => ExportMode>(() => "cleaned"),
    exportXLSX: vi.fn(),
    exportCSV: vi.fn(),
    ...overrides,
  };
}

/** Put reusable rows in the Run, the way a finished scrape would. */
function seedRows(rows: Record<string, unknown>[], overrides: Partial<ScrapeComplete> = {}): void {
  runLifecycle.begin("scrape");
  runLifecycle.complete({
    type: "SCRAPE_COMPLETE",
    data: rows,
    fields: ["TaxInvoiceNumber"],
    total: rows.length,
    pages: 1,
    elapsed: "1s",
    source: "INPUT_TAX",
    ...overrides,
  });
}

/** Put a year sweep in the Run, with per-masa counts the resume reads. */
function seedSweep(
  counts: PeriodCount[],
  rows: Record<string, unknown>[],
  overrides: Partial<ScrapeComplete> = {},
): void {
  runLifecycle.begin("scrape");
  runLifecycle.complete({
    type: "SCRAPE_COMPLETE",
    data: rows,
    fields: ["TaxInvoiceNumber"],
    total: rows.length,
    pages: 1,
    elapsed: "1s",
    source: "INPUT_TAX",
    filenameHint: "2026",
    periods: sweepOf(counts, YEAR_PLAN),
    ...overrides,
  });
}

/** A whole year, every masa fetched. */
function wholeYear(rows: number): PeriodCount[] {
  return YEAR_PLAN.map((period) => ({ period, rows: YEAR_PLAN.indexOf(period) === 0 ? rows : 0 }));
}

function postedTypes(deps: ActionDeps): string[] {
  return vi.mocked(deps.postToScraper).mock.calls.map((call) => String(call[0]?.type));
}

beforeEach(() => {
  runLifecycle.reset();
  vi.stubGlobal("confirm", vi.fn(() => true));
  vi.stubGlobal("alert", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── The dialog ────────────────────────────────────────────────────────────────

describe("pdfSweepConfirmMessage", () => {
  it("says why the year is needed, how many files, and that it can be stopped", () => {
    const message = pdfSweepConfirmMessage(3);
    expect(message).toContain("12 masa pajak");
    expect(message).toContain("3 nomor faktur");
    expect(message).toMatch(/beberapa menit/i);
    expect(message).toMatch(/dihentikan/i);
  });

  it("names one number as one, not as a count of one", () => {
    expect(pdfSweepConfirmMessage(1)).toContain("Nomor faktur yang Anda masukkan");
  });

  it("keeps the resume wording: what is saved, and that a stop does not take it", () => {
    const message = pdfSweepConfirmMessage(2, { pending: 10, finished: 2 });
    expect(message).toContain("2 masa sudah tersimpan");
    expect(message).toContain("10 masa tersisa");
    expect(message).toMatch(/tidak menghilangkan masa yang sudah tersimpan/i);
  });
});

// ── When the year is swept ────────────────────────────────────────────────────

describe("handleExportAction - filtered PDF across periods", () => {
  it("sweeps the whole year when nothing is in hand yet, and asks for NO spreadsheet", () => {
    const deps = makeDeps();

    expect(handleExportAction("pdf", deps)).toBe(true);

    expect(deps.postToScraper).toHaveBeenCalledTimes(1);
    expect(deps.postToScraper).toHaveBeenCalledWith({
      type: "START_SCRAPE",
      skipPdf: true,
      batchMonths: 12,
    });
    // The click wanted PDFs; writing an XLSX beside them is not part of it.
    expect(runLifecycle.pendingExport()).toBe("pdf");
    expect(runLifecycle.isRunning()).toBe(true);
    expect(deps.showPanel).toHaveBeenCalled();
    expect(deps.exportXLSX).not.toHaveBeenCalled();
  });

  it("does not use the targeted per-number lookup, which the portal answers for the default masa only", () => {
    const deps = makeDeps({ getMultiInvoiceNumbers: vi.fn(() => ["INV-001", "INV-404"]) });

    handleExportAction("pdf", deps);

    expect(postedTypes(deps)).not.toContain("SCRAPE_BY_INVOICES");
  });

  it("starts nothing when the year search is declined", () => {
    vi.stubGlobal("confirm", vi.fn(() => false));
    const deps = makeDeps();

    expect(handleExportAction("pdf", deps)).toBe(false);

    expect(deps.postToScraper).not.toHaveBeenCalled();
    expect(runLifecycle.isRunning()).toBe(false);
    expect(runLifecycle.pendingExport()).toBeNull();
  });

  it("downloads straight away when the rows in hand already carry every number", () => {
    seedRows([{ TaxInvoiceNumber: "INV-001" }]);
    const deps = makeDeps();

    expect(handleExportAction("pdf", deps)).toBe(true);

    expect(postedTypes(deps)).toEqual(["START_PDF_DOWNLOAD"]);
    // A year sweep would spend minutes to find what is already here.
    expect(vi.mocked(globalThis.confirm as unknown as () => boolean)).toHaveBeenCalledWith(
      expect.stringContaining("file PDF"),
    );
  });

  it("sweeps when only SOME numbers are in hand", () => {
    seedRows([{ TaxInvoiceNumber: "INV-001" }]);
    const deps = makeDeps({ getMultiInvoiceNumbers: vi.fn(() => ["INV-001", "INV-007"]) });

    handleExportAction("pdf", deps);

    expect(deps.postToScraper).toHaveBeenCalledWith(
      expect.objectContaining({ type: "START_SCRAPE", batchMonths: 12 }),
    );
  });

  it("does NOT sweep a number a COMPLETE year already answers: it reports it skipped", () => {
    seedSweep(wholeYear(1), [{ TaxInvoiceNumber: "INV-999" }]);
    const deps = makeDeps();

    handleExportAction("pdf", deps);

    // The year was already asked for; sweeping it again cannot produce a row.
    expect(postedTypes(deps)).not.toContain("START_SCRAPE");
    expect(globalThis.alert).toHaveBeenCalledWith(expect.stringContaining("INV-001"));
  });

  it("resumes a stopped year for the missing masa only, then downloads", () => {
    // A stop after the first masa: one count, and the plan still says twelve.
    seedSweep([{ period: "TD.00701", rows: 1 }], [{ TaxInvoiceNumber: "INV-001" }], {
      cancelled: true,
      periods: sweepOf([{ period: "TD.00701", rows: 1 }], YEAR_PLAN),
    });
    const deps = makeDeps({ getMultiInvoiceNumbers: vi.fn(() => ["INV-007"]) });

    expect(handleExportAction("pdf", deps)).toBe(true);

    expect(deps.postToScraper).toHaveBeenCalledWith({
      type: "START_SCRAPE",
      skipPdf: true,
      sweepPeriods: YEAR_PLAN.slice(1),
      sweepYear: "2026",
    });
    // The kept masa are still there for the union, not thrown away for a fresh year.
    expect(runLifecycle.result()?.data).toEqual([{ TaxInvoiceNumber: "INV-001" }]);
  });

  it("leaves the ordinary empty-filter PDF download alone: it only reads the grid", () => {
    const deps = makeDeps({ getMultiInvoiceNumbers: vi.fn(() => []) });

    handleExportAction("pdf", deps);

    expect(deps.postToScraper).toHaveBeenCalledWith({ type: "START_SCRAPE" });
    expect(runLifecycle.pendingExport()).toBe("pdf");
  });

  it("does not sweep on a page that has no year export", () => {
    const deps = makeDeps({ isEfakturPage: vi.fn(() => false) });

    handleExportAction("pdf", deps);

    expect(deps.postToScraper).toHaveBeenCalledWith({ type: "START_SCRAPE" });
  });
});

// ── The follow-up the sweep owes ──────────────────────────────────────────────

describe("the year sweep's PDF follow-up", () => {
  /** The follow-up the completed sweep hands to main.ts. */
  function sweepThenFollowUp(counts: PeriodCount[], rows: Record<string, unknown>[]) {
    runLifecycle.begin("scrape");
    runLifecycle.request({ kind: "export", format: "pdf", confirmed: true });
    const outcome = runLifecycle.complete({
      type: "SCRAPE_COMPLETE",
      data: rows,
      fields: ["TaxInvoiceNumber"],
      total: rows.length,
      pages: 1,
      elapsed: "4m",
      source: "INPUT_TAX",
      filenameHint: "2026",
      periods: sweepOf(counts, YEAR_PLAN),
    });
    return outcome.kind === "accepted" ? outcome.followUp : [];
  }

  it("asks main.ts to download, already confirmed", () => {
    const followUp = sweepThenFollowUp(wholeYear(1), [{ TaxInvoiceNumber: "INV-001" }]);
    expect(followUp).toEqual([{ kind: "export", format: "pdf", confirmed: true }]);
  });

  it("downloads the whole year's matches without a second confirmation", () => {
    sweepThenFollowUp(wholeYear(1), [{ TaxInvoiceNumber: "INV-001" }]);
    const deps = makeDeps();

    expect(handleExportAction("pdf", deps, { confirmed: true })).toBe(true);

    expect(postedTypes(deps)).toEqual(["START_PDF_DOWNLOAD"]);
    // Even with the ≥10-file preference on, the sweep's dialog already answered.
    expect(globalThis.confirm).not.toHaveBeenCalled();
  });

  it("never starts a SECOND sweep, even when the portal failed a masa", () => {
    const counts = wholeYear(1);
    counts[3] = { period: "TD.00704", rows: 0, error: "Masa tidak diambil." };
    sweepThenFollowUp(counts, [{ TaxInvoiceNumber: "INV-001" }]);
    const deps = makeDeps();

    handleExportAction("pdf", deps, { confirmed: true });

    expect(postedTypes(deps)).toEqual(["START_PDF_DOWNLOAD"]);
  });

  it("says a number from a FAILED masa is unknown, not missing", () => {
    const counts = wholeYear(1);
    counts[3] = { period: "TD.00704", rows: 0, error: "Masa tidak diambil." };
    // The year holds a different invoice, so the asked-for one is genuinely
    // absent from every masa that DID arrive.
    sweepThenFollowUp(counts, [{ TaxInvoiceNumber: "INV-002" }]);
    const deps = makeDeps();

    handleExportAction("pdf", deps, { confirmed: true });

    const notice = String(vi.mocked(globalThis.alert as unknown as (s: string) => void).mock.calls[0]?.[0]);
    expect(notice).toContain("INV-001");
    expect(notice).toMatch(/1 masa gagal diambil/i);
    expect(notice).toMatch(/belum tentu tidak ada/i);
  });

  it("reports every number as absent when the sweep found none of them", () => {
    sweepThenFollowUp(wholeYear(1), [{ TaxInvoiceNumber: "INV-999" }]);
    const deps = makeDeps();

    expect(handleExportAction("pdf", deps, { confirmed: true })).toBe(false);

    expect(deps.postToScraper).not.toHaveBeenCalled();
    expect(globalThis.alert).toHaveBeenCalledWith(expect.stringContaining("INV-001"));
    expect(globalThis.alert).not.toHaveBeenCalledWith(PDF_FILTER_EMPTY_MESSAGE);
  });

  it("keeps the plain message when the filter is empty on a normal PDF download", () => {
    seedRows([]);
    const deps = makeDeps({ getMultiInvoiceNumbers: vi.fn(() => []) });

    expect(handleExportAction("pdf", deps)).toBe(false);
    expect(globalThis.alert).toHaveBeenCalledWith(PDF_FILTER_EMPTY_MESSAGE);
  });
});

// ── The direct entry ──────────────────────────────────────────────────────────

describe("startPdfYearSweep", () => {
  it("refuses while a run is in flight instead of orphaning it", () => {
    runLifecycle.begin("scrape");
    const deps = makeDeps();

    expect(startPdfYearSweep(deps)).toBe(false);
    expect(deps.postToScraper).not.toHaveBeenCalled();
  });

  it("shows the panel with a progress line the multi-minute run can speak through", () => {
    const deps = makeDeps();

    expect(startPdfYearSweep(deps)).toBe(true);
    expect(deps.showPanel).toHaveBeenCalled();
    expect(deps.updatePanelProgress).toHaveBeenCalled();
  });
});
