// Unit tests for reference-search-run.ts — the orchestration of one
// client-side Referensi search (ADR-0046): the exact probe, the scope
// scan, superseding, and the messages the panel is told. Every
// page-world operation is a fake here; the install wiring that binds
// the real ones is pinned by scraper-boot.unit.test.ts.
import { describe, expect, it, vi } from "vitest";
import {
  createReferenceSearch,
  type ReferenceSearchDeps,
  type ScopeRowsResult,
} from "../content/reference-search-run";
import {
  referenceSearchScopeOf,
  REFERENCE_SEARCH_MAX_SCANNED_ROWS,
  REFERENCE_SEARCH_SCAN_CACHE_TTL_MS,
} from "../content/reference-search";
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
  /** The exact filter the fake page currently holds, after every set/clear. */
  currentExactFilter: () => string | null;
  probeExact: ReturnType<typeof vi.fn<ReferenceSearchDeps["probeExact"]>>;
  fetchScopeRows: ReturnType<typeof vi.fn<ReferenceSearchDeps["fetchScopeRows"]>>;
  waitForTemplate: ReturnType<typeof vi.fn<ReferenceSearchDeps["waitForTemplate"]>>;
  setBusy: (busy: boolean) => void;
  /** Advance the injected clock so the scan cache's TTL can be exercised. */
  advanceTime: (ms: number) => void;
  /** Simulate a Run adopting the displayed exact filter (the install wiring drops search ownership). */
  claimExactFilter: () => void;
}

function makeHarness(overrides: Partial<ReferenceSearchDeps> = {}): Harness {
  const emitted: ScrapeMessage[] = [];
  const exactFilter: Array<string | null> = [];
  let busy = false;
  let currentTime = 1_000_000;

  const probeExact = vi.fn(async () => false);
  const fetchScopeRows = vi.fn(
    async (
      _template: CapturedRequest,
      _shouldStop: () => boolean,
      onProgress: (scanned: number) => void,
    ): Promise<ScopeRowsResult> => {
      onProgress(SCOPE_ROWS.length);
      return { rows: SCOPE_ROWS, truncated: false };
    },
  );
  const waitForTemplate = vi.fn(async () => TEMPLATE);

  let currentExact: string | null = null;
  let exactOwner: number | null = null;
  const deps: ReferenceSearchDeps = {
    waitForTemplate,
    probeExact,
    fetchScopeRows,
    setExactFilter: (value, owner) => {
      currentExact = value;
      exactOwner = value === null ? null : owner;
      exactFilter.push(value);
    },
    clearExactFilterIfCurrent: (value, owner) => {
      if (exactOwner === owner && currentExact === value) {
        currentExact = null;
        exactOwner = null;
        exactFilter.push(null);
      }
    },
    isBusy: () => busy,
    now: () => currentTime,
    emit: (msg) => {
      emitted.push(msg);
    },
    ...overrides,
  };

  return {
    search: createReferenceSearch(deps),
    emitted,
    exactFilter,
    currentExactFilter: () => currentExact,
    probeExact,
    fetchScopeRows,
    waitForTemplate,
    setBusy: (next) => {
      busy = next;
    },
    advanceTime: (ms) => {
      currentTime += ms;
    },
    claimExactFilter: () => {
      exactOwner = null;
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
      truncation: null,
    });
    expect(h.exactFilter).toEqual(["EE-030", null]);
    expect(h.search.cache()).toMatchObject({
      value: "EE-030",
      scanned: 3,
      truncation: null,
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
  it("names the server-side short fetch as the truncation cause when below the cap", async () => {
    const h = makeHarness({
      fetchScopeRows: vi.fn<ReferenceSearchDeps["fetchScopeRows"]>(async (_t, _c, onProgress) => {
        onProgress(SCOPE_ROWS.length);
        return { rows: SCOPE_ROWS, truncated: true };
      }),
    });
    await h.search.start("EE-030");
    expect(readyOf(h)).toMatchObject({
      mode: "client",
      count: 2,
      scanned: SCOPE_ROWS.length,
      truncation: "server",
    });
    expect(h.search.cache()?.truncation).toBe("server");
  });

  it("names the scan cap as the truncation cause when the scan reaches it", async () => {
    const h = makeHarness({
      fetchScopeRows: vi.fn<ReferenceSearchDeps["fetchScopeRows"]>(async (_t, _c, onProgress) => {
        onProgress(REFERENCE_SEARCH_MAX_SCANNED_ROWS);
        return { rows: SCOPE_ROWS, truncated: false };
      }),
    });
    await h.search.start("EE-030");
    expect(readyOf(h)).toMatchObject({
      mode: "client",
      count: 2,
      scanned: REFERENCE_SEARCH_MAX_SCANNED_ROWS,
      truncation: "cap",
    });
    expect(h.search.cache()?.truncation).toBe("cap");
  });

  it("refuses to start while a Run owns the page, without touching the template", async () => {
    const h = makeHarness();
    h.setBusy(true);
    await h.search.start("EE-030");
    expect(h.emitted).toEqual([
      expect.objectContaining({ type: "REFERENCE_SEARCH_ERROR", value: "EE-030", reason: "busy" }),
    ]);
    expect(h.waitForTemplate).not.toHaveBeenCalled();
    expect(h.exactFilter).toEqual([]);
  });

  it("refuses to clear the exact filter while a Run owns the page", async () => {
    const h = makeHarness({ probeExact: vi.fn(async () => true) });
    await h.search.start("EE-0300/09/26");
    expect(h.currentExactFilter()).toBe("EE-0300/09/26");

    h.setBusy(true);
    await h.search.start("");

    expect(h.currentExactFilter()).toBe("EE-0300/09/26");
    expect(h.emitted.at(-1)).toMatchObject({
      type: "REFERENCE_SEARCH_ERROR",
      value: "",
      reason: "busy",
    });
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
      expect.objectContaining({ type: "REFERENCE_SEARCH_ERROR", value: "EE-030", reason: "busy" }),
    ]);
    expect(probeExact).not.toHaveBeenCalled();
    expect(h.exactFilter).toEqual([]);
  });

  it("reports that the grid must be shown first when no template arrives", async () => {
    const h = makeHarness({ waitForTemplate: vi.fn(async () => null) });
    await h.search.start("EE-030");
    expect(h.emitted).toEqual([
      expect.objectContaining({ type: "REFERENCE_SEARCH_ERROR", value: "EE-030", reason: "no-template" }),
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
    expect(error).toMatchObject({ type: "REFERENCE_SEARCH_ERROR", value: "EE-030", reason: "failed" });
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
    let releaseFirst!: (result: ScopeRowsResult) => void;
    let call = 0;
    const fetchScopeRows = vi.fn<ReferenceSearchDeps["fetchScopeRows"]>(
      async (_t, _c, onProgress) => {
        call++;
        if (call === 1) {
          return new Promise<ScopeRowsResult>((resolve) => {
            releaseFirst = resolve;
          });
        }
        onProgress(1);
        return { rows: [{ Reference: "EE-0200/09/26" }], truncated: false };
      },
    );
    const h = makeHarness({ fetchScopeRows });

    const first = h.search.start("EE-01");
    // Let the first search reach its (parked) scan.
    await vi.waitFor(() => expect(fetchScopeRows).toHaveBeenCalledTimes(1));

    const second = h.search.start("EE-02");
    await second;
    expect(h.search.cache()).toMatchObject({ value: "EE-02" });

    releaseFirst({ rows: [{ Reference: "EE-0100/09/26" }], truncated: false });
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

  it("a superseded probe does not clear the newer search's exact filter", async () => {
    let releaseFirst!: (hit: boolean) => void;
    let call = 0;
    const probeExact = vi.fn<ReferenceSearchDeps["probeExact"]>(async () => {
      call++;
      if (call === 1) {
        return new Promise<boolean>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return true;
    });
    const h = makeHarness({ probeExact });

    const first = h.search.start("EE-0100/09/26");
    await vi.waitFor(() => expect(probeExact).toHaveBeenCalledTimes(1));

    // The newer search probes, hits, and keeps ITS exact filter.
    const second = h.search.start("EE-0200/09/26");
    await second;
    expect(h.currentExactFilter()).toBe("EE-0200/09/26");

    // The superseded probe finally returns: it must not delete the
    // filter now holding the newer search's value.
    releaseFirst(true);
    await first;

    expect(h.currentExactFilter()).toBe("EE-0200/09/26");
    expect(h.exactFilter).toEqual(["EE-0100/09/26", "EE-0200/09/26"]);
    const readys = h.emitted.filter((m) => m.type === "REFERENCE_SEARCH_READY");
    expect(readys).toHaveLength(1);
    expect(readys[0]).toMatchObject({ value: "EE-0200/09/26", mode: "equals" });
  });

  it("a superseded probe does not clear a filter a Run adopted", async () => {
    let releaseProbe!: (hit: boolean) => void;
    const probeExact = vi.fn(
      async () =>
        new Promise<boolean>((resolve) => {
          releaseProbe = resolve;
        }),
    );
    const h = makeHarness({ probeExact });

    const first = h.search.start("EE-0100/09/26");
    await vi.waitFor(() => expect(probeExact).toHaveBeenCalledTimes(1));

    // A Run starts from the filtered grid: it cancels the search and
    // adopts the filter as the scope it scrapes.
    h.search.cancel();
    h.claimExactFilter();

    releaseProbe(true);
    await first;

    expect(h.currentExactFilter()).toBe("EE-0100/09/26");
    expect(h.emitted).toEqual([]);
  });

  it("aborts the in-flight probe when a newer search supersedes it", async () => {
    let firstSignal: AbortSignal | undefined;
    const probeExact = vi.fn<ReferenceSearchDeps["probeExact"]>(
      async (_template, _value, signal) => {
        if (!firstSignal) {
          firstSignal = signal;
          return new Promise<boolean>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("aborted")));
          });
        }
        return true;
      },
    );
    const h = makeHarness({ probeExact });

    const first = h.search.start("EE-0100/09/26");
    await vi.waitFor(() => expect(probeExact).toHaveBeenCalledTimes(1));

    await h.search.start("EE-0200/09/26");
    await first;

    expect(firstSignal?.aborted).toBe(true);
    expect(h.currentExactFilter()).toBe("EE-0200/09/26");
    expect(h.emitted.filter((m) => m.type === "REFERENCE_SEARCH_READY")).toHaveLength(1);
  });

  it("cancel() during a scan drops its result silently", async () => {
    let release!: (result: ScopeRowsResult) => void;
    const fetchScopeRows = vi.fn<ReferenceSearchDeps["fetchScopeRows"]>(
      async () =>
        new Promise<ScopeRowsResult>((resolve) => {
          release = resolve;
        }),
    );
    const h = makeHarness({ fetchScopeRows });

    const pending = h.search.start("EE-030");
    await vi.waitFor(() => expect(fetchScopeRows).toHaveBeenCalledTimes(1));
    h.search.cancel();
    release({ rows: SCOPE_ROWS, truncated: false });
    await pending;

    expect(readyOf(h)).toBeUndefined();
    expect(h.search.cache()).toBeNull();
  });
});

describe("reference search — short-lived scope scan cache", () => {
  const OTHER_TEMPLATE = {
    ...TEMPLATE,
    rawBody: JSON.stringify({
      Filters: [{ PropertyName: "TaxInvoicePeriod", Value: "TD.00701", MatchMode: "equals" }],
      First: 0,
      Rows: 10,
    }),
  } as CapturedRequest;

  it("a repeated search in the same scope reuses the scanned rows, while the exact probe still runs", async () => {
    const h = makeHarness();
    await h.search.start("EE-030");
    expect(h.fetchScopeRows).toHaveBeenCalledTimes(1);
    expect(h.probeExact).toHaveBeenCalledTimes(1);

    await h.search.start("EE-030");

    expect(h.probeExact).toHaveBeenCalledTimes(2);
    expect(h.fetchScopeRows).toHaveBeenCalledTimes(1);
    const readys = h.emitted.filter((m) => m.type === "REFERENCE_SEARCH_READY");
    expect(readys).toHaveLength(2);
    expect(readys[1]).toMatchObject({
      type: "REFERENCE_SEARCH_READY",
      value: "EE-030",
      mode: "client",
      count: 2,
      scanned: 3,
      truncation: null,
    });
    expect(h.search.cache()).toMatchObject({ value: "EE-030", scanned: 3, truncation: null });
    expect(h.exactFilter.at(-1)).toBeNull();
  });

  it("serves a different prefix from the same cached scope without scanning again", async () => {
    const h = makeHarness();
    await h.search.start("EE-030");
    await h.search.start("EE-0301");

    expect(h.fetchScopeRows).toHaveBeenCalledTimes(1);
    const readys = h.emitted.filter((m) => m.type === "REFERENCE_SEARCH_READY");
    expect(readys.at(-1)).toMatchObject({ value: "EE-0301", mode: "client", count: 1 });
    expect(h.search.cache()?.matches).toEqual([SCOPE_ROWS[2]]);
  });

  it("keeps a truncated scan's cause when serving it from cache", async () => {
    const fetchScopeRows = vi.fn<ReferenceSearchDeps["fetchScopeRows"]>(async (_t, _c, onProgress) => {
      onProgress(SCOPE_ROWS.length);
      return { rows: SCOPE_ROWS, truncated: true };
    });
    const h = makeHarness({ fetchScopeRows });
    await h.search.start("EE-030");
    await h.search.start("EE-030");

    expect(fetchScopeRows).toHaveBeenCalledTimes(1);
    const readys = h.emitted.filter((m) => m.type === "REFERENCE_SEARCH_READY");
    expect(readys).toHaveLength(2);
    expect(readys[1]).toMatchObject({ mode: "client", count: 2, truncation: "server" });
  });

  it("re-scans once the TTL has expired", async () => {
    const h = makeHarness();
    await h.search.start("EE-030");
    expect(h.fetchScopeRows).toHaveBeenCalledTimes(1);

    h.advanceTime(REFERENCE_SEARCH_SCAN_CACHE_TTL_MS);
    await h.search.start("EE-030");

    expect(h.fetchScopeRows).toHaveBeenCalledTimes(2);
  });

  it("re-scans when the grid's scope changed (a different template)", async () => {
    const waitForTemplate = vi
      .fn<ReferenceSearchDeps["waitForTemplate"]>()
      .mockResolvedValueOnce(TEMPLATE)
      .mockResolvedValueOnce(OTHER_TEMPLATE);
    const h = makeHarness({ waitForTemplate });

    await h.search.start("EE-030");
    await h.search.start("EE-030");

    expect(h.fetchScopeRows).toHaveBeenCalledTimes(2);
    expect(h.emitted.filter((m) => m.type === "REFERENCE_SEARCH_READY")).toHaveLength(2);
  });

  it("cancel() drops the cached rows as well as the served result", async () => {
    const h = makeHarness();
    await h.search.start("EE-030");
    h.search.cancel();
    expect(h.search.cache()).toBeNull();

    await h.search.start("EE-030");
    expect(h.fetchScopeRows).toHaveBeenCalledTimes(2);
  });

  it("invalidateScanCache drops the rows but leaves the served result", async () => {
    const h = makeHarness();
    await h.search.start("EE-030");

    h.search.invalidateScanCache();

    expect(h.search.cache()).toMatchObject({ value: "EE-030", scanned: 3 });
    await h.search.start("EE-030");
    expect(h.fetchScopeRows).toHaveBeenCalledTimes(2);
  });

  it("observeCaptured keeps the rows for the same scope and drops them for another", async () => {
    const same = makeHarness();
    await same.search.start("EE-030");
    same.search.observeCaptured(TEMPLATE);
    await same.search.start("EE-030");
    expect(same.fetchScopeRows).toHaveBeenCalledTimes(1);

    const moved = makeHarness();
    await moved.search.start("EE-030");
    moved.search.observeCaptured(OTHER_TEMPLATE);
    await moved.search.start("EE-030");
    expect(moved.fetchScopeRows).toHaveBeenCalledTimes(2);
  });
});
