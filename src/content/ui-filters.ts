// ============================================================
// UI-FILTERS.TS — Grid, toolbar, and multi-invoice filters
// ============================================================
// Injects filter inputs into table headers (grid filter) and
// the toolbar (toolbar filter) on the PPN Keluaran page, plus
// the No. Faktur (multi-invoice) filter on every efaktur page.
// ============================================================

import { hasReferenceFilter, isEfakturPage } from "./page-context";
import { createInjectionLoop } from "./injection-readiness";
import type { PageSurface } from "./page-surfaces";

const TOOLBAR_FILTER_WIDTH = "180px";

/**
 * How long to wait before trying the grid's filter again.
 *
 * The table is Angular's, and it is often not rendered yet when the page
 * state is applied — so the first attempt finds no header row to hang the
 * filter on, and one more try later covers it. The portal's own re-render
 * re-arms the same attempt.
 */
const GRID_FILTER_RETRY_DELAY_MS = 1500;

/**
 * What the grid's filter cell held before ours went in, and the timer of the
 * one retry that covers a table Angular has not rendered yet.
 */
let gridFilterOriginalNodes: Element[] | null = null;
let gridFilterRetryTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Finds column index by text.
 */
function findColumnIndex(headerRow: HTMLTableRowElement, searchTexts: string[]): number {
  const ths = Array.from(headerRow.querySelectorAll("th"));
  return ths.findIndex((th) => {
    const text = th.textContent?.trim().toLowerCase() || "";
    return searchTexts.some((s) => text.includes(s.toLowerCase()));
  });
}

/**
 * Inject filter inputs into the table header.
 *
 * Offered wherever the grid carries a Referensi column, so PPN Masukan gets it
 * too: a lookup there works, it just may return several rows that share the
 * seller's reference.
 */
export function injectGridFilters(): void {
  if (!hasReferenceFilter()) return;
  const thead = document.querySelector("thead");
  if (!thead) return;
  const headerRows = Array.from(thead.querySelectorAll("tr"));
  if (headerRows.length < 2) return;

  const mainHeaderRow = headerRows[0] as HTMLTableRowElement;
  const filterRow = headerRows[1] as HTMLTableRowElement;

  if (filterRow.querySelector("#ch-grid-filter-reference")) return;

  const refIdx = findColumnIndex(mainHeaderRow, ["Referensi", "Reference"]);
  if (refIdx === -1) return;

  const filterCells = Array.from(filterRow.querySelectorAll("th"));
  const refCell = filterCells[refIdx];
  if (!refCell) return;

  const container = document.createElement("div");
  container.id = "ch-grid-filter-container";
  container.className = "ch-grid-filter-container";

  const filterWrapper = document.createElement("div");
  filterWrapper.className = "p-column-filter p-column-filter-row";

  const group = document.createElement("div");
  group.className = "p-inputgroup";

  const addon = document.createElement("span");
  addon.className = "p-inputgroup-addon ch-filter-addon";
  addon.style.display = "flex";
  addon.style.alignItems = "center";
  const icon = document.createElement("i");
  icon.className = "pi pi-search";
  addon.appendChild(icon);

  const input = document.createElement("input");
  input.type = "text";
  input.id = "ch-grid-filter-reference";
  input.className = "p-inputtext p-component ch-filter-input";
  input.placeholder = "Cari Referensi...";
  input.style.width = "100%";

  group.appendChild(addon);
  group.appendChild(input);

  const fluidWrapper = document.createElement("div");
  fluidWrapper.className = "p-fluid";
  fluidWrapper.appendChild(group);
  filterWrapper.appendChild(fluidWrapper);
  container.appendChild(filterWrapper);

  // The portal's own filter for this column goes when ours goes in — so it is
  // kept, and the surface's removal hands the cell back what it held. A cell
  // left empty is a filter the user can no longer reach.
  gridFilterOriginalNodes = Array.from(refCell.children);

  while (refCell.firstChild) refCell.removeChild(refCell.firstChild);
  refCell.appendChild(container);
}

/**
 * Put the grid's Referensi filter in its column, and try once more if the
 * table was not rendered yet.
 */
function paintGridFilter(): void {
  if (!hasReferenceFilter()) return;
  injectGridFilters();

  if (document.getElementById("ch-grid-filter-reference")) {
    // It is there. A pending retry has nothing left to do.
    if (gridFilterRetryTimer !== null) {
      clearTimeout(gridFilterRetryTimer);
      gridFilterRetryTimer = null;
    }
    return;
  }

  if (gridFilterRetryTimer !== null) return;
  gridFilterRetryTimer = setTimeout(() => {
    gridFilterRetryTimer = null;
    injectGridFilters();
  }, GRID_FILTER_RETRY_DELAY_MS);
}

/**
 * Take the grid's Referensi filter out of its column, and give the portal its
 * own filter back.
 */
export function removeGridFilter(): void {
  if (gridFilterRetryTimer !== null) {
    clearTimeout(gridFilterRetryTimer);
    gridFilterRetryTimer = null;
  }

  const container = document.getElementById("ch-grid-filter-container");
  if (!container) {
    gridFilterOriginalNodes = null;
    return;
  }

  // The cell is handed back what it held — but only while it holds nothing but
  // our container. If the portal re-rendered the cell, the nodes we kept are
  // stale and the cell already has a fresh filter of its own.
  const cell = container.parentElement;
  if (cell && gridFilterOriginalNodes && cell.children.length === 1) {
    for (const node of gridFilterOriginalNodes) cell.appendChild(node);
  }

  container.remove();
  gridFilterOriginalNodes = null;
}

/** The grid's Referensi filter, as a page surface. */
export const gridFilterSurface: PageSurface = {
  name: "grid-filter",
  paint: paintGridFilter,
  remove: removeGridFilter,
  repaintedOnRender: true,
};

// ── Toolbar anchor ──────────────────────────────────────
// Both toolbar filters hang off ONE portal button, so the lookup is one
// helper instead of two copies that can drift apart. The old layout's button
// was the reset-filter button ("Setel Ulang Filter", `pi-filter-slash`) and
// the search box landed after it, the No. Faktur toggle after that. The
// redesign that landed on the e-invoice grids (December 2026) removed that
// button: filter management moved behind a "Filter" button at the right end
// of the action toolbar, carrying a badge with the number of active (default)
// filters — "Filter 3" — followed only by "Atur Kolom". With no reset button
// left to find, both attempts returned "not ready" forever and the two
// controls simply never appeared. The ladder below keeps every old answer
// first (a page still on the old layout is unchanged) and then falls to the
// buttons the new toolbar actually has, in the order they stand there.

/** A button's visible label, whitespace-collapsed: "Filter 3" for the badge button. */
function buttonLabel(button: HTMLButtonElement): string {
  return (button.textContent ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * The redesigned toolbar's Filter button. The label is matched WHOLE —
 * "filter" plus the optional badge count ("Filter", "Filter3") — not by a
 * substring hint, so a button that merely mentions filtering does not qualify;
 * the accessible name counts too, for an icon-only rendering. Cindieh's own
 * buttons never qualify: the No. Faktur toggle carries a `pi-filter` icon of
 * its own and must not become the anchor the search box then hangs off.
 */
function isPortalFilterButton(button: HTMLButtonElement): boolean {
  if (button.id.startsWith("ch-")) return false;
  if (/^filter\s*\d*$/.test(buttonLabel(button))) return true;
  const name = button.getAttribute("aria-label") || button.title || button.getAttribute("ptooltip") || "";
  return name.trim().toLowerCase() === "filter";
}

/** The "Atur Kolom" button: the last button of the new toolbar row, and the anchor of last resort. */
function isAturKolomButton(button: HTMLButtonElement): boolean {
  if (button.id.startsWith("ch-")) return false;
  if (buttonLabel(button).includes("atur kolom")) return true;
  return (button.getAttribute("aria-label") ?? "").trim().toLowerCase() === "atur kolom";
}

/**
 * The one portal button both toolbar filters sit beside. Old layout first —
 * the reset-filter button by tooltip, by icon, by its `ct-ovw` class — then
 * the redesigned toolbar's Filter button (preferring a visible one, since a
 * hidden filter popup later in the document can carry the same label), then
 * Atur Kolom, which stands in that same row whatever the Filter button is
 * renamed to next.
 */
function findToolbarFilterAnchor(): HTMLButtonElement | null {
  const buttons = Array.from(document.querySelectorAll("button"));
  const resetButton =
    buttons.find((b) => b.getAttribute("ptooltip") === "Setel Ulang Filter") ||
    buttons.find((b) => b.querySelector(".pi-filter-slash")) ||
    buttons.find(
      (b) =>
        (b.className.includes("ct-ovw-btn-mini-cancel") || b.className.includes("ct-ovw-btn-mini")) &&
        (b.querySelector(".pi-filter-slash") || b.querySelector(".pi-refresh")),
    );
  if (resetButton) return resetButton;

  const filterButtons = buttons.filter(isPortalFilterButton);
  const visibleFilter = filterButtons.find((b) => b.offsetParent !== null);
  if (visibleFilter) return visibleFilter;
  if (filterButtons[0]) return filterButtons[0];

  return buttons.find(isAturKolomButton) ?? null;
}

// ── FILTER BAWAAN bar ──────────────────────────────────
// The redesigned e-invoice grids show a "FILTER BAWAAN" row under the action
// toolbar: a label and default-filter chips on the left, and a long stretch
// of empty space on the right (below the Filter / Atur Kolom buttons). That
// empty stretch is where the toolbar filters belong — not squeezed between
// the portal's own buttons. The row is found by its label text and climbed
// by ONE-LINE GEOMETRY: the toolbar row holds the left icon buttons before
// the label, then a content-wide wrapper around the label and chips, so
// stopping at the first wrapper leaves the controls beside the chips rather
// than at the right edge. Whatever ancestor still measures as a single line
// with the label is part of the row; the card above it (title + toolbar) is
// several lines tall and stops the climb.

/** Elements a "FILTER BAWAAN" label can sit on. */
const FILTER_BAR_LABEL_ELEMENTS = "span, div, p, label";

/** The bar row cannot be taller than this fraction of the label's own line, or this floor. */
const FILTER_BAR_ROW_HEIGHT_FACTOR = 4;
const FILTER_BAR_ROW_MIN_HEIGHT_PX = 64;

/**
 * Whether `parent` is still the one-line toolbar row around `labelRect` (the
 * label itself, its chips wrapper, the full action row) rather than a card or
 * page section holding more rows. Without layout geometry (hidden copy or a
 * bare test stub) the label text opening the ancestor's text is the fallback.
 */
function isFilterBarLine(parent: HTMLElement, labelRect: DOMRect): boolean {
  const parentRect = parent.getBoundingClientRect();
  if (labelRect.height <= 0 || parentRect.height <= 0) {
    return (parent.textContent ?? "").trim().toLowerCase().startsWith("filter bawaan");
  }
  const maxHeight = Math.max(
    labelRect.height * FILTER_BAR_ROW_HEIGHT_FACTOR,
    FILTER_BAR_ROW_MIN_HEIGHT_PX,
  );
  const slack = Math.max(labelRect.height * 2, 24);
  return (
    parentRect.height <= maxHeight &&
    parentRect.top >= labelRect.top - slack &&
    parentRect.bottom <= labelRect.bottom + slack
  );
}

/**
 * The `FILTER BAWAAN` bar row, or null on a page without one. A visible row
 * wins over hidden copies the SPA may have left behind; within the bar, the
 * LAST matching element in document order is the label itself (an ancestor's
 * aggregated text starts the same way).
 */
function findDefaultFilterBar(): HTMLElement | null {
  const candidates = Array.from(document.querySelectorAll(FILTER_BAR_LABEL_ELEMENTS)).filter(
    (el) => ((el as HTMLElement).textContent ?? "").trim().toLowerCase().startsWith("filter bawaan"),
  ) as HTMLElement[];
  if (candidates.length === 0) return null;

  const visible = candidates.filter((el) => el.offsetParent !== null);
  const pool = visible.length > 0 ? visible : candidates;

  let row = pool[pool.length - 1];
  const labelRect = row.getBoundingClientRect();
  while (
    row.parentElement &&
    row.parentElement !== document.body &&
    row.parentElement !== document.documentElement
  ) {
    const parent = row.parentElement;
    if (!isFilterBarLine(parent, labelRect)) break;
    row = parent;
  }
  return row;
}

/**
 * One round of the toolbar search box: its guards, its anchor lookup, its
 * paint. The answer it gives is the readiness question the loop owns — `false`
 * means the portal has not rendered the anchor yet.
 */
function attemptToolbarFilter(): boolean {
  if (!hasReferenceFilter()) return true;
  if (document.getElementById("ch-toolbar-filter-reference")) return true;

  // The FILTER BAWAAN bar is the first choice (its empty right stretch);
  // only a page without one falls back to the portal button anchor.
  const bar = findDefaultFilterBar();
  const anchor = bar ? null : findToolbarFilterAnchor();
  if (!bar && !anchor) return false;

  const container = document.createElement("div");
  container.id = "ch-toolbar-filter-container";
  Object.assign(container.style, {
    display: "inline-block",
    marginLeft: bar ? "auto" : "0.5rem",
    verticalAlign: "middle",
  });
  // `margin-left: auto` pushes a flex item right; `float` does the same in a
  // plain block row (and is ignored on a flex/grid item), so the box lands in
  // the bar's empty right stretch either way.
  if (bar) container.style.float = "right";

  const group = document.createElement("div");
  group.className = "p-inputgroup";

  const addon = document.createElement("span");
  addon.className = "p-inputgroup-addon ch-filter-addon";
  addon.style.display = "flex";
  addon.style.alignItems = "center";
  const icon = document.createElement("i");
  icon.className = "pi pi-search";
  addon.appendChild(icon);

  const input = document.createElement("input");
  input.type = "text";
  input.id = "ch-toolbar-filter-reference";
  input.className = "p-inputtext p-component ch-filter-input";
  input.placeholder = "Cari Referensi...";
  input.style.width = TOOLBAR_FILTER_WIDTH;

  group.appendChild(addon);
  group.appendChild(input);
  container.appendChild(group);

  if (bar) {
    // `margin-left: auto` pushes the box to the bar's empty right edge.
    bar.appendChild(container);
  } else {
    anchor!.insertAdjacentElement("afterend", container);
  }
  return true;
}

/** Inject filter input into the toolbar. */
export const injectToolbarFilter = createInjectionLoop(attemptToolbarFilter);

/**
 * Take the toolbar's Referensi box off the page.
 *
 * The CONTAINER goes with the input: removing only the input left the
 * container behind, which is how the teardown used to leak one — and how the
 * next injection then put a second container next to the first.
 */
export function removeToolbarFilter(): void {
  document.getElementById("ch-toolbar-filter-container")?.remove();
}

/** The toolbar's Referensi box, as a page surface. */
export const toolbarFilterSurface: PageSurface = {
  name: "toolbar-filter",
  paint: injectToolbarFilter,
  remove: removeToolbarFilter,
  repaintedOnRender: true,
};

// ── Multi-Invoice Filter State ────────────────────────

let multiInvoiceTextarea: HTMLTextAreaElement | null = null;
let multiInvoicePanel: HTMLElement | null = null;
let multiInvoiceToggle: HTMLButtonElement | null = null;

// Track window/document listeners so cleanup can unregister them — otherwise
// repeated injection (SPA re-renders) would stack duplicate handlers.
let onMultiInvoiceDocClick: ((e: MouseEvent) => void) | null = null;
let onMultiInvoiceWinScroll: (() => void) | null = null;
let onMultiInvoiceWinResize: (() => void) | null = null;

/** Split a multi-invoice textarea value into trimmed, non-empty numbers. */
export function splitInvoiceNumbers(raw: string): string[] {
  return raw
    .split(/[\n;,]+|\s{2,}/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Parse the raw textarea value into invoice numbers (pure; no DOM).
 * Trims the whole input first and returns [] when nothing usable remains.
 */
export function parseMultiInvoiceText(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return splitInvoiceNumbers(trimmed);
}

/** Get parsed invoice numbers from the multi-invoice filter */
export function getMultiInvoiceNumbers(): string[] {
  if (!multiInvoiceTextarea) return [];
  return parseMultiInvoiceText(multiInvoiceTextarea.value);
}

/**
 * Remove the multi-invoice filter toggle and panel from the DOM, unregister
 * its window/document listeners, and reset module state. Used when leaving an
 * efaktur page so stale invoice numbers cannot leak into exports on other
 * pages (e.g. withholding slips), and before re-injecting after a re-render.
 */
export function removeMultiInvoiceFilter(): void {
  if (onMultiInvoiceDocClick) {
    document.removeEventListener("click", onMultiInvoiceDocClick);
    onMultiInvoiceDocClick = null;
  }
  if (onMultiInvoiceWinScroll) {
    window.removeEventListener("scroll", onMultiInvoiceWinScroll);
    onMultiInvoiceWinScroll = null;
  }
  if (onMultiInvoiceWinResize) {
    window.removeEventListener("resize", onMultiInvoiceWinResize);
    onMultiInvoiceWinResize = null;
  }
  multiInvoiceToggle?.remove();
  multiInvoicePanel?.remove();
  multiInvoiceToggle = null;
  multiInvoicePanel = null;
  multiInvoiceTextarea = null;
}

/**
 * One round of the No. Faktur toggle: its page guard, its stale-half teardown,
 * its anchor lookup, its build. `false` means the portal has not rendered the
 * anchor yet.
 */
function attemptMultiInvoiceFilter(): boolean {
  // The No. Faktur filter belongs to efaktur pages only (PPN Keluaran,
  // PPN Masukan, Retur). On any other supported page — e.g. withholding
  // slips — tear down any leftover UI/state from a previous efaktur visit.
  if (!isEfakturPage()) {
    removeMultiInvoiceFilter();
    return true;
  }

  // The panel lives in <body> and survives Angular re-renders, while the
  // toggle sits inside the rendered page content. If either half is missing
  // (SPA navigation between efaktur pages, or a grid re-render), tear the
  // stale half down so both get re-injected together below.
  const hasToggle = !!document.getElementById("ch-multi-invoice-toggle");
  const hasPanel = !!document.getElementById("ch-multi-invoice-filter");
  if (!hasToggle || !hasPanel) {
    removeMultiInvoiceFilter();
  }
  if (hasToggle && hasPanel) return true;

  // Where the toggle lands: after the toolbar Referensi box when that box is
  // already on the page (it carries the push-right margin for the pair), else
  // in the FILTER BAWAAN bar's empty right stretch (the toggle itself then
  // takes the auto margin), else after the portal toolbar button.
  const toolbarFilterContainer = document.getElementById("ch-toolbar-filter-container");
  const bar = toolbarFilterContainer ? null : findDefaultFilterBar();
  const anchor = toolbarFilterContainer ?? bar ?? findToolbarFilterAnchor();

  if (!anchor) return false;

  const toggleBtn = document.createElement("button");
  toggleBtn.id = "ch-multi-invoice-toggle";
  toggleBtn.type = "button";
  toggleBtn.className = "ch-multi-invoice-toggle";
  toggleBtn.title = "Filter berdasarkan No. Faktur (multi)";
  toggleBtn.style.marginLeft = bar ? "auto" : "8px";
  if (bar) toggleBtn.style.float = "right";
  multiInvoiceToggle = toggleBtn;
  const toggleIcon = document.createElement("i");
  toggleIcon.className = "pi pi-filter";
  toggleIcon.setAttribute("aria-hidden", "true");
  toggleIcon.style.marginRight = "4px";
  toggleBtn.appendChild(toggleIcon);
  toggleBtn.appendChild(document.createTextNode("No. Faktur"));

  multiInvoicePanel = document.createElement("div");
  multiInvoicePanel.id = "ch-multi-invoice-filter";
  multiInvoicePanel.className = "ch-multi-invoice-panel";

  const label = document.createElement("label");
  label.htmlFor = "ch-multi-invoice-textarea";
  label.textContent = "No. Faktur (satu per baris / koma / titik koma):";

  multiInvoiceTextarea = document.createElement("textarea");
  multiInvoiceTextarea.id = "ch-multi-invoice-textarea";
  multiInvoiceTextarea.className = "ch-multi-invoice-textarea";
  multiInvoiceTextarea.rows = 5;
  multiInvoiceTextarea.placeholder = "04012600023333322\n04012600023333323\n...";

  const countHint = document.createElement("div");
  countHint.id = "ch-multi-invoice-count";
  countHint.className = "ch-multi-invoice-count";

  multiInvoiceTextarea.addEventListener("input", () => {
    const nums = getMultiInvoiceNumbers();
    countHint.textContent = nums.length > 0 ? `${nums.length} nomor faktur terdeteksi` : "";
  });

  multiInvoicePanel.appendChild(label);
  multiInvoicePanel.appendChild(multiInvoiceTextarea);
  multiInvoicePanel.appendChild(countHint);

  toggleBtn.addEventListener("click", (e: MouseEvent) => {
    e.stopPropagation();
    if (!multiInvoicePanel) return;
    // The panel's stylesheet hides it by default (display: none). Only inline
    // `display: block` counts as open, so the first click always shows it.
    const isVisible = multiInvoicePanel.style.display === "block";
    if (isVisible) {
      multiInvoicePanel.style.display = "none";
    } else {
      // Position the panel below the toggle button with absolute page
      // coordinates (the stylesheet uses position: absolute) so we never need
      // to mutate the parent element's CSS position.
      const rect = toggleBtn.getBoundingClientRect();
      multiInvoicePanel.style.top = `${rect.bottom + window.scrollY + 4}px`;
      multiInvoicePanel.style.left = `${rect.left + window.scrollX}px`;
      multiInvoicePanel.style.display = "block";
    }
  });

  const handleDocClick = (e: MouseEvent): void => {
    if (!multiInvoicePanel || !multiInvoiceToggle) return;
    const target = e.target as HTMLElement;
    if (
      multiInvoicePanel.style.display !== "none" &&
      !multiInvoicePanel.contains(target) &&
      !multiInvoiceToggle.contains(target)
    ) {
      multiInvoicePanel.style.display = "none";
    }
  };

  // Reposition on scroll/resize so panel tracks the button. "Open" is inline
  // `display: block` and nothing else — the panel starts hidden in the
  // stylesheet, so a closed one reads `""` and must be left alone (only the
  // toggle-click handler below sets the inline styles that mean open).
  const handleWinScroll = (): void => {
    if (!multiInvoicePanel || !multiInvoiceToggle || multiInvoicePanel.style.display !== "block") return;
    const rect = multiInvoiceToggle.getBoundingClientRect();
    multiInvoicePanel.style.top = `${rect.bottom + window.scrollY + 4}px`;
    multiInvoicePanel.style.left = `${rect.left + window.scrollX}px`;
  };

  const handleWinResize = (): void => {
    if (!multiInvoicePanel || !multiInvoiceToggle || multiInvoicePanel.style.display !== "block") return;
    const rect = multiInvoiceToggle.getBoundingClientRect();
    multiInvoicePanel.style.top = `${rect.bottom + window.scrollY + 4}px`;
    multiInvoicePanel.style.left = `${rect.left + window.scrollX}px`;
  };

  onMultiInvoiceDocClick = handleDocClick;
  onMultiInvoiceWinScroll = handleWinScroll;
  onMultiInvoiceWinResize = handleWinResize;
  document.addEventListener("click", handleDocClick);
  window.addEventListener("scroll", handleWinScroll, { passive: true });
  window.addEventListener("resize", handleWinResize, { passive: true });

  if (anchor === bar) {
    // Alone in the FILTER BAWAAN bar (the Retur grids): appended at the end,
    // where its auto margin carries it to the right edge.
    anchor.appendChild(toggleBtn);
  } else {
    const parent = anchor.parentElement;
    if (!parent) return true;

    // Insert the toggle button next to the anchor
    parent.insertBefore(toggleBtn, anchor.nextSibling);
  }

  // Append the panel directly to body — no position mutation on Coretax elements
  document.body.appendChild(multiInvoicePanel);
  return true;
}

/** Inject the No. Faktur (multi-invoice) toggle, retrying until the portal renders its anchor. */
export const injectMultiInvoiceFilter = createInjectionLoop(attemptMultiInvoiceFilter);

/** The No. Faktur filter, as a page surface. */
export const multiInvoiceSurface: PageSurface = {
  name: "multi-invoice",
  paint: injectMultiInvoiceFilter,
  remove: removeMultiInvoiceFilter,
  repaintedOnRender: true,
};
