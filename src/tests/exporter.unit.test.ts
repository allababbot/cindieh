// Unit tests for exporter.ts — generateDynamicFilename and escapeCSV
// Validates: Requirements 6.5, 6.6, 12.2, 12.3
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as XLSX from "xlsx";
import type { ExportSource } from "../content/page-context";
import {
  escapeCSV,
  buildCSV,
  exportCSV,
  writeXlsxFile,
  generateDynamicFilename,
  downloadWorkbookFile,
  downloadXLSXFile,
  downloadCSVFile,
  createXlsxChunkLoader,
  resultNumberFormats,
  RESULT_DIFFERENCE_FORMAT,
  RESULT_NUMBER_FORMAT,
  XLSX_CHUNK_PATH,
  type XlsxModule,
} from "../content/exporter";
import { getExportSourceSpec } from "../content/export-source";
import type { ExportData } from "../content/exporter";
import { stubFakeDom, type FakeDoc, type FakeEl } from "./__mocks__/fake-dom";

// ============================================================
// resultNumberFormats — a result sheet's formats, read off its columns
// ============================================================
describe("resultNumberFormats", () => {
	it("maps each declared column format to the column's own index", () => {
		const formats = resultNumberFormats([
			{},
			{ format: "amount" },
			{},
			{ format: "difference" },
			{ format: "amount" },
		]);

		expect(formats).toEqual({
			1: RESULT_NUMBER_FORMAT,
			3: RESULT_DIFFERENCE_FORMAT,
			4: RESULT_NUMBER_FORMAT,
		});
	});

	it("leaves text columns and the row number unformatted", () => {
		// The "No" column is a number too, but a plain one: formatting it as an
		// amount is how a report starts showing "1,00" next to its own row count.
		expect(resultNumberFormats([{}, {}, {}])).toEqual({});
	});

	it("follows the columns, so inserting one ahead of the amounts shifts nothing", () => {
		const before = resultNumberFormats([{ format: "amount" }]);
		const after = resultNumberFormats([{}, { format: "amount" }]);
		expect(before).toEqual({ 0: RESULT_NUMBER_FORMAT });
		expect(after).toEqual({ 1: RESULT_NUMBER_FORMAT });
	});
});

// ============================================================
// buildCSV
// ============================================================
describe("buildCSV", () => {
	it("prepends a UTF-8 BOM", () => {
		expect(buildCSV([["a"]])).toMatch(/^\uFEFF/);
	});

	it("joins cells with commas and rows with newlines", () => {
		expect(buildCSV([["a", "b"], ["c", "d"]])).toBe("\uFEFFa,b\nc,d\n");
	});

	it("escapes cells that need quoting", () => {
		expect(buildCSV([["hello, world", 'say "hi"']])).toBe('\uFEFF"hello, world","say ""hi"""\n');
	});

	it("handles an empty row list", () => {
		expect(buildCSV([])).toBe("\uFEFF");
	});
});

// ============================================================
// escapeCSV
// ============================================================
describe("escapeCSV", () => {
	it("returns a plain string unchanged", () => {
		expect(escapeCSV("hello")).toBe("hello");
	});

	it("returns an empty string for null", () => {
		expect(escapeCSV(null)).toBe("");
	});

	it("returns an empty string for undefined", () => {
		expect(escapeCSV(undefined)).toBe("");
	});

	it("wraps a value containing a comma in double-quotes", () => {
		expect(escapeCSV("hello, world")).toBe('"hello, world"');
	});

	it("wraps a value containing a double-quote in double-quotes and escapes the inner quote", () => {
		expect(escapeCSV('say "hi"')).toBe('"say ""hi"""');
	});

	it("wraps a value containing a newline in double-quotes", () => {
		expect(escapeCSV("line1\nline2")).toBe('"line1\nline2"');
	});

	it("handles a value that contains both a comma and a double-quote", () => {
		expect(escapeCSV('a, "b"')).toBe('"a, ""b"""');
	});

	it("converts a number to its string representation", () => {
		expect(escapeCSV(42)).toBe("42");
	});

	it("converts a boolean to its string representation", () => {
		expect(escapeCSV(true)).toBe("true");
	});

	it("returns an empty string for an empty string input", () => {
		expect(escapeCSV("")).toBe("");
	});

	it("sanitizes CSV formula injection characters (=, +, @, non-numeric -)", () => {
		expect(escapeCSV("=SUM(A1:A10)")).toBe("'=SUM(A1:A10)");
		expect(escapeCSV("@SUM(A1)")).toBe("'@SUM(A1)");
		expect(escapeCSV("@SUM(1,2)")).toBe('"\'@SUM(1,2)"');
		expect(escapeCSV("+CMD")).toBe("'+CMD");
		expect(escapeCSV("-CMD|' /C calc'!A0")).toBe("'-CMD|' /C calc'!A0");
	});

	it("does not sanitize valid numeric values starting with - or +", () => {
		expect(escapeCSV(-100)).toBe("-100");
		expect(escapeCSV("-100.50")).toBe("-100.50");
	});

	it("preserves a leading apostrophe by doubling it (Excel text marker)", () => {
		expect(escapeCSV("'hello")).toBe("''hello");
		expect(escapeCSV("'-")).toBe("''-");
		expect(escapeCSV("'=SUM(A1)")).toBe("''=SUM(A1)");
	});
});

// ============================================================
// generateDynamicFilename — prefix correctness for all 11 ExportSource values
// ============================================================
describe("generateDynamicFilename — a stopped sweep's file", () => {
	it("marks the name, because ten months read like twelve in a file", () => {
		const exportData: ExportData = {
			data: [],
			fields: [],
			source: "INPUT_TAX",
			filenameHint: "2026",
			partialSweep: true,
		};

		expect(generateDynamicFilename(exportData)).toBe("FPM-2026-sebagian");
	});

	it("leaves a whole run's name alone", () => {
		const whole: ExportData = { data: [], fields: [], source: "INPUT_TAX", filenameHint: "2026" };

		expect(generateDynamicFilename(whole)).toBe("FPM-2026");
		// Explicitly false is the same thing: only the exception is marked.
		expect(generateDynamicFilename({ ...whole, partialSweep: false })).toBe("FPM-2026");
	});
});

describe("generateDynamicFilename — prefix for each ExportSource", () => {
	const allSources: ExportSource[] = [
		"OUTPUT_TAX",
		"INPUT_TAX",
		"OUTPUT_RETURN",
		"INPUT_RETURN",
		"SPT_A2",
		"SPT_B2",
		"PPH_21_L1A",
		"PPH_21_L1B",
		"PPH_21_L2",
		"PPH_21_L3",
		"WITHHOLDING_SLIPS",
	];

	const expectedPrefixes: Record<ExportSource, string> = {
		OUTPUT_TAX:        "FPK-",
		INPUT_TAX:         "FPM-",
		OUTPUT_RETURN:     "RET-FPK-",
		INPUT_RETURN:      "RET-FPM-",
		SPT_A2:            "A2-",
		SPT_B2:            "B2-",
		PPH_21_L1A:        "PPH21-L1A-",
		PPH_21_L1B:        "PPH21-L1B-",
		PPH_21_L2:         "PPH21-L2-",
		PPH_21_L3:         "PPH21-L3-",
		WITHHOLDING_SLIPS: "BP-",
	};

	for (const source of allSources) {
		it(`uses prefix "${expectedPrefixes[source]}" for source "${source}"`, () => {
			const exportData: ExportData = { data: [], fields: [], source };
			const filename = generateDynamicFilename(exportData);
			expect(filename.startsWith(expectedPrefixes[source])).toBe(true);
		});
	}

	it("falls back to FPK- prefix when source is undefined", () => {
		const exportData: ExportData = { data: [], fields: [], source: undefined };
		const filename = generateDynamicFilename(exportData);
		expect(filename.startsWith("FPK-")).toBe(true);
	});
});

// ============================================================
// generateDynamicFilename — user filename prefix (popup preference)
// ============================================================
describe("generateDynamicFilename — user filenamePrefix", () => {
	it("places the user prefix in front of the per-source prefix", () => {
		const exportData: ExportData = {
			data: [],
			fields: [],
			source: "OUTPUT_TAX",
			filenameHint: "202604",
			filenamePrefix: "PTABC-",
		};

		// The per-source prefix still ends the name, so the README's documented
		// shape (`FPK-042026`) remains recognizable inside it.
		expect(generateDynamicFilename(exportData)).toBe("PTABC-FPK-042026");
	});

	it("leaves the filename untouched when no prefix is set", () => {
		const base: ExportData = { data: [], fields: [], source: "OUTPUT_TAX", filenameHint: "202604" };

		expect(generateDynamicFilename({ ...base, filenamePrefix: "" })).toBe(
			generateDynamicFilename(base),
		);
		expect(generateDynamicFilename({ ...base, filenamePrefix: undefined })).toBe(
			generateDynamicFilename(base),
		);
	});

	it("sanitizes a prefix that did not come through storage", () => {
		// ExportData is constructed in several places (tests, direct callers), so
		// the filename must not trust the value just because the popup sanitizes.
		const exportData: ExportData = {
			data: [],
			fields: [],
			source: "OUTPUT_TAX",
			filenameHint: "202604",
			filenamePrefix: "A/B:C?",
		};

		// The illegal characters are dropped, not replaced: the user owns the
		// separator (the placeholder suggests `PTABC-`), and inventing one would
		// make `AB` + `C` and `ABC` produce different names from the same intent.
		expect(generateDynamicFilename(exportData)).toBe("ABCFPK-042026");
	});

	it("applies the prefix to the data-derived and fallback filenames too", () => {
		const withRows: ExportData = {
			data: [{ TaxInvoiceYear: "2026", TaxInvoicePeriod: "04" }],
			fields: [],
			source: "OUTPUT_TAX",
			filenamePrefix: "X-",
		};

		expect(generateDynamicFilename(withRows).startsWith("X-FPK-")).toBe(true);
		expect(generateDynamicFilename({ data: [], fields: [], filenamePrefix: "X-" }).startsWith("X-FPK-")).toBe(
			true,
		);
	});
});

// ============================================================
// generateDynamicFilename — filenameHint handling
// ============================================================
describe("generateDynamicFilename — filenameHint formats", () => {
	it("uses YYYYMM hint to produce MMYYYY suffix (e.g. 202604 → 042026)", () => {
		const exportData: ExportData = {
			data: [],
			fields: [],
			source: "OUTPUT_TAX",
			filenameHint: "202604",
		};
		const filename = generateDynamicFilename(exportData);
		expect(filename).toBe("FPK-042026");
	});

	it("uses YYYY_MM hint to produce MMYYYY suffix (e.g. 2026_04 → 042026)", () => {
		const exportData: ExportData = {
			data: [],
			fields: [],
			source: "OUTPUT_TAX",
			filenameHint: "2026_04",
		};
		const filename = generateDynamicFilename(exportData);
		expect(filename).toBe("FPK-042026");
	});

	it("uses a period string with dashes (e.g. TD007-2026-04) and extracts MMYYYY", () => {
		const exportData: ExportData = {
			data: [],
			fields: [],
			source: "OUTPUT_TAX",
			filenameHint: "TD007-2026-04",
		};
		const filename = generateDynamicFilename(exportData);
		expect(filename).toBe("FPK-042026");
	});

	it("uses a 4-digit year hint for OUTPUT_RETURN (returns YEAR only)", () => {
		const exportData: ExportData = {
			data: [],
			fields: [],
			source: "OUTPUT_RETURN",
			filenameHint: "2025",
		};
		const filename = generateDynamicFilename(exportData);
		expect(filename).toBe("RET-FPK-2025");
	});

	it("uses a 4-digit year hint for INPUT_RETURN (returns YEAR only)", () => {
		const exportData: ExportData = {
			data: [],
			fields: [],
			source: "INPUT_RETURN",
			filenameHint: "2024",
		};
		const filename = generateDynamicFilename(exportData);
		expect(filename).toBe("RET-FPM-2024");
	});

	it("uses a PPH_21 hint with period string", () => {
		const exportData: ExportData = {
			data: [],
			fields: [],
			source: "PPH_21_L1A",
			filenameHint: "202603",
		};
		const filename = generateDynamicFilename(exportData);
		expect(filename).toBe("PPH21-L1A-032026");
	});

	it("falls back to date-based suffix when filenameHint is undefined and data is empty", () => {
		// With no hint and no data, the function uses the current date.
		// We just verify the prefix is correct and the suffix is non-empty.
		const exportData: ExportData = {
			data: [],
			fields: [],
			source: "OUTPUT_TAX",
			filenameHint: undefined,
		};
		const filename = generateDynamicFilename(exportData);
		expect(filename.startsWith("FPK-")).toBe(true);
		// Suffix should be MMYYYY (6 digits)
		const suffix = filename.slice("FPK-".length);
		expect(/^\d{6}$/.test(suffix)).toBe(true);
	});

	it("derives period from data rows when filenameHint is absent", () => {
		const exportData: ExportData = {
			data: [
				{
					TaxInvoiceYear: "2026",
					TaxInvoicePeriod: "04",
					TaxInvoiceDate: "2026-04-15T00:00:00",
				},
			],
			fields: ["TaxInvoiceYear", "TaxInvoicePeriod", "TaxInvoiceDate"],
			source: "OUTPUT_TAX",
		};
		const filename = generateDynamicFilename(exportData);
		expect(filename).toBe("FPK-042026");
	});

	it("derives the withholding period from the slip date", () => {
		// A withholding row carries no tax-period field, so the slip date is the
		// only period signal the filename can be seeded from.
		const exportData: ExportData = {
			data: [
				{ WithholdingSlipNumber: "BP-001", WithholdingSlipsDate: "2026-07-15T00:00:00+07:00" },
				{ WithholdingSlipNumber: "BP-002", WithholdingSlipsDate: "2026-07-31T00:00:00+07:00" },
			],
			fields: ["WithholdingSlipNumber", "WithholdingSlipsDate"],
			source: "WITHHOLDING_SLIPS",
		};
		expect(generateDynamicFilename(exportData)).toBe("BP-072026");
	});

	it("produces a range suffix when data rows span multiple periods", () => {
		const exportData: ExportData = {
			data: [
				{ TaxInvoiceYear: "2026", TaxInvoicePeriod: "03" },
				{ TaxInvoiceYear: "2026", TaxInvoicePeriod: "05" },
			],
			fields: ["TaxInvoiceYear", "TaxInvoicePeriod"],
			source: "OUTPUT_TAX",
		};
		const filename = generateDynamicFilename(exportData);
		// Should be FPK-032026-052026
		expect(filename).toBe("FPK-032026-052026");
	});
});

// ============================================================
// Export source declarations
// ============================================================
describe("getExportSourceSpec", () => {
	const expectedPrefixes: Record<ExportSource, string> = {
		OUTPUT_TAX:        "FPK-",
		INPUT_TAX:         "FPM-",
		OUTPUT_RETURN:     "RET-FPK-",
		INPUT_RETURN:      "RET-FPM-",
		SPT_A2:            "A2-",
		SPT_B2:            "B2-",
		PPH_21_L1A:        "PPH21-L1A-",
		PPH_21_L1B:        "PPH21-L1B-",
		PPH_21_L2:         "PPH21-L2-",
		PPH_21_L3:         "PPH21-L3-",
		WITHHOLDING_SLIPS: "BP-",
	};

	it("declares every ExportSource with its documented prefix", () => {
		for (const source of Object.keys(expectedPrefixes) as ExportSource[]) {
			expect(getExportSourceSpec(source).prefix).toBe(expectedPrefixes[source]);
		}
	});

	it("falls back to the PPN Keluaran declaration, not to a bare prefix", () => {
		// The fallback used to be a `default` entry in a prefix map, so a missing
		// source lost its columns too. Resolving to OUTPUT_TAX's whole
		// declaration means an unrecognised source still produces a usable
		// spreadsheet rather than an empty one.
		const outputTax = getExportSourceSpec("OUTPUT_TAX");

		expect(getExportSourceSpec(undefined)).toBe(outputTax);
		expect(getExportSourceSpec("NOT_A_SOURCE" as ExportSource)).toBe(outputTax);
	});
});

// ============================================================
// downloadXLSXFile
// ============================================================
describe("downloadWorkbookFile", () => {
	it("executes without error when given 2D rows", () => {
		const originalCreate = URL.createObjectURL;
		const originalRevoke = URL.revokeObjectURL;
		const originalDocument = globalThis.document;
		let created = false;
		let revoked = false;
		let clicked = false;

		URL.createObjectURL = () => {
			created = true;
			return "blob:fake-url";
		};
		URL.revokeObjectURL = () => {
			revoked = true;
		};
		(globalThis as unknown as { document: unknown }).document = {
			createElement: () => ({
				href: "",
				download: "",
				click: () => {
					clicked = true;
				},
			}),
		};

		const rows = [
			["Header 1", "Header 2"],
			["Value 1", 1000],
		];

		expect(() => {
			downloadWorkbookFile(XLSX, rows, "test.xlsx", "Sheet1");
		}).not.toThrow();

		expect(created).toBe(true);
		expect(revoked).toBe(true);
		expect(clicked).toBe(true);

		URL.createObjectURL = originalCreate;
		URL.revokeObjectURL = originalRevoke;
		(globalThis as unknown as { document: unknown }).document = originalDocument;
	});
});

// ============================================================
// downloadXLSXFile / downloadCSVFile — the AOA writers behind the
// result-export seam, driven through a fake SheetJS loader so the
// lazy entry points are measured without awaiting the real chunk.
// ============================================================
describe("downloadXLSXFile / downloadCSVFile", () => {
	it("loads SheetJS through the injected loader and downloads the workbook", async () => {
		const doc = stubFakeDom().doc;
		const created: FakeEl[] = [];
		const create = doc.createElement.bind(doc);
		vi.spyOn(doc, "createElement").mockImplementation((tag) => {
			const el = create(tag);
			created.push(el);
			return el;
		});
		vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:cindieh");
		vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		const loadXlsx = vi.fn(async () => XLSX as unknown as XlsxModule);

		await downloadXLSXFile([["A"], [1]], "hasil.xlsx", "Sheet1", {}, loadXlsx);

		expect(loadXlsx).toHaveBeenCalledOnce();
		const anchor = created[created.length - 1];
		expect(anchor.download).toBe("hasil.xlsx");
		expect(anchor.clicks).toBe(1);
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("propagates a failed chunk load to the caller (the seam reports it)", async () => {
		const loadXlsx = vi.fn(async () => {
			throw new Error("chunk tidak tersedia");
		});
		await expect(
			downloadXLSXFile([["A"]], "hasil.xlsx", "Sheet1", {}, loadXlsx),
		).rejects.toThrow("chunk tidak tersedia");
	});

	it("writes the AOA grid as a BOM-prefixed CSV under the given name", async () => {
		const doc = stubFakeDom().doc;
		const created: FakeEl[] = [];
		const create = doc.createElement.bind(doc);
		vi.spyOn(doc, "createElement").mockImplementation((tag) => {
			const el = create(tag);
			created.push(el);
			return el;
		});
		const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:cindieh");
		vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

		downloadCSVFile([["A", "B"], ["x,y", 2]], "hasil.csv");

		const anchor = created[created.length - 1];
		expect(anchor.download).toBe("hasil.csv");
		expect(anchor.clicks).toBe(1);
		const blob = createObjectURL.mock.calls[0][0] as Blob;
		const bytes = new Uint8Array(await blob.arrayBuffer());
		expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
		expect(await blob.text()).toContain('"x,y",2');
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});
});

// ============================================================
// The lazy SheetJS chunk — the seam that keeps ~330KB off the
// page-load path (see exporter.ts / build.cjs).
// ============================================================
describe("createXlsxChunkLoader", () => {
	it("imports at most once across many loads", async () => {
		const importer = vi.fn(async () => XLSX as unknown as XlsxModule);
		const loader = createXlsxChunkLoader(importer);

		await loader.load("chrome-extension://x/content/xlsx.js");
		await loader.load("chrome-extension://x/content/xlsx.js");
		const third = await loader.load("chrome-extension://x/content/xlsx.js");

		expect(importer).toHaveBeenCalledOnce();
		expect(third).toBe(XLSX);
	});

	it("retries after a failed load instead of replaying the rejection", async () => {
		let attempt = 0;
		const importer = vi.fn(async () => {
			attempt += 1;
			if (attempt === 1) throw new Error("chunk unreachable");
			return XLSX as unknown as XlsxModule;
		});
		const loader = createXlsxChunkLoader(importer);

		await expect(loader.load("url")).rejects.toThrow("chunk unreachable");
		// The cache must have been dropped, so the next export can still work.
		await expect(loader.load("url")).resolves.toBe(XLSX);
		expect(importer).toHaveBeenCalledTimes(2);
	});
});

describe("XLSX_CHUNK_PATH", () => {
	it("points at the web-accessible chunk the build emits", () => {
		expect(XLSX_CHUNK_PATH).toBe("content/xlsx.js");
	});
});

// ============================================================
// The grid-export entry points: rows in, a named file out
// ============================================================
// exportCSV and writeXlsxFile are what the toolbar's Ekspor button calls, and
// they were the module's uncovered functions: measure `processData`, the
// filename ladder and the workbook builders, but never the two calls that put
// the result on the user's disk.

describe("exportCSV / writeXlsxFile (DOM)", () => {
	/** One PPN Keluaran row, in the JSON shape the scraper hands the exporter. */
	const exportData: ExportData = {
		source: "OUTPUT_TAX",
		fields: ["TaxInvoiceNumber", "SellingPrice", "VAT", "Reference"],
		data: [
			{
				TaxInvoiceNumber: "0400000001",
				SellingPrice: 568000,
				VAT: 62480,
				Reference: "REF-001",
				TaxInvoicePeriod: "4",
				TaxInvoiceYear: "2026",
			},
		],
	};

	let doc: FakeDoc;
	/** Every element created during the call — the download anchor is one. */
	let created: FakeEl[];
	let createObjectURL: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		doc = stubFakeDom().doc;
		created = [];
		const create = doc.createElement.bind(doc);
		vi.spyOn(doc, "createElement").mockImplementation((tag) => {
			const el = create(tag);
			created.push(el);
			return el;
		});
		createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:cindieh");
		vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("writes the mapped CSV under the generated name", async () => {
		exportCSV(exportData);

		const anchor = created[created.length - 1];
		expect(anchor.download).toBe(`${generateDynamicFilename(exportData)}.csv`);
		// The source's prefix is part of that name, not decoration.
		expect(anchor.download).toMatch(/^FPK-\d{6}\.csv$/);
		expect(anchor.clicks).toBe(1);

		// …and the bytes behind it are the declared sheet: first the UTF-8 BOM
		// Excel needs, checked in the BYTES because Blob.text() decodes UTF-8
		// and eats a leading BOM (the string view can never see it)…
		const blob = createObjectURL.mock.calls[0][0] as Blob;
		const bytes = new Uint8Array(await blob.arrayBuffer());
		expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);

		// …then the header row in the exporter's Indonesian labels.
		const csv = await blob.text();
		expect(csv.split("\n")[0]).toContain("NO FAKTUR");
		expect(csv).toContain("0400000001");
	});

	it("writes a real workbook under the generated name", async () => {
		writeXlsxFile(XLSX as unknown as XlsxModule, exportData);

		const anchor = created[created.length - 1];
		expect(anchor.download).toBe(`${generateDynamicFilename(exportData)}.xlsx`);
		expect(anchor.download).toMatch(/^FPK-\d{6}\.xlsx$/);
		expect(anchor.clicks).toBe(1);

		// An xlsx is a zip: if the workbook never made it into the blob, these
		// two bytes are where it shows.
		const blob = createObjectURL.mock.calls[0][0] as Blob;
		const head = new Uint8Array(await blob.arrayBuffer()).slice(0, 2);
		expect([...head]).toEqual([0x50, 0x4b]);
	});

	it("does nothing at all when there is no document to download into", () => {
		// The exporter is also imported by tests and by callers that run outside a
		// page; the guard is what keeps that from throwing.
		vi.stubGlobal("document", undefined);

		expect(() => exportCSV(exportData)).not.toThrow();
		expect(createObjectURL).not.toHaveBeenCalled();
	});
});
