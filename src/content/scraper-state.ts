// ============================================================
// SCRAPER-STATE.TS — the MAIN world's captured-request & filter state
// ============================================================
// One holder for the mutable state the MAIN world carries between
// messages: the captured Grid request (and who is waiting for the
// next one), the extension's injected filter state, and which
// search owns the Referensi exact filter. It used to be a scatter
// of `let`s inside installScraper, read and written from six
// places — the XHR patches were even handed the LIVE filter record
// across the seam, so any holder of that reference could mutate
// the state under the install wiring's feet.
//
// The holder sits BELOW its users (ADR-0035): scraper-install.ts
// binds the CaptureContext halves, the XHR patch deps and the
// reference-search deps from it; scraper-intercept and the patches
// never import it. Its import edges point down only (the captured
// request type, and the Referensi field/mode constants), so the
// MAIN world's closure stays a DAG.
//
// Two seams are worth naming:
//
//   - The patches read a SNAPSHOT of the filter state per send
//     (`filterSnapshot`), never the live record: injection reads
//     entries, it does not own them.
//   - Storing a capture and waking its waiters are two steps
//     (`storeCapture`, then `publishCapture`), because the install
//     wiring must let the reference search observe the capture
//     (drop a stale scan cache) between the two — the order the
//     original onCaptured handler kept.
// ============================================================

import type { CapturedRequest } from "./scraper-types";
import { REFERENCE_EXACT_MATCH_MODE, REFERENCE_FIELD } from "./reference-search";

/** One extension-injected filter: the value and the match mode it is sent with. */
export interface ExtensionFilter {
  value: unknown;
  matchMode: string;
}

/** The extension filter state by field name — the holder's, never handed out live. */
export type ExtensionFilterState = Record<string, ExtensionFilter>;

/** The captured request, the filter state, and the exact filter's ownership. */
export interface ScraperState {
  /** The most recently stored captured request, or null when none is held. */
  captured(): CapturedRequest | null;
  /** When the held capture was stored (epoch ms, 0 when none). */
  capturedAt(): number;
  /**
   * Store a freshly captured request as the held one — the assignment
   * START_PDF_DOWNLOAD and SCRAPE_BY_INVOICES rely on (dropping it
   * silently breaks both while a plain scrape keeps working).
   */
  storeCapture(captured: CapturedRequest, atMs: number): void;
  /**
   * Wake EVERY current capture subscriber with the stored request,
   * exactly once: subscribers are one-shot and are drained here.
   * Separate from storeCapture so the install wiring can observe
   * the capture (reference search scope check) in between.
   */
  publishCapture(captured: CapturedRequest): void;
  /** Drop the held capture (a filter change makes it stale). */
  invalidateCapture(): void;
  /**
   * Register a one-shot waiter for the next published capture.
   * Returns an unsubscribe that removes it without calling it.
   */
  subscribeCapture(fn: (req: CapturedRequest) => void): () => void;

  /** Set (or replace) one extension filter. */
  setFilter(field: string, filter: ExtensionFilter): void;
  /** Remove one extension filter, if present. */
  removeFilter(field: string): void;
  /** Read one extension filter, or undefined when unset. */
  filter(field: string): ExtensionFilter | undefined;
  /**
   * A shallow snapshot of the whole filter state, for the XHR
   * patches' per-send read. A copy: entries added or removed later
   * do not appear in it, and writing into it cannot reach the holder.
   */
  filterSnapshot(): ExtensionFilterState;
  /**
   * Take one filter out (returning it) for a caller that must hold
   * it aside temporarily — the reference scan holding the No. Faktur
   * filter so send() does not re-inject it into every scan page.
   */
  takeFilter(field: string): ExtensionFilter | undefined;
  /**
   * Put a held-aside filter back ONLY into an empty slot: a filter
   * set while it was held aside is newer and must not be overwritten.
   */
  restoreFilterIfAbsent(field: string, filter: ExtensionFilter | undefined): void;

  /**
   * Set the Referensi exact filter under a search's ownership token
   * (or, with null, clear it and release ownership). Ownership is
   * what lets a superseded probe's late retreat clear only its OWN
   * filter — never a newer search's, never a Run's (ADR-0046).
   */
  setExactFilter(value: string | null, token: number): void;
  /** Clear the exact filter only while `token` still owns it at `value`. */
  clearExactFilterIfCurrent(value: string, token: number): void;
  /**
   * Release exact-filter ownership WITHOUT clearing the filter: a Run
   * starting from the filtered grid adopts the filter as its scope.
   */
  adoptExactFilter(): void;
  /**
   * Release exact-filter ownership because a legacy filter message
   * changed the Reference field — a probe still in flight must find
   * its token no longer current when it retreats.
   */
  releaseExactFilterOwnership(): void;

  /**
   * THE one clear: held capture, capture time, capture subscribers,
   * every extension filter, and exact-filter ownership — RESET_SCRAPER's
   * state half. (Run cancellation, the reference search and the
   * invoice row map are the install wiring's own, cleared alongside.)
   */
  clear(): void;
}

export function createScraperState(): ScraperState {
  let heldCaptured: CapturedRequest | null = null;
  let heldCapturedAt = 0;
  const captureSubscribers: ((req: CapturedRequest) => void)[] = [];
  const filters: ExtensionFilterState = {};
  // Which writer owns filters[REFERENCE_FIELD]: the token of the search
  // that set it, or null once a Run adopted the filter, a legacy filter
  // message changed it, or it was cleared.
  let exactFilterOwner: number | null = null;

  const clearExactFilter = (): void => {
    delete filters[REFERENCE_FIELD];
    exactFilterOwner = null;
  };

  return {
    captured: () => heldCaptured,
    capturedAt: () => heldCapturedAt,

    storeCapture(captured, atMs) {
      heldCaptured = captured;
      heldCapturedAt = atMs;
    },

    publishCapture(captured) {
      const subs = [...captureSubscribers];
      captureSubscribers.length = 0;
      subs.forEach((s) => s(captured));
    },

    invalidateCapture() {
      heldCaptured = null;
      heldCapturedAt = 0;
    },

    subscribeCapture(fn) {
      captureSubscribers.push(fn);
      return () => {
        const idx = captureSubscribers.indexOf(fn);
        if (idx > -1) captureSubscribers.splice(idx, 1);
      };
    },

    setFilter(field, filter) {
      filters[field] = filter;
    },

    removeFilter(field) {
      delete filters[field];
    },

    filter(field) {
      return filters[field];
    },

    filterSnapshot() {
      return { ...filters };
    },

    takeFilter(field) {
      const held = filters[field];
      delete filters[field];
      return held;
    },

    restoreFilterIfAbsent(field, filter) {
      if (filter && !filters[field]) {
        filters[field] = filter;
      }
    },

    setExactFilter(value, token) {
      if (value) {
        filters[REFERENCE_FIELD] = { value, matchMode: REFERENCE_EXACT_MATCH_MODE };
        exactFilterOwner = token;
      } else {
        clearExactFilter();
      }
    },

    clearExactFilterIfCurrent(value, token) {
      if (exactFilterOwner === token && filters[REFERENCE_FIELD]?.value === value) {
        clearExactFilter();
      }
    },

    adoptExactFilter() {
      exactFilterOwner = null;
    },

    releaseExactFilterOwnership() {
      exactFilterOwner = null;
    },

    clear() {
      heldCaptured = null;
      heldCapturedAt = 0;
      captureSubscribers.length = 0;
      for (const key of Object.keys(filters)) {
        delete filters[key];
      }
      exactFilterOwner = null;
    },
  };
}
