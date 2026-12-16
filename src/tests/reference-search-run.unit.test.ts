// Unit tests for reference-search-run.ts — the orchestration of one
// client-side Referensi search (ADR-0046): the exact probe, the scope
// scan, superseding, and the messages the panel is told. Every
// page-world operation is a fake here; the install wiring that binds
// the real ones is pinned by scraper-boot.unit.test.ts.
import { describe, expect, it, vi } from "vitest";
import {
  createReferenceSearch,
  type ReferenceSearchDeps,
} from "../content/reference-search-run";
import { referenceSearchScopeOf, REFERENCE_SEARCH_MAX_SCANNED_ROWS } from "../content/reference-search";
import { parseGridBody } from "../content/grid-request";
import type { CapturedRequest, ScrapeMessage } from "../content/scraper-types";

const TEMPLATE = {
  url: "https://coretaxdjp.pajak.go.id/api/GetEfakturOutputList",
  headers: {},
  body: null,
  rawBody: JSON.stringify({
    Filters: [{ PropertyName: "TaxInvoicePeriod", Value: "TD.00712", MatchMode: "equals" }],
    First: 0,
    Rows: 10,
  }),
  response: {},
  initialData: [],
  initialFirst: 0,
  source: "OUTPUT_TAX",
} as CapturedRequest;

const SCOPE_ROWS = [
  { Reference: "EE-0300/09/26" },
  { Reference: "XX-9999/01/26" },
  { Reference: "EE-0301/09/26" },
];

interface Harness {
  search: ReturnType<typeof createReferenceSearch>;
  emitted: ScrapeMessage[];
  exactFilter: Array<string | null>;
  probeExact: ReturnType<typeof vi.fn<ReferenceSearchDeps["probeExact"]>>;
  fetchScopeRows: ReturnType<typeof vi.fn<ReferenceSearchDeps["fetchScopeRows"]>>;
  waitForTemplate: ReturnType<typeof vi.fn<ReferenceSearchDeps["waitForTemplate"]>>;
  setBusy: (busy: boolean) => void;
}

function makeHarness(overrides: Partial<ReferenceSearchDeps> = {}): Harness {
  const emitted: ScrapeMessage[] = [];
  const exactFilter: Array<string | null> = [];
  let busy = false;

  const probeExact = vi.fn(async () => false);
  const fetchScopeRows = vi.fn(
    async (
      _template: CapturedRequest,
      _isCancelled: () => boolean,
      onProgress: (scanned: number) => void,
    ) => {
      onProgress(SCOPE_ROWS.length);
      return SCOPE_ROWS;
    },
  );
  const waitForTemplate = vi.fn(async () => TEMPLATE);

  const deps: ReferenceSearchDeps = {
    waitForTemplate,
    probeExact,
    fetchScopeRows,
    setExactFilter: (value) => {
      exactFilter.push(value);
    },
    isBusy: () => busy,
    emit: (msg) => {
      emitted.push(msg);
    },
    ...overrides,
  };

  return {
    search: createReferenceSearch(deps),
    emitted,
    exactFilter,
    probeExact,
    fetchScopeRows,
    waitForTemplate,
    setBusy: (next) => {
      busy = next;
    },
  };
}

const readyOf = (h: Harness) =>
  h.emitted.find((m) => m.type === "REFERENCE_SEARCH_READY");

describe("reference search — exact probe first", () => {
  it("keeps the exact filter and reports ready with equals on a probe hit, without scanning", async () => {
    const h = makeHarness({ probeExact: vi.fn(async () => true) });
    await h.search.start("EE-0300/09/26");

    expect(readyOf(h)).toMatchObject({ type: "REFERENCE_SEARCH_READY", value: "EE-0300/09/26", mode: "equals", count: null });
    expect(h.fetchScopeRows).not.toHaveBeenCalled();
    expect(h.exactFilter).toEqual(["EE-0300/09/26"]);
    expect(h.search.cache()).toBeNull();
  });

  it("normalises the value before probing and reporting", async () => {
    const h = makeHarness({ probeExact: vi.fn(async () => true) });
    await h.search.start("  ee-0300/09/26 ");
    expect(h.exactFilter).toEqual(["EE-0300/09/26"]);
    expect(readyOf(h)).toMatchObject({ value: "EE-0300/09/26" });
  });

  it("scans on the client when the probe misses, and clears the exact filter for the scan", async () => {
    const h = makeHarness();
    await h.search.start("ee-030");

    expect(readyOf(h)).toMatchObject({
      type: "REFERENCE_SEARCH_READY",
      value: "EE-030",
      mode: "client",
      count: 2,
      scanned: 3,
      truncated: false,
    });
    expect(h.exactFilter).toEqual(["EE-030", null]);
    expect(h.search.cache()).toMatchObject({
      value: "EE-030",
      scanned: 3,
      truncated: false,
      scope: referenceSearchScopeOf(parseGridBody(TEMPLATE.rawBody)),
    });
    expect(h.search.cache()?.matches).toEqual([SCOPE_ROWS[0], SCOPE_ROWS[2]]);
    // Progress went out while scanning, with the cumulative count.
    expect(h.emitted).toContainEqual({ type: "REFERENCE_SEARCH_PROGRESS", value: "EE-030", scanned: 3 });
  });

  it("still scans when the probe itself fails", async () => {
    const h = makeHarness({
      probeExact: vi.fn(async () => {
        throw new Error("HTTP 504");
      }),
    });
    await h.search.start("EE-030");
    expect(readyOf(h)).toMatchObject({ mode: "client", count: 2 });
  });

  it("reports a zero-count client ready (not an error) when nothing matches", async () => {
    const h = makeHarness();
    await h.search.start("ZZ-9999");
    expect(readyOf(h)).toMatchObject({ mode: "client", count: 0 });
    expect(h.search.cache()?.matches).toEqual([]);
  });
});

describe("reference search — bounds and failures", () => {
  it("marks the result truncated when the scan reaches the cap", async () => {
    const h = makeHarness({
      fetchScopeRows: vi.fn(async (_t, _c, onProgress) => {
        onProgress(REFERENCE_SEARCH_MAX_SCANNED_ROWS);
        return SCOPE_ROWS;
      }),
    });
    await h.search.start("EE-030");
    expect(readyOf(h)).toMatchObject({
      mode: "client",
      count: 2,
      scanned: REFERENCE_SEARCH_MAX_SCANNED_ROWS,
      truncated: true,
    });
    expect(h.search.cache()?.truncated).toBe(true);
  });

  it("refuses to start while a Run owns the page, without touching the template", async () => {
    const h = makeHarness();
    h.setBusy(true);
    await h.search.start("EE-030");
    expect(h.emitted).toEqual([
      expect.objectContaining({ type: "REFERENCE_SEARCH_ERROR", value: "EE-030" }),
    ]);
    expect(h.waitForTemplate).not.toHaveBeenCalled();
    expect(h.exactFilter).toEqual([]);
  });

  it("refuses when a Run starts while the template wait is in flight", async () => {
    let busy = false;
    const probeExact = vi.fn(async () => true);
    const h = makeHarness({
      isBusy: () => busy,
      waitForTemplate: vi.fn(async () => {
        busy = true;
        return TEMPLATE;
      }),
      probeExact,
    });
    await h.search.start("EE-030");
    expect(h.emitted).toEqual([
      expect.objectContaining({ type: "REFERENCE_SEARCH_ERROR", value: "EE-030" }),
    ]);
    expect(probeExact).not.toHaveBeenCalled();
    expect(h.exactFilter).toEqual([]);
  });

  it("reports that the grid must be shown first when no template arrives", async () => {
    const h = makeHarness({ waitForTemplate: vi.fn(async () => null) });
    await h.search.start("EE-030");
    expect(h.emitted).toEqual([
      expect.objectContaining({ type: "REFERENCE_SEARCH_ERROR", value: "EE-030" }),
    ]);
    expect(h.fetchScopeRows).not.toHaveBeenCalled();
  });

  it("reports a scan failure and leaves no filter or cache behind", async () => {
    const h = makeHarness({
      fetchScopeRows: vi.fn(async () => {
        throw new Error("3 error berturut-turut: HTTP 500");
      }),
    });
    await h.search.start("EE-030");
    const error = h.emitted.find((m) => m.type === "REFERENCE_SEARCH_ERROR");
    expect(error).toMatchObject({ type: "REFERENCE_SEARCH_ERROR", value: "EE-030" });
    expect(h.search.cache()).toBeNull();
    expect(h.exactFilter.at(-1)).toBeNull();
  });

  it("clearing the box drops the cache and the exact filter, silently", async () => {
    const h = makeHarness();
    await h.search.start("EE-030");
    expect(h.search.cache()).not.toBeNull();
    const emittedBefore = h.emitted.length;

    await h.search.start("");
    expect(h.search.cache()).toBeNull();
    expect(h.exactFilter.at(-1)).toBeNull();
    expect(h.emitted).toHaveLength(emittedBefore);
  });
});

describe("reference search — superseding", () => {
  it("a newer search wins; the superseded one reports nothing and caches nothing", async () => {
    let releaseFirst!: (rows: Record<string, unknown>[]) => void;
    let call = 0;
    const fetchScopeRows = vi.fn(
      async (
        _t: CapturedRequest,
        _c: () => boolean,
        onProgress: (scanned: number) => void,
      ) => {
        call++;
        if (call === 1) {
          return new Promise<Record<string, unknown>[]>((resolve) => {
            releaseFirst = resolve;
          });
        }
        onProgress(1);
        return [{ Reference: "EE-0200/09/26" }];
      },
    );
    const h = makeHarness({ fetchScopeRows });

    const first = h.search.start("EE-01");
    // Let the first search reach its (parked) scan.
    await vi.waitFor(() => expect(fetchScopeRows).toHaveBeenCalledTimes(1));

    const second = h.search.start("EE-02");
    await second;
    expect(h.search.cache()).toMatchObject({ value: "EE-02" });

    releaseFirst([{ Reference: "EE-0100/09/26" }]);
    await first;

    const readys = h.emitted.filter((m) => m.type === "REFERENCE_SEARCH_READY");
    expect(readys).toHaveLength(1);
    expect(readys[0]).toMatchObject({ value: "EE-02", count: 1 });
    expect(h.search.cache()).toMatchObject({ value: "EE-02" });
    expect(h.emitted.filter((m) => m.type === "REFERENCE_SEARCH_ERROR")).toEqual([]);
  });

  it("superseded mid-probe leaves no exact filter behind and reports nothing", async () => {
    let releaseProbe!: (hit: boolean) => void;
    const probeExact = vi.fn(
      async () =>
        new Promise<boolean>((resolve) => {
          releaseProbe = resolve;
        }),
    );
    const h = makeHarness({ probeExact });

    const first = h.search.start("EE-0300/09/26");
    await vi.waitFor(() => expect(probeExact).toHaveBeenCalledTimes(1));

    await h.search.start("");
    releaseProbe(true);
    await first;

    expect(h.emitted).toEqual([]);
    expect(h.search.cache()).toBeNull();
    expect(h.exactFilter.at(-1)).toBeNull();
    expect(h.fetchScopeRows).not.toHaveBeenCalled();
  });

  it("cancel() during a scan drops its result silently", async () => {
    let release!: (rows: Record<string, unknown>[]) => void;
    const fetchScopeRows = vi.fn(
      async () =>
        new Promise<Record<string, unknown>[]>((resolve) => {
          release = resolve;
        }),
    );
    const h = makeHarness({ fetchScopeRows });

    const pending = h.search.start("EE-030");
    await vi.waitFor(() => expect(fetchScopeRows).toHaveBeenCalledTimes(1));
    h.search.cancel();
    release(SCOPE_ROWS);
    await pending;

    expect(readyOf(h)).toBeUndefined();
    expect(h.search.cache()).toBeNull();
  });
});
