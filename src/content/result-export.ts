// ============================================================
// RESULT-EXPORT.TS — the one seam both result tabs export through
// ============================================================
// The Bandingkan and Pengecekan tabs each carried the same five
// steps: build the AOA rows, derive the filename, pick CSV or
// XLSX, read the number formats off the column schema, and report
// a failed spreadsheet load on the tab's own status line. Two
// copies of that sequence are two places for the filename rule or
// the formats to drift, so the sequence lives here, once.
//
// What stays with each tab is only what is genuinely its own: the
// guard (no results, nothing to write), the rows its session
// built, its basename, and its sheet name. Everything about
// writing the file — the extension, the schema-derived formats
// (ADR-0030: formats are read off the columns, never counted by
// position), the lazy SheetJS load behind downloadXLSXFile
// (ADR-0013), and the failure sentence — is this module's.
//
// The grid export (exporter.exportXLSX/exportCSV) is a different
// concept and stays separate: it writes scraped rows under a
// per-source filename ladder, while this seam writes a finished
// result grid under a basename its tab declared.
//
// The file writers arrive through a small seam object so a test
// can substitute a fake SheetJS adapter without importing the
// real chunk; production binds the exporter's own writers.
// ============================================================

import {
  downloadCSVFile,
  downloadXLSXFile,
  resultNumberFormats,
} from "./exporter";
import { resultExportFilename, type ResultExportFormat } from "./comparer-export";
import { reportResultExportFailure } from "./result-grid-view";
import type { StatusLine } from "./status-line";

/**
 * The file-writing ends of the seam: an XLSX writer that loads
 * SheetJS lazily (exporter.downloadXLSXFile) and the library-free
 * CSV writer. Production binds the exporter's own; a test binds
 * fakes and asserts the arguments this module hands them.
 */
export interface ResultSheetSeam {
  downloadXlsxFile: typeof downloadXLSXFile;
  downloadCsvFile: typeof downloadCSVFile;
}

/** The production seam: the exporter's own writers. */
export const resultSheetSeam: ResultSheetSeam = {
  downloadXlsxFile: downloadXLSXFile,
  downloadCsvFile: downloadCSVFile,
};

/** Everything one result export needs, and nothing tab-specific beyond it. */
export interface ResultSheetExportInput {
  /** The finished AOA rows (header plus one row per result). */
  rows: readonly (readonly unknown[])[];
  /** The sheet columns the rows were built from — their formats are read off these. */
  columns: readonly { readonly format?: "amount" | "difference" }[];
  /** The tab's declared basename (comparer-export.ts); the extension follows the format. */
  basename: string;
  format: ResultExportFormat;
  /** The workbook sheet's name. */
  sheetName: string;
  /** The tab's status line: a failed Excel load is reported there, on that tab. */
  statusLine: StatusLine;
}

/**
 * Write one finished result grid to a file.
 *
 * CSV is hand-rolled and synchronous — no chunk load, so there is
 * no failure to report. XLSX loads the SheetJS chunk lazily; a
 * failure is reported on the tab's status line (and logged there
 * too) instead of rejecting into a fire-and-forget click handler,
 * so the returned promise always resolves.
 */
export function exportResultSheet(
  input: ResultSheetExportInput,
  seam: ResultSheetSeam = resultSheetSeam,
): Promise<void> {
  const filename = resultExportFilename(input.basename, input.format);
  if (input.format === "csv") {
    seam.downloadCsvFile(input.rows, filename);
    return Promise.resolve();
  }
  return seam
    .downloadXlsxFile(input.rows, filename, input.sheetName, {
      numberFormats: resultNumberFormats(input.columns),
    })
    .catch((err: unknown) => reportResultExportFailure(err, input.statusLine));
}
