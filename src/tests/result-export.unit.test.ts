// Unit tests for the result-sheet export seam (result-export.ts):
// both panel tabs write their finished grids through it, so the
// filename rule, the schema-derived formats, the format choice and
// the failure sentence are pinned here, once, against a fake seam.
import { describe, expect, it, vi } from "vitest";
import { exportResultSheet, type ResultSheetSeam } from "../content/result-export";
import { RESULT_DIFFERENCE_FORMAT, RESULT_NUMBER_FORMAT } from "../content/exporter";
import type { StatusLine } from "../content/status-line";

function fakeStatusLine(): StatusLine & { setCalls: Array<[string, string]> } {
  const setCalls: Array<[string, string]> = [];
  return {
    id: "ch-status",
    setCalls,
    set: vi.fn((kind: string, text: string) => {
      setCalls.push([kind, text]);
      return true;
    }),
    replace: vi.fn(() => false),
    clear: vi.fn(),
    kind: () => null,
  } as unknown as StatusLine & { setCalls: Array<[string, string]> };
}

function fakeSeam(overrides: Partial<ResultSheetSeam> = {}): ResultSheetSeam {
  return {
    downloadXlsxFile: vi.fn(async () => {}),
    downloadCsvFile: vi.fn(),
    ...overrides,
  };
}

const COLUMNS = [{}, { format: "amount" as const }, {}, { format: "difference" as const }];
const ROWS = [["No", "DPP", "Selisih"], [1, 1000, -5]];

describe("exportResultSheet — XLSX", () => {
  it("derives the filename from basename + the xlsx extension", async () => {
    const seam = fakeSeam();
    await exportResultSheet(
      {
        rows: ROWS,
        columns: COLUMNS,
        basename: "perbandingan-faktur",
        format: "xlsx",
        sheetName: "Perbandingan",
        statusLine: fakeStatusLine(),
      },
      seam,
    );

    expect(seam.downloadXlsxFile).toHaveBeenCalledOnce();
    expect(seam.downloadCsvFile).not.toHaveBeenCalled();
    const [rows, filename, sheetName] = vi.mocked(seam.downloadXlsxFile).mock.calls[0];
    expect(rows).toBe(ROWS);
    expect(filename).toBe("perbandingan-faktur.xlsx");
    expect(sheetName).toBe("Perbandingan");
  });

  it("reads the number formats off the column schema, by position", async () => {
    const seam = fakeSeam();
    await exportResultSheet(
      {
        rows: ROWS,
        columns: COLUMNS,
        basename: "pengecekan-nilai-faktur",
        format: "xlsx",
        sheetName: "Pengecekan",
        statusLine: fakeStatusLine(),
      },
      seam,
    );

    const [, , , options] = vi.mocked(seam.downloadXlsxFile).mock.calls[0];
    expect(options?.numberFormats).toEqual({
      1: RESULT_NUMBER_FORMAT,
      3: RESULT_DIFFERENCE_FORMAT,
    });
  });

  it("reports a failed spreadsheet load on the status line instead of rejecting", async () => {
    const seam = fakeSeam({
      downloadXlsxFile: vi.fn(async () => {
        throw new Error("chunk 404");
      }),
    });
    const statusLine = fakeStatusLine();

    await expect(
      exportResultSheet(
        {
          rows: ROWS,
          columns: COLUMNS,
          basename: "perbandingan-faktur",
          format: "xlsx",
          sheetName: "Perbandingan",
          statusLine,
        },
        seam,
      ),
    ).resolves.toBeUndefined();

    expect(statusLine.setCalls).toEqual([
      ["error", "Gagal membuat berkas Excel. Coba ekspor kembali."],
    ]);
  });
});

describe("exportResultSheet — CSV", () => {
  it("writes the hand-rolled CSV under the csv extension and never touches XLSX", async () => {
    const seam = fakeSeam();
    await exportResultSheet(
      {
        rows: ROWS,
        columns: COLUMNS,
        basename: "pengecekan-nilai-faktur",
        format: "csv",
        sheetName: "Pengecekan",
        statusLine: fakeStatusLine(),
      },
      seam,
    );

    expect(seam.downloadCsvFile).toHaveBeenCalledOnce();
    expect(seam.downloadXlsxFile).not.toHaveBeenCalled();
    const [rows, filename] = vi.mocked(seam.downloadCsvFile).mock.calls[0];
    expect(rows).toBe(ROWS);
    expect(filename).toBe("pengecekan-nilai-faktur.csv");
  });
});
