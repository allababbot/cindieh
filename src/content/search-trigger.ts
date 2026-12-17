// ============================================================
// SEARCH-TRIGGER.TS — the isolated world's adapter for asking the
// portal grid to search
// ============================================================
// The matcher (is this the portal's search button?) lives in the
// pure search-button.ts, shared with the MAIN world. What stays
// here is the isolated world's own way of acting on it: find the
// button in the page, wait SEARCH_CLICK_DELAY_MS, and click only
// if the caller's guard still allows it at click time (a Run may
// have started during the delay — ADR-0046). The MAIN world keeps
// its paginator-first eliciting of its own in scraper-intercept.ts.
// ============================================================

import { debugLog, debugWarn } from "./debug";
import { isPortalSearchButton, SEARCH_BUTTON_ICON_CLASSES } from "./search-button";

/** How long to wait before clicking the portal's search button. */
const SEARCH_CLICK_DELAY_MS = 100;

/**
 * Find and click the portal's search/refresh button, after a short
 * delay, unless `shouldClick` refuses at click time.
 *
 * `scheduleDelay` defaults to the global setTimeout in production;
 * tests pass a stub to capture the click without touching the DOM
 * timer.
 */
export function triggerSearch(
  scheduleDelay: (fn: () => void, ms: number) => unknown = setTimeout,
  shouldClick: () => boolean = () => true,
): void {
  const searchBtn = Array.from(document.querySelectorAll("button")).find((btn) =>
    isPortalSearchButton({
      id: btn.id,
      text: btn.textContent,
      iconClasses: SEARCH_BUTTON_ICON_CLASSES.filter((icon) => !!btn.querySelector(`.${icon}`)),
    }),
  ) as HTMLButtonElement | undefined;

  if (searchBtn) {
    debugLog("Triggering search via button:", searchBtn.textContent?.trim());
    scheduleDelay(() => {
      if (shouldClick()) searchBtn.click();
    }, SEARCH_CLICK_DELAY_MS);
  } else {
    debugWarn("Could not find search/refresh button");
  }
}
