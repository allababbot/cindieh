// Unit tests for reference-search.ts — the pure half of a Referensi search.
//
// The server vocabulary this module replaced is measured in tools/README.md
// (phases 1+2, 10 Dec 2026): every prefix spelling answers 0 rows, only
// `equals` with the full reference answers. What remains under test here
// is the client-side replacement's pure decisions: normalisation, the
// row predicate, the scope signature, and the page a rewritten grid
// response is built from (ADR-0046).
import { describe, expect, it } from "vitest";
import {
  REFERENCE_EXACT_MATCH_MODE,
  REFERENCE_FIELD,
  REFERENCE_SEARCH_MAX_SCANNED_ROWS,
  filterGridPayloadObject,
  filterRowsByReferencePrefix,
  gridPageRequestOf,
  normalizeReferenceSearchValue,
  pageOfMatches,
  referenceOfRow,
  referenceSearchScopeOf,
  rowMatchesReferencePrefix,
  sortRowsForGrid,
} from "../content/reference-search";
import { parseGridBody } from "../content/grid-request";

describe("reference-search — constants", () => {
  it("keeps the exact match as the only server mode and bounds the scan", () => {
    expect(REFERENCE_EXACT_MATCH_MODE).toBe("equals");
    expect(REFERENCE_FIELD).toBe("Reference");
    expect(REFERENCE_SEARCH_MAX_SCANNED_ROWS).toBe(20_000);
  });
});

describe("normalizeReferenceSearchValue / referenceOfRow", () => {
  it("trims and uppercases typed values, and answers empty for non-strings", () => {
    expect(normalizeReferenceSearchValue("  ee-0300 ")).toBe("EE-0300");
    expect(normalizeReferenceSearchValue("")).toBe("");
    expect(normalizeReferenceSearchValue(undefined)).toBe("");
    expect(normalizeReferenceSearchValue(42)).toBe("");
  });

  it("reads a row's Referensi trimmed and uppercased, empty when absent", () => {
    expect(referenceOfRow({ Reference: " ee-0300/09/26 " })).toBe("EE-0300/09/26");
    expect(referenceOfRow({ Reference: 123 })).toBe("123");
    expect(referenceOfRow({})).toBe("");
    expect(referenceOfRow({ Reference: null })).toBe("");
  });
});

describe("rowMatchesReferencePrefix / filterRowsByReferencePrefix", () => {
  const rows = [
    { Reference: "EE-0300/09/26" },
    { Reference: "ee-0301/09/26" },
    { Reference: "XX-9999/01/26" },
    { Reference: "" },
    {},
  ];

  it("matches case-insensitively by prefix and never on an empty prefix or reference", () => {
    expect(rowMatchesReferencePrefix(rows[0], "ee-03")).toBe(true);
    expect(rowMatchesReferencePrefix(rows[2], "EE-03")).toBe(false);
    expect(rowMatchesReferencePrefix(rows[3], "EE")).toBe(false);
    expect(rowMatchesReferencePrefix(rows[4], "EE")).toBe(false);
    expect(rowMatchesReferencePrefix(rows[0], "")).toBe(false);
    expect(rowMatchesReferencePrefix(rows[0], "  ")).toBe(false);
  });

  it("keeps only the matching rows, in order", () => {
    expect(filterRowsByReferencePrefix(rows, "EE-030")).toEqual([rows[0], rows[1]]);
    expect(filterRowsByReferencePrefix(rows, "ZZ")).toEqual([]);
  });
});

describe("referenceSearchScopeOf", () => {
  const body = (overrides: Record<string, unknown> = {}) =>
    parseGridBody(
      JSON.stringify({
        Filters: [{ PropertyName: "TaxInvoicePeriod", Value: "TD.00712", MatchMode: "equals" }],
        First: 0,
        Rows: 10,
        ...overrides,
      }),
    );

  it("ignores pagination, sorting, and the extension's own filters", () => {
    const scanned = referenceSearchScopeOf(body());
    const paged = referenceSearchScopeOf(
      body({
        First: 500,
        Rows: 500,
        SortField: "TaxInvoiceDate",
        SortOrder: -1,
        Filters: [
          { PropertyName: "TaxInvoicePeriod", Value: "TD.00712", MatchMode: "equals" },
          { PropertyName: "Reference", Value: "EE-03", MatchMode: "equals" },
          { PropertyName: "TaxInvoiceNumber", Value: "010", MatchMode: "equals" },
        ],
      }),
    );
    expect(paged).toBe(scanned);
  });

  it("reads entry spellings tolerantly", () => {
    const canonical = referenceSearchScopeOf(body());
    const lowered = referenceSearchScopeOf(
      parseGridBody(
        JSON.stringify({
          filters: [{ propertyName: "TaxInvoicePeriod", value: "TD.00712", MatchMode: "equals" }],
          First: 0,
          Rows: 10,
        }),
      ),
    );
    expect(lowered).toBe(canonical);
  });

  it("changes when the scope itself changes", () => {
    const december = referenceSearchScopeOf(body());
    const november = referenceSearchScopeOf(
      body({ Filters: [{ PropertyName: "TaxInvoicePeriod", Value: "TD.00711", MatchMode: "equals" }] }),
    );
    const withStatus = referenceSearchScopeOf(
      body({
        Filters: [
          { PropertyName: "TaxInvoicePeriod", Value: "TD.00712", MatchMode: "equals" },
          { PropertyName: "TaxInvoiceStatus", Value: "Normal", MatchMode: "equals" },
        ],
      }),
    );
    expect(november).not.toBe(december);
    expect(withStatus).not.toBe(december);
    expect(referenceSearchScopeOf(null)).toBe("");
  });
});

describe("gridPageRequestOf / sortRowsForGrid / pageOfMatches", () => {
  it("defaults to the first portal page and reads sort facts when sent", () => {
    expect(gridPageRequestOf(null)).toEqual({ first: 0, rows: 10, sortField: undefined, sortOrder: undefined });
    expect(gridPageRequestOf({ First: 20, Rows: 50, SortField: "Dpp", SortOrder: -1 })).toEqual({
      first: 20,
      rows: 50,
      sortField: "Dpp",
      sortOrder: -1,
    });
  });

  const rows = [
    { Reference: "B-2", Amount: 20 },
    { Reference: "A-1", Amount: 100 },
    { Reference: "C-3" },
  ];

  it("keeps fetch order without a sort field", () => {
    expect(sortRowsForGrid(rows, gridPageRequestOf({}))).toEqual(rows);
  });

  it("sorts numerically ascending and keeps empty values last in both directions", () => {
    const asc = sortRowsForGrid(rows, { first: 0, rows: 10, sortField: "Amount", sortOrder: 1 });
    const desc = sortRowsForGrid(rows, { first: 0, rows: 10, sortField: "Amount", sortOrder: -1 });
    expect(asc.map((r) => r.Reference)).toEqual(["B-2", "A-1", "C-3"]);
    expect(desc.map((r) => r.Reference)).toEqual(["A-1", "B-2", "C-3"]);
  });

  it("accepts the descending spelling and pages after sorting", () => {
    const page = pageOfMatches(rows, { first: 1, rows: 1, sortField: "Reference", sortOrder: "desc" });
    expect(page).toEqual([{ Reference: "B-2", Amount: 20 }]);
  });
});

describe("filterGridPayloadObject", () => {
  const matches = [{ Reference: "EE-0300/09/26" }, { Reference: "EE-0301/09/26" }, { Reference: "EE-0302/09/26" }];

  it("replaces Data with one page of matches and every total with the match count", () => {
    const response = {
      Payload: { Data: [{ Reference: "UNRELATED" }], TotalRecords: 11, Total: 999, Extra: "kept" },
      TopLevel: true,
    };
    const filtered = filterGridPayloadObject(response, matches, { first: 0, rows: 2 });
    expect(filtered).toEqual({
      Payload: { Data: matches.slice(0, 2), TotalRecords: 3, Total: 3, Extra: "kept" },
      TopLevel: true,
    });
  });

  it("always sets TotalRecords, even when the payload carried no total", () => {
    const filtered = filterGridPayloadObject({ Payload: { Data: [] } }, matches, { first: 3, rows: 10 });
    expect(filtered).toMatchObject({ Payload: { Data: [], TotalRecords: 3 } });
  });

  it("answers null for anything that is not a rows payload", () => {
    expect(filterGridPayloadObject(null, matches, { first: 0, rows: 10 })).toBeNull();
    expect(filterGridPayloadObject("nope", matches, { first: 0, rows: 10 })).toBeNull();
    expect(filterGridPayloadObject({ Payload: {} }, matches, { first: 0, rows: 10 })).toBeNull();
    expect(filterGridPayloadObject({ Data: [] }, matches, { first: 0, rows: 10 })).toBeNull();
  });
});
