// Unit tests for ui-badge.ts — the floating badge/info panel.
// Pure helpers (labels, idle status, visibility toggle) are covered first;
// the DOM describe blocks drive the real panel state transitions
// (injectBadge → progress → complete/error → idle → destroy) through a
// minimal fake DOM — no jsdom/happy-dom — following the stub style of the
// ui-filters and main-actions tests.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

// The toolbar module and the page-context predicate are mocked so the
// panel transitions can assert against the toolbar's running-state seam
// (setToolbarRunning) and the withholding status phrasing. The toolbar's
// own painting is covered in ui-toolbar.unit.test.ts.
vi.mock("../content/ui", () => ({
  setToolbarRunning: vi.fn(),
}));
vi.mock("../content/page-context", () => ({
  isWithholdingPage: vi.fn(() => false),
}));

import {
  getIdlePanelStatus,
  getToggledPanelVisibility,
  injectBadge,
  showPanel,
  updatePanelProgress,
  updatePanelComplete,
  updatePanelError,
  updatePanelIdle,
  updatePanelStatus,
  destroyBadge,
} from "../content/ui-badge";
import { setToolbarRunning } from "../content/ui";
import { isWithholdingPage } from "../content/page-context";
import { stubFakeDom, type FakeDoc, type FakeEl } from "./__mocks__/fake-dom";

// ── Pure helpers ───────────────────────────────────────────────

describe("floating badge panel", () => {
  it("toggles the panel visibility whenever the badge is clicked", () => {
    expect(getToggledPanelVisibility(true)).toBe(false);
    expect(getToggledPanelVisibility(false)).toBe(true);
  });

  it("uses an informative status when opened while idle", () => {
    expect(getIdlePanelStatus()).toBe("Siap. Mulai ekspor dari toolbar.");
  });
});

// ── Panel state transitions (DOM) ─────────────────────────────
// The fake DOM itself lives in ./__mocks__/fake-dom.ts (shared with the
// ui-filters tests); these tests only drive it via stubFakeDom().

describe("panel state transitions", () => {
  let doc: FakeDoc;
  let badge: FakeEl;

  beforeEach(() => {
    doc = stubFakeDom().doc;
    vi.mocked(isWithholdingPage).mockReturnValue(false);
    vi.mocked(setToolbarRunning).mockClear();
    injectBadge();
    badge = doc.getElementById("ch-floating-info-container")!;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("injectBadge builds the floating panel and the badge click opens/closes it with idle content", () => {
    expect(badge).not.toBeNull();
    expect(badge.className).toContain("ch-floating-info");
    expect(doc.body.children).toContain(badge);
    expect(badge.classList.contains("ch-panel-open")).toBe(false);

    const badgeEl = doc.getElementById("ch-badge")!;
    const click = badgeEl.listeners["click"][0];

    // First click opens and fills idle content.
    click({});
    expect(badge.classList.contains("ch-panel-open")).toBe(true);
    expect(doc.getElementById("ch-f-status")!.textContent).toBe(getIdlePanelStatus());

    // Second click closes again.
    click({});
    expect(badge.classList.contains("ch-panel-open")).toBe(false);
  });

  it("showPanel opens the panel without touching its content", () => {
    expect(badge.classList.contains("ch-panel-open")).toBe(false);
    showPanel();
    expect(badge.classList.contains("ch-panel-open")).toBe(true);
  });

  it("updatePanelProgress updates stats, opens the panel, and marks the toolbar running", () => {
    updatePanelIdle(); // independent of any prior test's running state
    vi.mocked(setToolbarRunning).mockClear();

    updatePanelProgress(1234, 5, "2.3s", "Page 5: 500 baris, 500 baru");

    expect(badge.classList.contains("ch-panel-open")).toBe(true);
    expect(doc.getElementById("ch-f-total")!.textContent).toBe("1.234"); // id-ID locale
    expect(doc.getElementById("ch-f-pages")!.textContent).toBe("5");
    expect(doc.getElementById("ch-f-time")!.textContent).toBe("2.3s");
    expect(doc.getElementById("ch-f-status")!.textContent).toBe("Page 5: 500 baris, 500 baru");
    expect(doc.getElementById("ch-f-progress-bar")!.style.width).toBe("50%"); // min(95, 5 * 10)

    // Which buttons carry the stop state is the toolbar module's call
    // (ui-toolbar.unit.test.ts); the badge only reports the run.
    expect(setToolbarRunning).toHaveBeenCalledWith(true);
  });

  it("updatePanelComplete shows a success status, restores the toolbar, and fills the bar", () => {
    updatePanelProgress(100, 3, "1.0s", "Page 3"); // enter running state
    vi.mocked(setToolbarRunning).mockClear();
    updatePanelComplete(100, 3, "1.2s");

    expect(doc.getElementById("ch-f-status")!.textContent).toBe("100 Data Berhasil");
    expect(doc.getElementById("ch-f-progress-bar")!.style.width).toBe("100%");
    expect(setToolbarRunning).toHaveBeenCalledWith(false);
  });

  it("updatePanelComplete reports failures when some PDFs failed", () => {
    updatePanelComplete(10, 3, "1.2s", 2);
    expect(doc.getElementById("ch-f-status")!.textContent).toBe("8/10 berhasil, 2 gagal (PDF sudah tidak tersedia)");
    expect(doc.getElementById("ch-f-total")!.textContent).toBe("10");
  });

  it("updatePanelComplete lists the individual files that failed", () => {
    // The count alone is not actionable across a large batch, so the panel
    // names each one in its own block below the status line.
    updatePanelComplete(10, 3, "1.2s", 2, "pdf", ["SZ-0447/07/26", "SZ-0448/07/26"]);
    const list = doc.getElementById("ch-f-failures")!;
    expect(list.textContent).toBe("SZ-0447/07/26\nSZ-0448/07/26");
    expect(list.classList.contains("ch-hidden")).toBe(false);
  });

  it("keeps the failure list hidden when a run names nothing", () => {
    updatePanelComplete(10, 3, "1.2s", 0);
    const list = doc.getElementById("ch-f-failures")!;
    expect(list.textContent).toBe("");
    expect(list.classList.contains("ch-hidden")).toBe(true);
  });

  it("clears a stale failure list when the next run starts or the panel goes idle", () => {
    // The common case is a successful retry after a partial one; a leftover list
    // from the previous run sitting under a fresh completion would be a lie.
    updatePanelComplete(10, 3, "1.2s", 1, "pdf", ["SZ-0447/07/26"]);
    expect(doc.getElementById("ch-f-failures")!.classList.contains("ch-hidden")).toBe(false);

    updatePanelProgress(0, 0, "0s", "Menangkap request");
    expect(doc.getElementById("ch-f-failures")!.classList.contains("ch-hidden")).toBe(true);

    updatePanelComplete(10, 3, "1.2s", 1, "pdf", ["SZ-0449/07/26"]);
    updatePanelIdle();
    expect(doc.getElementById("ch-f-failures")!.classList.contains("ch-hidden")).toBe(true);
  });

  it("updatePanelError drops the failure list along with the progress numbers", () => {
    updatePanelComplete(10, 3, "1.2s", 1, "pdf", ["SZ-0447/07/26"]);
    updatePanelError("Proses dihentikan.");
    expect(doc.getElementById("ch-f-failures")!.classList.contains("ch-hidden")).toBe(true);
  });

  it("updatePanelComplete uses the PDF success phrasing on withholding pages", () => {
    vi.mocked(isWithholdingPage).mockReturnValue(true);
    updatePanelComplete(7, 1, "5.0s");
    expect(doc.getElementById("ch-f-status")!.textContent).toBe("7 PDF Berhasil");
  });

  it("updatePanelComplete calls a data-only withholding run a data export", () => {
    // The XLSX/CSV export path scrapes the withholding grid without downloading
    // any PDF, so the panel must not claim PDFs it never fetched.
    vi.mocked(isWithholdingPage).mockReturnValue(true);
    updatePanelComplete(7, 1, "5.0s", undefined, "scrape");
    expect(doc.getElementById("ch-f-status")!.textContent).toBe("7 Data Berhasil");
  });

  it("updatePanelError surfaces the message, keeps the panel open, and restores the toolbar", () => {
    updatePanelError("3 error berturut-turut: Timeout di ...");

    expect(doc.getElementById("ch-f-status")!.textContent).toBe("3 error berturut-turut: Timeout di ...");
    expect(badge.classList.contains("ch-panel-open")).toBe(true);
    expect(setToolbarRunning).toHaveBeenCalledWith(false);
  });

  it("updatePanelStatus explains a wait without claiming a scrape is running", () => {
    updatePanelStatus(
      'Referensi "EE-0300" tidak ditemukan.',
    );

    expect(doc.getElementById("ch-f-status")!.textContent).toContain("tidak ditemukan");
    expect(badge.classList.contains("ch-panel-open")).toBe(true);
    // Progress numbers and running markers are untouched: this is not a scrape.
    expect(doc.getElementById("ch-f-total")!.textContent).toBe("0");
    expect(doc.getElementById("ch-f-pages")!.textContent).toBe("0");
    expect(setToolbarRunning).not.toHaveBeenCalled();
  });

  it("updatePanelIdle closes the panel and resets all values", () => {
    updatePanelProgress(50, 2, "1.0s", "Page 2");

    updatePanelIdle();

    expect(badge.classList.contains("ch-panel-open")).toBe(false);
    expect(doc.getElementById("ch-f-total")!.textContent).toBe("0");
    expect(doc.getElementById("ch-f-pages")!.textContent).toBe("0");
    expect(doc.getElementById("ch-f-time")!.textContent).toBe("-");
    expect(doc.getElementById("ch-f-status")!.textContent).toBe(getIdlePanelStatus());
    expect(doc.getElementById("ch-f-progress-bar")!.style.width).toBe("0%");
  });

  it("destroyBadge removes the container and makes further updates safe no-ops", () => {
    destroyBadge();

    expect(doc.getElementById("ch-floating-info-container")).toBeNull();
    expect(doc.getElementById("ch-badge")).toBeNull();
    expect(() => updatePanelProgress(1, 1, "1s", "x")).not.toThrow();
    expect(() => updatePanelComplete(1, 1, "1s")).not.toThrow();
    expect(() => updatePanelError("x")).not.toThrow();
    expect(() => updatePanelIdle()).not.toThrow();
    expect(() => showPanel()).not.toThrow();
  });
});
