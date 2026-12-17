// ============================================================
// SCRAPER-INTERCEPT.TS — XHR request interception logic
// ============================================================
// Extracted from the scraper.ts IIFE for testability.
// Contains the interceptRequest factory and the cache-validity
// and trigger helpers that operate on the capture half of the MAIN
// world's context (scraper-context.ts).
// ============================================================

import type { CapturedRequest } from "./scraper-types";
import { debugLog, debugWarn } from "./debug";
import { abortError, type CaptureContext } from "./scraper-context";
import { isPortalSearchButton, SEARCH_BUTTON_ICON_CLASSES } from "./search-button";

// ── Context
// The request-capture members (getLastCaptured, getLastCapturedTime,
// getVisibleGridSource, getCurrentPageSource, isWithholdingPage,
// subscribeCapture, queryElement, queryAllButtons, clickElement,
// setTimeout, clearTimeout) are the `CaptureContext` half of the MAIN
// world's one context (scraper-context.ts). All functions below accept
// that half directly, so a capture test stubs the capture and nothing else.

// ── Cache validity ──────────────────────────────────────

/** How long (ms) a captured request can be reused before forcing a fresh one. */
const CACHE_TTL_MS = 300_000; // 5 minutes

/**
 * Decide whether the currently cached request can satisfy a new interception.
 *
 * The cache is considered valid when ALL of the following hold:
 * - A request was previously captured.
 * - The capture is younger than CACHE_TTL_MS.
 * - The cached source matches either the visible grid or the current page.
 */
/** Whether the cached request belongs to the grid this page shows now — freshness aside. */
function cachedSourceMatches(ctx: CaptureContext): boolean {
  const last = ctx.getLastCaptured();
  if (!last) return false;

  const visibleSource = ctx.getVisibleGridSource();
  const pageSource = ctx.getCurrentPageSource();

  if (visibleSource !== null && last.source === visibleSource) return true;
  if (pageSource !== null && last.source === pageSource) return true;
  if (ctx.isWithholdingPage() && last.source === "WITHHOLDING_SLIPS") return true;

  return false;
}

export function isCacheValid(ctx: CaptureContext): boolean {
  if (!ctx.getLastCaptured()) return false;
  if (Date.now() - ctx.getLastCapturedTime() >= CACHE_TTL_MS) return false;

  return cachedSourceMatches(ctx);
}

// ── Trigger helpers ─────────────────────────────────────

/**
 * Attempt to trigger a fresh XHR by clicking the "Next Page" paginator
 * button, or fall back to any visible Search/Refresh/Filter button.
 * If neither is found, logs a warning and does nothing.
 *
 * Isolated behind `ctx` (queries + clicks go through the injected context)
 * so tests can verify which branch is taken without needing a real DOM.
 */
export function triggerXhrCapture(ctx: CaptureContext): void {
  const nextBtn = ctx.queryElement("button.p-paginator-next:not(.p-disabled)");
  if (nextBtn) {
    debugLog("Triggering Next Page...");
    ctx.clickElement(nextBtn);
    return;
  }

  debugLog("Next button not available/disabled. Trying fallback trigger...");
  // The matcher is the pure search-button.ts — the one definition both
  // worlds share. This adapter only collects the facts from the buttons
  // the capture context hands it; the paginator-first eliciting above
  // and the timing in interceptRequest stay MAIN-world business.
  const fallbackBtn = ctx.queryAllButtons().find((b) =>
    isPortalSearchButton({
      id: b.id,
      text: b.textContent,
      iconClasses: SEARCH_BUTTON_ICON_CLASSES.filter((icon) => !!b.querySelector(`.${icon}`)),
    }),
  );

  if (fallbackBtn) {
    debugLog("Triggering fallback button:", fallbackBtn.textContent?.trim());
    ctx.clickElement(fallbackBtn);
  } else {
    debugWarn("No trigger buttons found.");
  }
}

// ── Timeouts ────────────────────────────────────────────

/** How long (ms) after the trigger click to wait before giving up. */
const CAPTURE_TIMEOUT_MS = 15_000;
/** How long (ms) to wait before clicking the trigger button. */
const TRIGGER_DELAY_MS = 500;

// ── interceptRequest ────────────────────────────────────

/** What a caller is willing to do to get a fresh capture. */
export interface InterceptRequestOptions {
  /**
   * Click the paginator/search trigger after TRIGGER_DELAY_MS to
   * elicit a capture (the default, what a scrape wants). False waits
   * only for a request the portal sends on its own — a reference
   * search must never move the portal's grid to obtain its template;
   * with no template it simply reports that the grid is not shown.
   */
  elicitCapture?: boolean;
  /**
   * Reuse the last captured request past CACHE_TTL_MS when its source
   * still matches the grid shown. A scrape wants freshness (it will
   * elicit a new capture anyway); a reference search must not click,
   * and the portal's last own request is exactly the template its
   * scope is defined by — however long ago it was sent. Without this
   * a search on a grid displayed more than five minutes ago would
   * wait out the full capture timeout for a request nobody sends.
   */
  reuseStaleCache?: boolean;
}

/**
 * Wait for the next captured XHR request, reusing the cache when valid.
 *
 * Behaviour:
 * 1. If the cache is still valid, resolves immediately with the cached request.
 * 2. Otherwise, schedules a trigger click after TRIGGER_DELAY_MS (unless
 *    `elicitCapture` is false) and waits up to CAPTURE_TIMEOUT_MS for the
 *    XHR patch to call a capture subscriber.
 * 3. On timeout, rejects with a user-facing error message.
 *
 * All browser interactions (setTimeout, DOM queries) go through `ctx` so this
 * function is fully testable without a real browser environment.
 */
export function interceptRequest(
  ctx: CaptureContext,
  options: InterceptRequestOptions = {},
): Promise<CapturedRequest> {
  return new Promise<CapturedRequest>((resolve, reject) => {
    const signal = ctx.signal;
    if (signal?.aborted) {
      reject(abortError());
      return;
    }

    // Fast path: reuse cached request — fresh for everyone, or stale
    // but still this grid's own last request for a caller who asked.
    if (isCacheValid(ctx) || (options.reuseStaleCache === true && cachedSourceMatches(ctx))) {
      debugLog("Using cached request from history.");
      resolve(ctx.getLastCaptured()!);
      return;
    }

    let settled = false;
    let unsubscribe: (() => void) | undefined;
    const handles: unknown[] = [];
    const cleanup = () => {
      settled = true;
      for (const handle of handles) ctx.clearTimeout(handle);
      unsubscribe?.();
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      cleanup();
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      unsubscribe = ctx.subscribeCapture((req) => {
        if (settled) return;
        cleanup();
        resolve(req);
      });
      // A context may deliver a capture synchronously while subscribing.
      if (settled) {
        unsubscribe();
        return;
      }

      if (options.elicitCapture !== false) {
        handles.push(ctx.setTimeout(() => {
          if (!settled) triggerXhrCapture(ctx);
        }, TRIGGER_DELAY_MS));
      }

      handles.push(ctx.setTimeout(() => {
        if (settled) return;
        cleanup();
        reject(new Error(
          "Tidak ada request tertangkap (Timeout). Silakan muat ulang data atau klik tombol filter/cari di halaman.",
        ));
      }, CAPTURE_TIMEOUT_MS));
    } catch (error) {
      if (settled) return;
      cleanup();
      reject(error);
    }
  });
}


