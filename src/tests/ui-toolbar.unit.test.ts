// Unit tests for the toolbar module's own surface: the button labels and
// the running-state painting (ui.ts setToolbarRunning). The buttons'
// references and their stop-state painting belong to the module that
// paints them; ui-badge only reports that a run started or ended.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// One synchronous attempt per injection, as in ui-export-dropdown.
vi.mock("../content/injection-readiness", () => ({
  createInjectionLoop: (attempt: () => boolean) => () => void attempt(),
  cancelInjectionLoops: vi.fn(),
}));

import {
  getExportButtonLabel,
  injectExportButton,
  removeExportButton,
  setToolbarRunning,
} from "../content/ui";
import { stubFakeDom, type FakeDoc, type FakeEl } from "./__mocks__/fake-dom";

const OUTPUT_TAX_URL = "https://coretaxdjp.pajak.go.id/e-invoice-portal/output-tax";
const WITHHOLDING_URL =
  "https://coretaxdjp.pajak.go.id/withholding-slips-portal/my-withholding-slips/list";

let doc: FakeDoc;

function el(id: string): FakeEl {
  const found = doc.getElementById(id);
  expect(found).not.toBeNull();
  return found!;
}

function labelOf(button: FakeEl): string {
  return button.querySelector(".p-button-label")!.textContent;
}

describe("getExportButtonLabel", () => {
  it.each([
    ["xlsx", "Ekspor XLSX"],
    ["csv", "Ekspor CSV"],
    ["pdf", "Unduh PDF"],
    ["dropdown", "Ekspor"],
  ] as const)("labels %s %j while idle", (kind, label) => {
    expect(getExportButtonLabel(kind, false)).toBe(label);
  });

  it("labels every kind Berhenti while running", () => {
    expect(getExportButtonLabel("xlsx", true)).toBe("Berhenti");
    expect(getExportButtonLabel("csv", true)).toBe("Berhenti");
    expect(getExportButtonLabel("pdf", true)).toBe("Berhenti");
    expect(getExportButtonLabel("dropdown", true)).toBe("Berhenti");
  });
});

describe("setToolbarRunning on a standard (e-Faktur) page", () => {
  beforeEach(() => {
    vi.stubGlobal("location", { href: OUTPUT_TAX_URL });
    vi.stubGlobal(
      "CustomEvent",
      class {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      },
    );
    ({ doc } = stubFakeDom());
    const anchor = doc.createElement("button");
    anchor.id = "SubmitSelectedInvoicesButton";
    doc.body.appendChild(anchor);
    injectExportButton();
  });

  afterEach(() => {
    removeExportButton();
    vi.unstubAllGlobals();
  });

  it("paints the dropdown and the scrape button as the stop state while running", () => {
    setToolbarRunning(true);

    const dropdown = el("ch-export-dropdown-btn");
    expect(labelOf(dropdown)).toBe("Berhenti");
    expect(dropdown.classList.contains("ch-btn-danger")).toBe(true);

    const scrape = el("ch-scrape-btn");
    expect(scrape.title).toBe("Menghentikan scrape...");
    expect(scrape.getAttribute("aria-label")).toBe("Menghentikan scrape...");
    expect(scrape.classList.contains("ch-btn-danger")).toBe(true);
  });

  it("leaves the e-Faktur PDF button's label alone while running", () => {
    // The badge never painted this button's running state, and the
    // toolbar keeps that: only the dropdown and scrape buttons flip.
    setToolbarRunning(true);
    expect(labelOf(el("ch-export-pdf-btn"))).toBe("Unduh PDF");
  });

  it("restores the idle labels and titles when the run ends", () => {
    setToolbarRunning(true);
    setToolbarRunning(false);

    const dropdown = el("ch-export-dropdown-btn");
    expect(labelOf(dropdown)).toBe("Ekspor");
    expect(dropdown.classList.contains("ch-btn-danger")).toBe(false);

    const scrape = el("ch-scrape-btn");
    expect(scrape.title).toBe("Scrape data dari sistem");
    expect(scrape.getAttribute("aria-label")).toBe("Scrape data dari sistem");
    expect(scrape.classList.contains("ch-btn-danger")).toBe(false);
  });

  it("is a no-op once the toolbar is removed (refs cleared with the surface)", () => {
    const dropdown = el("ch-export-dropdown-btn");
    removeExportButton();
    expect(() => setToolbarRunning(true)).not.toThrow();
    expect(labelOf(dropdown)).toBe("Ekspor");
  });
});

describe("setToolbarRunning on a withholding page", () => {
  beforeEach(() => {
    vi.stubGlobal("location", { href: WITHHOLDING_URL });
    vi.stubGlobal(
      "CustomEvent",
      class {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      },
    );
    ({ doc } = stubFakeDom());
    const header = doc.createElement("div");
    header.className = "p-datatable-header";
    doc.body.appendChild(header);
    Object.assign(doc, {
      querySelectorAll: (sel: string) => (sel.includes(".float-left") ? [header] : []),
    });
    injectExportButton();
  });

  afterEach(() => {
    removeExportButton();
    vi.unstubAllGlobals();
  });

  it("paints only the single PDF button, not the dropdown beside it", () => {
    setToolbarRunning(true);

    const pdf = el("ch-export-btn");
    expect(labelOf(pdf)).toBe("Berhenti");
    expect(pdf.classList.contains("ch-btn-danger")).toBe(true);
    expect(labelOf(el("ch-export-dropdown-btn"))).toBe("Ekspor");

    setToolbarRunning(false);
    expect(labelOf(pdf)).toBe("Unduh PDF");
    expect(pdf.classList.contains("ch-btn-danger")).toBe(false);
  });
});
