// ============================================================
// REFERENCE-SEARCH-RUN.TS — one client-side Referensi search, driven
// ============================================================
// The orchestration half of a reference search (ADR-0046): probe the
// server with an exact match, and on a miss fetch the scope the grid
// is showing and match the prefix here. This module owns the search's
// lifecycle — superseding, the cache the grid rewrite reads, and the
// messages the panel is told — and nothing else: every page-world
// operation (waiting for a grid template, the probe request, the
// paginated fetch, the filter state) arrives through injected deps,
// so the whole decision is unit-tested with fakes and the install
// wiring in scraper-install.ts stays the adapter it is (ADR-0038).
//
// A search is NOT a Run (no runId, no completion): it is the portal
// grid being filtered, started from a search box. It is still
// single-flight — a new search supersedes the one in flight, a Run
// starting cancels it, and the scan stops at the same consecutive-
// error breaker and scanned-row cap every fetch obeys. The install
// wiring feeds both of those in through the deps (`isBusy` and the
// paginated fetch's own stop check).

import { debugLog } from "./debug";
import { parseGridBody } from "./grid-request";
import {
  REFERENCE_SEARCH_MAX_SCANNED_ROWS,
  REFERENCE_SEARCH_SCAN_CACHE_TTL_MS,
  filterRowsByReferencePrefix,
  normalizeReferenceSearchValue,
  referenceSearchScopeOf,
} from "./reference-search";
import type {
  CapturedRequest,
  ReferenceSearchTruncation,
  ScrapeMessage,
} from "./scraper-types";

/** What a finished client-side scan leaves behind for the grid rewrite to serve. */
export interface ReferenceSearchCache {
  /** The normalised prefix the matches were found for. */
  value: string;
  /** Every row of the scanned scope whose Referensi starts with `value`, in fetch order. */
  matches: Record<string, unknown>[];
  /** The scope signature (reference-search.ts) those rows were scanned from. */
  scope: string;
  /** How many scope rows were pulled to find them. */
  scanned: number;
  /** Why the scan stopped short, or null when it covered the scope. */
  truncation: ReferenceSearchTruncation;
}

/** What one scope fetch returns: the rows pulled, and whether the fetch itself ended short. */
export interface ScopeRowsResult {
  /** Every row the fetch collected, in fetch order. */
  rows: Record<string, unknown>[];
  /**
   * True when the server's own row total says more rows exist than were
   * collected (a page size the portal capped below the requested step —
   * the finding `scrapePaginated` already reports for a Run). Distinct
   * from the scan cap: the READY message's `truncated` is either one.
   */
  truncated: boolean;
}

export interface ReferenceSearchDeps {
  /**
   * The next usable grid request template, waiting for the portal to
   * produce one when none is cached yet. Null when the wait timed
   * out or the search was cancelled — the caller cannot tell those
   * apart from a null, and does not need to.
   */
  waitForTemplate: (isCancelled: () => boolean) => Promise<CapturedRequest | null>;
  /**
   * One exact-match request (`equals`, Rows=10) against the template.
   * The caller sets the exact filter before calling and reads the
   * answer from the return value; the request itself is the page
   * world's business. True when the server returned any row. `signal`
   * aborts the request when the search is superseded or cancelled, so
   * a dead probe does not hold a request open until its timeout.
   */
  probeExact: (
    template: CapturedRequest,
    value: string,
    signal: AbortSignal,
  ) => Promise<boolean>;
  /**
   * Every row of the template's scope, fetched page by page with the
   * extension's pacing (install binds this to the paginated loop).
   * `shouldStop` must stop the fetch — it is wider than this search's
   * own cancellation (the caller folds the scan cap and a Run owning
   * the page into it); `onProgress` reports the cumulative scanned
   * count after each page.
   */
  fetchScopeRows: (
    template: CapturedRequest,
    shouldStop: () => boolean,
    onProgress: (scanned: number) => void,
  ) => Promise<ScopeRowsResult>;
  /**
   * Set (or, with null, clear) the Reference entry in the page
   * world's filter state — what `injectFilters` writes into the
   * portal's own requests. The exact filter stays set after a probe
   * hit, so the portal's display request (and its pagination) asks
   * the server for the same rows; a client-side result clears it,
   * because the server would answer the prefix with nothing and the
   * rewrite serves the matches instead. `token` is the search's own,
   * recorded as the filter's owner so only that search can retreat
   * from it later.
   */
  setExactFilter: (value: string | null, token: number) => void;
  /**
   * Clear the exact filter only if this search still owns it — the
   * superseded probe's retreat. By the time a cancelled probe returns,
   * a newer search may have written its own filter, or a Run may have
   * started from the filtered grid and adopted the filter as the scope
   * it scrapes: clearing in either case would delete THEIR filter, not
   * this search's. Ownership is the token that set it, checked together
   * with the value, so a Run adoption and a same-value rewrite are both
   * respected.
   */
  clearExactFilterIfCurrent: (value: string, token: number) => void;
  /** True while a Run owns the page — a search must not fetch beside one. */
  isBusy: () => boolean;
  /** Clock for the scan cache's short TTL (injected so unit tests control it). */
  now: () => number;
  /** Tell the isolated world what the panel should say. */
  emit: (msg: ScrapeMessage) => void;
}

export interface ReferenceSearchHandle {
  /** Search for a (normalised inside) value; "" clears the search. Never rejects. */
  start(value: string): Promise<void>;
  /** Supersede whatever is in flight and drop the served result and the scan cache. The exact filter is left alone. */
  cancel(): void;
  /** Drop the cached scope rows (filter changes make them stale), keeping any served result. */
  invalidateScanCache(): void;
  /**
   * A portal grid request was captured: keep the cached scope rows only
   * when the request still describes the same scope; a different scope
   * (the user moved the grid's filters) drops them.
   */
  observeCaptured(template: CapturedRequest): void;
  /** The client-side result the grid rewrite serves, or null outside one. */
  cache(): ReferenceSearchCache | null;
}

/**
 * The in-memory rows of the last client scan, keyed by the scope they
 * were fetched for. One entry only: memory stays bounded to one scope's
 * rows (at most the scan cap) and the TTL keeps the data fresh enough for
 * repeated searches in the same grid view.
 */
interface CachedScopeScan {
  /** source + url + scope signature: a different grid/scope never hits it. */
  key: string;
  /** The scope signature alone (what the grid rewrite compares against). */
  scope: string;
  rows: Record<string, unknown>[];
  scanned: number;
  truncation: ReferenceSearchTruncation;
  storedAt: number;
}

/** The cache key for one template: the grid it belongs to plus its filter scope. */
function scanCacheKeyOf(template: CapturedRequest): string {
  const scope = referenceSearchScopeOf(parseGridBody(template.rawBody));
  if (!scope) return "";
  return `${template.source}\n${template.url}\n${scope}`;
}

export function createReferenceSearch(deps: ReferenceSearchDeps): ReferenceSearchHandle {
  // Monotonic per search: a superseded search recognises itself by
  // its token no longer being current, the same shape the scraper's
  // run identity uses (ADR-0010) without borrowing a Run it is not.
  let token = 0;
  let activeCache: ReferenceSearchCache | null = null;
  // The last scanned scope's rows, kept for a short window so a repeated
  // or refined prefix search on the same grid view does not rescan it.
  let scanCache: CachedScopeScan | null = null;
  // The probe request currently in flight, aborted the moment this
  // search is superseded or cancelled so it does not hold a request
  // open (and its exact filter in place) until the timeout.
  let activeProbe: AbortController | null = null;

  const abortActiveProbe = (): void => {
    activeProbe?.abort();
    activeProbe = null;
  };

  const refuseWhileBusy = (value: string): void => {
    deps.emit({
      type: "REFERENCE_SEARCH_ERROR",
      value,
      reason: "busy",
      message:
        "Pencarian Referensi tidak dapat dijalankan saat proses lain sedang berjalan. Coba lagi setelah proses selesai.",
    });
  };

  const publishClientResult = (
    value: string,
    rows: readonly Record<string, unknown>[],
    scope: string,
    scanned: number,
    truncation: ReferenceSearchTruncation,
  ): void => {
    activeCache = {
      value,
      matches: filterRowsByReferencePrefix(rows, value),
      scope,
      scanned,
      truncation,
    };
    deps.emit({
      type: "REFERENCE_SEARCH_READY",
      value,
      mode: "client",
      count: activeCache.matches.length,
      scanned,
      truncation,
    });
  };

  async function start(rawValue: string): Promise<void> {
    const value = normalizeReferenceSearchValue(rawValue);
    const myToken = ++token;
    abortActiveProbe();
    activeCache = null;
    const isCancelled = (): boolean => token !== myToken;

    // A Run owns the page: refuse before touching the filter state. A
    // clear while an export runs would delete the exact filter that
    // export is scraping with (and the isolated world must not click
    // Cari into it either), so the busy check comes ahead of the empty
    // value too.
    if (deps.isBusy()) {
      refuseWhileBusy(value);
      return;
    }

    if (!value) {
      deps.setExactFilter(null, myToken);
      return;
    }

    try {
      const template = await deps.waitForTemplate(isCancelled);
      if (isCancelled()) return;
      if (!template) {
        deps.emit({
          type: "REFERENCE_SEARCH_ERROR",
          value,
          reason: "no-template",
          message:
            "Data grid belum tersedia. Tampilkan data grid terlebih dahulu, lalu cari Referensi lagi.",
        });
        return;
      }
      if (deps.isBusy()) {
        refuseWhileBusy(value);
        return;
      }

      const templateScope = referenceSearchScopeOf(parseGridBody(template.rawBody));
      const cacheKey = scanCacheKeyOf(template);

      // 1. The exact probe: a full typed reference is the server's to
      //    answer, in one request, including its pagination.
      deps.setExactFilter(value, myToken);
      const probeController = new AbortController();
      activeProbe = probeController;
      let hit = false;
      try {
        hit = await deps.probeExact(template, value, probeController.signal);
      } catch (err) {
        // A failed probe (a 504, a timeout) must not end the search:
        // the client scan below answers the same question, slower. A
        // cancelled probe's abort is not a failure worth logging.
        if (!isCancelled()) {
          debugLog("Reference exact probe failed, scanning on the client:", err);
        }
      } finally {
        if (activeProbe === probeController) activeProbe = null;
      }
      if (isCancelled()) {
        // Superseded mid-probe: leave no filter behind for a search
        // that is no longer the user's current question — but only
        // OUR filter. A newer search may already have set its own, or
        // a Run may have started from the filtered grid and adopted
        // this filter as its scope, so ownership (value and token) is
        // checked by the install wiring.
        deps.clearExactFilterIfCurrent(value, myToken);
        return;
      }
      if (hit) {
        deps.emit({
          type: "REFERENCE_SEARCH_READY",
          value,
          mode: "equals",
          count: null,
          scanned: 0,
          truncation: null,
        });
        return;
      }

      // 2. The client scan: the scope's rows, page by page, matched
      //    here. A recent scan of the SAME scope is reused instead of
      //    fetching it again (ADR-0046); the exact probe above still
      //    ran, because a full reference is the server's to answer. The
      //    cap rides in the stop check, so the fetch stops itself once
      //    enough rows have been pulled.
      deps.setExactFilter(null, myToken);
      const cached =
        cacheKey && scanCache && scanCache.key === cacheKey &&
        deps.now() - scanCache.storedAt < REFERENCE_SEARCH_SCAN_CACHE_TTL_MS
          ? scanCache
          : null;
      if (cached) {
        debugLog(`Reference search "${value}" served from cached scope scan`);
        publishClientResult(value, cached.rows, cached.scope, cached.scanned, cached.truncation);
        return;
      }

      let scanned = 0;
      const atCap = (): boolean => isCancelled() || deps.isBusy() || scanned >= REFERENCE_SEARCH_MAX_SCANNED_ROWS;
      const scope = await deps.fetchScopeRows(template, atCap, (count) => {
        scanned = count;
        if (!isCancelled()) {
          deps.emit({ type: "REFERENCE_SEARCH_PROGRESS", value, scanned: count });
        }
      });
      if (isCancelled()) return;

      const rows = scope.rows;
      const scannedTotal = Math.max(scanned, rows.length);
      // Truncated by either bound, and the cause travels so the panel
      // can say which one fired: the scan cap, or a fetch the server
      // cut short (its own total says more rows exist than were pulled).
      const hitCap = scannedTotal >= REFERENCE_SEARCH_MAX_SCANNED_ROWS;
      const truncation: ReferenceSearchTruncation = hitCap
        ? "cap"
        : scope.truncated
          ? "server"
          : null;
      if (cacheKey) {
        scanCache = {
          key: cacheKey,
          scope: templateScope,
          rows,
          scanned: scannedTotal,
          truncation,
          storedAt: deps.now(),
        };
      }
      publishClientResult(value, rows, templateScope, scannedTotal, truncation);
    } catch (err) {
      if (isCancelled()) return;
      activeCache = null;
      deps.setExactFilter(null, myToken);
      deps.emit({
        type: "REFERENCE_SEARCH_ERROR",
        value,
        reason: "failed",
        message: `Pencarian Referensi "${value}" gagal: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  return {
    start,
    cancel(): void {
      token++;
      abortActiveProbe();
      activeCache = null;
      scanCache = null;
    },
    invalidateScanCache(): void {
      scanCache = null;
    },
    observeCaptured(template: CapturedRequest): void {
      if (scanCache && scanCacheKeyOf(template) !== scanCache.key) {
        scanCache = null;
      }
    },
    cache(): ReferenceSearchCache | null {
      return activeCache;
    },
  };
}
