// Unit tests for the isolated half of the Referensi search
// (reference-search-ui.ts): the start/clear-click rule, the one
// busy-suppression rule, the ready wording, and the panel hand-back.
// The MAIN-world search itself is covered in
// reference-search-run.unit.test.ts; the wiring in main-boot.
import { describe, expect, it, vi } from "vitest";
import {
  createReferenceSearchUi,
  referenceSearchReadyMessage,
  type ReferenceSearchUiDeps,
} from "../content/reference-search-ui";

function makeDeps(overrides: Partial<ReferenceSearchUiDeps> = {}) {
  const deps: ReferenceSearchUiDeps = {
    postToScraper: vi.fn(),
    isRunning: vi.fn(() => false),
    updateStatus: vi.fn(),
    refreshGrid: vi.fn(),
    closePanel: vi.fn(),
    findReferenceInput: vi.fn(() => null),
    ...overrides,
  };
  return { deps, ui: createReferenceSearchUi(deps) };
}

describe("start", () => {
  it("normalises the value and posts the search", () => {
    const { deps, ui } = makeDeps();
    ui.start(" ee-0300 ");
    expect(deps.postToScraper).toHaveBeenCalledWith({
      type: "START_REFERENCE_SEARCH",
      value: "EE-0300",
    });
    expect(deps.refreshGrid).not.toHaveBeenCalled();
  });

  it("refreshes the grid straight away when the box is cleared while idle", () => {
    const { deps, ui } = makeDeps();
    ui.start("  ");
    expect(deps.postToScraper).toHaveBeenCalledWith({
      type: "START_REFERENCE_SEARCH",
      value: "",
    });
    expect(deps.refreshGrid).toHaveBeenCalledOnce();
  });

  it("refuses the clear-click while a Run owns the page (busy before empty), but still posts", () => {
    // The message still goes out so the MAIN world can refuse it with
    // its busy sentence (shown by handleError); only the click is
    // refused here, before the empty value is acted on.
    const { deps, ui } = makeDeps({ isRunning: () => true });
    ui.start("");
    expect(deps.postToScraper).toHaveBeenCalledWith({
      type: "START_REFERENCE_SEARCH",
      value: "",
    });
    expect(deps.refreshGrid).not.toHaveBeenCalled();
  });
});

describe("busy suppression while a Run owns the page", () => {
  const running = { isRunning: () => true };

  it("drops progress and ready reports entirely — no status, no refresh", () => {
    const { deps, ui } = makeDeps(running);
    ui.handleProgress({ value: "EE-0300", scanned: 500 });
    ui.handleReady({
      value: "EE-0300",
      mode: "client",
      count: 2,
      scanned: 3,
      truncation: null,
    });
    expect(deps.updateStatus).not.toHaveBeenCalled();
    expect(deps.refreshGrid).not.toHaveBeenCalled();
  });

  it("drops a non-busy error while running, but still shows the busy refusal", () => {
    const { deps, ui } = makeDeps(running);
    ui.handleError({ message: "Data grid belum tersedia.", reason: "no-template" });
    expect(deps.updateStatus).not.toHaveBeenCalled();

    ui.handleError({
      message: "Pencarian Referensi tidak dapat dijalankan saat proses lain sedang berjalan.",
      reason: "busy",
    });
    expect(deps.updateStatus).toHaveBeenCalledWith(
      "Pencarian Referensi tidak dapat dijalankan saat proses lain sedang berjalan.",
    );
  });

  it("shows progress, ready and errors when idle", () => {
    const { deps, ui } = makeDeps();
    ui.handleProgress({ value: "EE-0300", scanned: 500 });
    expect(deps.updateStatus).toHaveBeenCalledWith(
      'Mencari Referensi "EE-0300"... 500 baris diperiksa.',
    );

    ui.handleError({ message: "Data grid belum tersedia.", reason: "no-template" });
    expect(deps.updateStatus).toHaveBeenCalledWith("Data grid belum tersedia.");
  });
});

describe("referenceSearchReadyMessage", () => {
  const ready = (
    overrides: Partial<Parameters<typeof referenceSearchReadyMessage>[0]>,
  ) =>
    referenceSearchReadyMessage({
      value: "EE-0300",
      mode: "client",
      count: 2,
      scanned: 350,
      truncation: null,
      ...overrides,
    });

  it("names the scan cap for a truncated zero-match, and suggests narrowing the masa", () => {
    expect(ready({ count: 0, scanned: 20000, truncation: "cap" })).toBe(
      'Referensi "EE-0300" tidak ditemukan dalam 20000 baris yang diperiksa, tetapi pencarian berhenti di batas pencarian — hasil mungkin belum lengkap. Persempit dengan memilih masa pajak.',
    );
  });

  it("names the scan cap for a truncated match", () => {
    expect(ready({ truncation: "cap" })).toBe(
      'Referensi "EE-0300": 2 baris ditemukan, tetapi pencarian berhenti setelah 350 baris diperiksa (batas pencarian). Hasil mungkin belum lengkap — persempit dengan memilih masa pajak.',
    );
  });

  it("blames the server's short fetch for a server-truncated zero-match", () => {
    expect(ready({ count: 0, truncation: "server" })).toBe(
      'Referensi "EE-0300" tidak ditemukan dalam 350 baris yang diperiksa, tetapi portal mengirim lebih sedikit baris dari totalnya — hasil mungkin belum lengkap.',
    );
  });

  it("blames the server's short fetch for a server-truncated match", () => {
    expect(ready({ truncation: "server" })).toBe(
      'Referensi "EE-0300": 2 baris ditemukan dari 350 baris yang diperiksa, tetapi portal mengirim lebih sedikit baris dari totalnya. Hasil mungkin belum lengkap.',
    );
  });

  it("calls a complete zero-match a miss", () => {
    expect(ready({ count: 0 })).toBe('Referensi "EE-0300" tidak ditemukan.');
  });

  it("counts a complete client match", () => {
    expect(ready({})).toBe('Referensi "EE-0300": 2 baris ditemukan.');
  });

  it("calls an equals-mode hit found, without a count", () => {
    expect(ready({ mode: "equals", count: null, scanned: 0 })).toBe(
      'Referensi "EE-0300" ditemukan.',
    );
  });
});

describe("handleReady", () => {
  it("refreshes the grid (deferred trigger) and paints the wording when idle", () => {
    const { deps, ui } = makeDeps();
    ui.handleReady({
      value: "EE-0300",
      mode: "client",
      count: 2,
      scanned: 3,
      truncation: null,
    });
    expect(deps.refreshGrid).toHaveBeenCalledOnce();
    expect(deps.updateStatus).toHaveBeenCalledWith('Referensi "EE-0300": 2 baris ditemukan.');
  });
});

describe("handBack", () => {
  it("closes the panel, fills the Referensi input, and starts the search", () => {
    const input = { value: "", dispatchEvent: vi.fn(() => true) };
    const { deps, ui } = makeDeps({ findReferenceInput: () => input });

    ui.handBack("ee-0301");

    expect(deps.closePanel).toHaveBeenCalledOnce();
    expect(input.value).toBe("ee-0301");
    expect(input.dispatchEvent).toHaveBeenCalledOnce();
    expect(deps.postToScraper).toHaveBeenCalledWith({
      type: "START_REFERENCE_SEARCH",
      value: "EE-0301",
    });
  });

  it("still starts the search when no Referensi input is on the page", () => {
    const { deps, ui } = makeDeps();
    ui.handBack("EE-0301");
    expect(deps.closePanel).toHaveBeenCalledOnce();
    expect(deps.postToScraper).toHaveBeenCalledWith({
      type: "START_REFERENCE_SEARCH",
      value: "EE-0301",
    });
  });
});
