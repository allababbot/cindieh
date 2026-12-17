// ============================================================
// SEARCH-BUTTON.TS — is this button the portal's search button?
// ============================================================
// Two copies of this question used to live in the two worlds
// (main-actions.triggerSearch in the isolated world,
// scraper-intercept.triggerXhrCapture in the MAIN world), and they
// had drifted: the MAIN copy also matched the English text
// "search", the isolated copy did not.
//
// The union is kept on purpose: "search" is included even though
// the isolated copy never matched it. Widening to the MAIN copy's
// vocabulary is the safe direction, because that copy already ships
// live in the page — a button the portal labels "Search" is the
// same button whether the click that asks for it comes from a
// scrape or from a reference search. Narrowing to the isolated
// copy would silently stop eliciting captures on any grid whose
// button is spelled in English.
//
// Pure on purpose (precedent: grid-request.ts, page-pacing.ts): no
// DOM, no browser API, no imports. Each world keeps its own
// adapter — how a button is found, clicked and timed stays with
// the world that clicks (scraper-intercept.ts in the MAIN world,
// search-trigger.ts in the isolated world); only the answer to
// "is this the portal's search button" is shared, here.
// ============================================================

/** Button texts (lower-cased substrings) that mark the portal's search button. */
export const SEARCH_BUTTON_TEXTS = ["cari", "search", "refresh"] as const;

/** Icon classes on a descendant that mark the portal's search button. */
export const SEARCH_BUTTON_ICON_CLASSES = ["pi-search", "pi-refresh", "pi-filter"] as const;

/**
 * The facts about one button the matcher decides on: its id, its
 * text, and the icon classes present under it. Adapters collect
 * these from whatever handle their world has (a real element, a
 * captured context's button list) and ask the one question.
 */
export interface SearchButtonFacts {
  /** The button's id, or null/undefined when it has none. */
  id?: string | null;
  /** The button's text content, or null/undefined when it has none. */
  text?: string | null;
  /** Class tokens present on the button or its descendants. */
  iconClasses?: readonly string[];
}

/**
 * Whether a button is the portal's search/refresh button.
 *
 * Cindieh's own injected buttons are excluded first: they carry
 * pi-search/pi-refresh icons of their own and a `ch-` id prefix, and
 * clicking one to elicit a capture would ask the extension to
 * search itself.
 */
export function isPortalSearchButton(facts: SearchButtonFacts): boolean {
  if (facts.id?.startsWith("ch-")) return false;
  const text = facts.text?.toLowerCase() ?? "";
  if (SEARCH_BUTTON_TEXTS.some((word) => text.includes(word))) return true;
  const icons = facts.iconClasses ?? [];
  return SEARCH_BUTTON_ICON_CLASSES.some((icon) => icons.includes(icon));
}
