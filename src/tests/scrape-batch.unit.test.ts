import { describe, expect, it } from "vitest";
import {
  MEASURED_SWEEP_FILTERS,
  readCapturedGridRequest,
} from "../content/scrape-batch";
import {
  capturedFilters,
  rawBodyOf,
  rawBodyWithFilters,
  type EfakturSource,
} from "./__mocks__/grid-requests";

/** The one measured grid, and its names as the table records them. */
const SOURCE: EfakturSource = "OUTPUT_TAX";
const PERIOD_PROPERTY = MEASURED_SWEEP_FILTERS.OUTPUT_TAX?.period ?? "";
const YEAR_PROPERTY = MEASURED_SWEEP_FILTERS.OUTPUT_TAX?.year ?? "";

// The captured body — the portal's own request of 2026-10-06, kept in
// grid-requests.ts with its provenance — rather than a body described here. The
// reading below is then proved against what the portal actually sends.
const CAPTURED = rawBodyOf(SOURCE);

/** The one reading of a body on the measured grid. */
function readingOf(raw: string, source: EfakturSource = SOURCE) {
  return readCapturedGridRequest(raw, source);
}

/** A captured-shaped body carrying one period value (and the year). */
function bodyWithPeriod(value: unknown): string {
  return rawBodyWithFilters(SOURCE, [
    { PropertyName: PERIOD_PROPERTY, Value: value },
    { PropertyName: YEAR_PROPERTY, Value: "2026" },
  ]);
}

describe("the portal's period code, through the reading", () => {
  it("reads the period the captured request is on, and plans twelve from it", () => {
    const reading = readingOf(CAPTURED);
    // Measured live: TD.00708 is August, and the plan is the portal's own
    // twelve codes derived from that one value.
    expect(reading.period).toBe("TD.00708");
    expect(reading.plan()).toEqual([
      "TD.00701", "TD.00702", "TD.00703", "TD.00704",
      "TD.00705", "TD.00706", "TD.00707", "TD.00708",
      "TD.00709", "TD.00710", "TD.00711", "TD.00712",
    ]);
    expect(reading.year).toBe("2026");
  });

  it("reads no period from a body with no filters", () => {
    expect(readingOf("{}").period).toBeNull();
    expect(readingOf("{}").plan()).toEqual([]);
  });

  it("plans from the first code of PPN Masukan's list-valued period (ADR-0043)", () => {
    expect(readingOf(rawBodyOf("INPUT_TAX"), "INPUT_TAX").period).toBe("TD.00709");
  });

  it("refuses to plan when the captured value is not a period code", () => {
    // Guessing here is what would produce twelve empty months that read as
    // "this taxpayer has no data".
    expect(readingOf(bodyWithPeriod("")).plan()).toEqual([]);
    expect(readingOf(bodyWithPeriod("2026")).plan()).toEqual([]);
    expect(readingOf(bodyWithPeriod("TD.00713")).plan()).toEqual([]); // no month 13
    expect(readingOf(bodyWithPeriod("TD.00700")).plan()).toEqual([]);
  });

  it("plans fewer periods when asked for fewer", () => {
    expect(readingOf(CAPTURED).plan(3)).toEqual(["TD.00701", "TD.00702", "TD.00703"]);
    expect(readingOf(CAPTURED).plan(0)).toEqual([]);
    expect(readingOf(CAPTURED).plan(99)).toHaveLength(12);
  });
});

describe("re-requesting the grid for one period", () => {
  it("changes the period and nothing else", () => {
    const overrides = readingOf(CAPTURED).overridesForPeriod("TD.00701", 0, 500) as {
      Filters: Record<string, unknown>[];
      First: number;
      Rows: number;
    };

    expect(overrides.First).toBe(0);
    expect(overrides.Rows).toBe(500);
    expect(overrides.Filters[0]).toEqual({
      PropertyName: PERIOD_PROPERTY,
      Value: "TD.00701",
      MatchMode: "equals",
      CaseSensitive: true,
    });
    // The year filter and the status filter survive untouched — a batch that
    // dropped the status filter would export drafts the user never asked for.
    expect(overrides.Filters[1]).toEqual({
      PropertyName: YEAR_PROPERTY,
      Value: "2026",
      MatchMode: "equals",
      CaseSensitive: true,
    });
    expect(overrides.Filters[2]).toMatchObject({
      PropertyName: "TaxInvoiceStatus",
      Value: ["CREATED", "APPROVED", "SAVED_INVALID"],
      MatchMode: "contains",
    });
  });

  it("derives every period's overrides from the one parse, without mutating the body", () => {
    const reading = readingOf(CAPTURED);
    const first = reading.overridesForPeriod("TD.00701", 0, 500) as { Filters: { Value: unknown }[] };
    const second = reading.overridesForPeriod("TD.00702", 0, 500) as { Filters: { Value: unknown }[] };
    expect(first.Filters[0].Value).toBe("TD.00701");
    expect(second.Filters[0].Value).toBe("TD.00702");
    // The captured body itself is untouched by either derivation.
    const before = JSON.parse(CAPTURED) as { Filters: { Value: unknown }[] };
    expect(before.Filters[0].Value).toBe("TD.00708");
  });

  it("refuses a grid whose filters were never measured", () => {
    // The removed hint door used to sweep this body on a name plus a value in
    // the measured format. With no measured row, nothing may be re-requested:
    // twelve months of a grid nobody has read is a file the user cannot trust.
    const body = rawBodyOf(SOURCE);

    expect(() => readCapturedGridRequest(body, "SPT_A2").overridesForPeriod("TD.00701", 0, 500)).toThrow();
  });

  it("rewrites PPN Masukan's list-valued period as the one code the portal reads", () => {
    // Measured on the portal (ADR-0043): the LIST is what the portal sends and
    // the STRING is what it reads, with the filter's own MatchMode kept.
    const captured = rawBodyOf("INPUT_TAX");
    const overrides = readingOf(captured, "INPUT_TAX").overridesForPeriod("TD.00701", 0, 500) as {
      Filters: Record<string, unknown>[];
    };
    expect(overrides.Filters[0]).toEqual({
      PropertyName: "TaxInvoicePeriod",
      Value: "TD.00701",
      MatchMode: "contains",
      CaseSensitive: true,
      AsString: false,
    });
  });

  it("refuses when the request has no period filter at all", () => {
    // Silently scraping the same period twelve times and calling it a year is
    // the worst outcome available, so this is a hard stop. The body is the
    // capture with its period filter taken away — the portal's own request
    // minus one filter, not a request invented for the test.
    const body = rawBodyWithFilters(
      SOURCE,
      capturedFilters(SOURCE).filter((filter) => filter.PropertyName !== PERIOD_PROPERTY),
    );
    expect(() => readingOf(body).overridesForPeriod("TD.00701", 0, 500)).toThrow(/TaxInvoicePeriod/);
    expect(() => readingOf("{}").overridesForPeriod("TD.00701", 0, 500)).toThrow(/TaxInvoicePeriod/);
    expect(() => readingOf("not json").overridesForPeriod("TD.00701", 0, 500)).toThrow(
      /TaxInvoicePeriod/,
    );
  });
});
