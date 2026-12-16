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
  filterRowsByReferencePrefix,
  normalizeReferenceSearchValue,
  referenceSearchScopeOf,
} from "./reference-search";
import type { CapturedRequest, ScrapeMessage } from "./scraper-types";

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
  /** True when the scan stopped at the cap, so the matches may be incomplete. */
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
   * world's business. True when the server returned any row.
   */
  probeExact: (template: CapturedRequest, value: string) => Promise<boolean>;
  /**
   * Every row of the template's scope, fetched page by page with the
   * extension's pacing (install binds this to the paginated loop).
   * `isCancelled` must stop the fetch; `onProgress` reports the
   * cumulative scanned count after each page.
   */
  fetchScopeRows: (
    template: CapturedRequest,
    isCancelled: () => boolean,
    onProgress: (scanned: number) => void,
  ) => Promise<Record<string, unknown>[]>;
  /**
   * Set (or, with null, clear) the Reference entry in the page
   * world's filter state — what `injectFilters` writes into the
   * portal's own requests. The exact filter stays set after a probe
   * hit, so the portal's display request (and its pagination) asks
   * the server for the same rows; a client-side result clears it,
   * because the server would answer the prefix with nothing and the
   * rewrite serves the matches instead.
   */
  setExactFilter: (value: string | null) => void;
  /** True while a Run owns the page — a search must not fetch beside one. */
  isBusy: () => boolean;
  /** Tell the isolated world what the panel should say. */
  emit: (msg: ScrapeMessage) => void;
}

export interface ReferenceSearchHandle {
  /** Search for a (normalised inside) value; "" clears the search. Never rejects. */
  start(value: string): Promise<void>;
  /** Supersede whatever is in flight and drop the cache. The exact filter is left alone. */
  cancel(): void;
  /** The client-side result the grid rewrite serves, or null outside one. */
  cache(): ReferenceSearchCache | null;
}

export function createReferenceSearch(deps: ReferenceSearchDeps): ReferenceSearchHandle {
  // Monotonic per search: a superseded search recognises itself by
  // its token no longer being current, the same shape the scraper's
  // run identity uses (ADR-0010) without borrowing a Run it is not.
  let token = 0;
  let activeCache: ReferenceSearchCache | null = null;

  async function start(rawValue: string): Promise<void> {
    const value = normalizeReferenceSearchValue(rawValue);
    const myToken = ++token;
    activeCache = null;
    const isCancelled = (): boolean => token !== myToken;

    if (!value) {
      deps.setExactFilter(null);
      return;
    }

    if (deps.isBusy()) {
      deps.emit({
        type: "REFERENCE_SEARCH_ERROR",
        value,
        message:
          "Pencarian Referensi tidak dapat dijalankan saat proses lain sedang berjalan. Coba lagi setelah proses selesai.",
      });
      return;
    }

    try {
      const template = await deps.waitForTemplate(isCancelled);
      if (isCancelled()) return;
      if (!template) {
        deps.emit({
          type: "REFERENCE_SEARCH_ERROR",
          value,
          message:
            "Data grid belum tersedia. Tampilkan data grid terlebih dahulu, lalu cari Referensi lagi.",
        });
        return;
      }
      if (deps.isBusy()) {
        deps.emit({
          type: "REFERENCE_SEARCH_ERROR",
          value,
          message:
            "Pencarian Referensi tidak dapat dijalankan saat proses lain sedang berjalan. Coba lagi setelah proses selesai.",
        });
        return;
      }

      // 1. The exact probe: a full typed reference is the server's to
      //    answer, in one request, including its pagination.
      deps.setExactFilter(value);
      let hit = false;
      try {
        hit = await deps.probeExact(template, value);
      } catch (err) {
        // A failed probe (a 504, a timeout) must not end the search:
        // the client scan below answers the same question, slower.
        debugLog("Reference exact probe failed, scanning on the client:", err);
      }
      if (isCancelled()) {
        // Superseded mid-probe: leave no filter behind for a search
        // that is no longer the user's current question.
        deps.setExactFilter(null);
        return;
      }
      if (hit) {
        deps.emit({
          type: "REFERENCE_SEARCH_READY",
          value,
          mode: "equals",
          count: null,
          scanned: 0,
          truncated: false,
        });
        return;
      }

      // 2. The client scan: the scope's rows, page by page, matched
      //    here. The cap rides in the stop check, so the fetch stops
      //    itself once enough rows have been pulled.
      deps.setExactFilter(null);
      let scanned = 0;
      const atCap = (): boolean => isCancelled() || deps.isBusy() || scanned >= REFERENCE_SEARCH_MAX_SCANNED_ROWS;
      const rows = await deps.fetchScopeRows(template, atCap, (count) => {
        scanned = count;
        if (!isCancelled()) {
          deps.emit({ type: "REFERENCE_SEARCH_PROGRESS", value, scanned: count });
        }
      });
      if (isCancelled()) return;

      const scannedTotal = Math.max(scanned, rows.length);
      const truncated = scannedTotal >= REFERENCE_SEARCH_MAX_SCANNED_ROWS;
      activeCache = {
        value,
        matches: filterRowsByReferencePrefix(rows, value),
        scope: referenceSearchScopeOf(parseGridBody(template.rawBody)),
        scanned: scannedTotal,
        truncated,
      };
      deps.emit({
        type: "REFERENCE_SEARCH_READY",
        value,
        mode: "client",
        count: activeCache.matches.length,
        scanned: activeCache.scanned,
        truncated: activeCache.truncated,
      });
    } catch (err) {
      if (isCancelled()) return;
      activeCache = null;
      deps.setExactFilter(null);
      deps.emit({
        type: "REFERENCE_SEARCH_ERROR",
        value,
        message: `Pencarian Referensi "${value}" gagal: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  return {
    start,
    cancel(): void {
      token++;
      activeCache = null;
    },
    cache(): ReferenceSearchCache | null {
      return activeCache;
    },
  };
}
