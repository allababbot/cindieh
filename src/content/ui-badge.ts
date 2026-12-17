// ============================================================
// UI-BADGE.TS — Floating info bar, badge, and panel state
// ============================================================
// Manages the bottom-right floating badge/info panel that
// displays scrape progress, stats, and completion status.
// ============================================================

import { isSupportedExportPage, isWithholdingPage } from "./page-context";
import { setToolbarRunning } from "./ui";
import { debugLog } from "./debug";
import { failedItemsDetail } from "./scrape-result";
import type { PageSurface } from "./page-surfaces";

// ── Floating Info State ──────────────────────────────

let badgeEl: HTMLDivElement | null = null;
let statsEl: HTMLDivElement | null = null;
let isPanelRunning = false;

export function getIdlePanelStatus(): string {
  return "Siap. Mulai ekspor dari toolbar.";
}

export function getToggledPanelVisibility(isCurrentlyVisible: boolean): boolean {
  return !isCurrentlyVisible;
}

interface FloatingElements {
  statusText: HTMLDivElement;
  statTotal: HTMLSpanElement;
  statPages: HTMLSpanElement;
  statTime: HTMLSpanElement;
  progressBar: HTMLDivElement;
  /** The per-file failure list; hidden whenever the current run named none. */
  failureList: HTMLDivElement;
}

let els: FloatingElements | null = null;

/** Inject the Floating Info Bar (bottom-right) */
export function injectBadge() {
  // Remove any old versions to avoid duplicates
  const oldContainer = document.getElementById("ch-floating-info-container");
  const oldBadge = document.getElementById("ch-badge");
  if (oldContainer) oldContainer.remove();
  else if (oldBadge) oldBadge.remove();

  debugLog("Cindieh: Injecting floating info bar...");
  const container = document.createElement("div");
  container.id = "ch-floating-info-container";
  container.className = "ch-floating-info";

  // Create stats element
  statsEl = document.createElement("div");
  statsEl.id = "ch-floating-stats";
  statsEl.className = "ch-floating-stats";

  const createStatItem = (label: string, id: string) => {
    const item = document.createElement("div");
    item.className = "ch-f-stat-item";
    const lbl = document.createElement("span");
    lbl.className = "ch-f-label";
    lbl.textContent = label;
    const val = document.createElement("span");
    val.className = "ch-f-value";
    val.id = id;
    val.textContent = "0";
    item.appendChild(lbl);
    item.appendChild(val);
    return { item, val };
  };

  const totalStat = createStatItem("Data", "ch-f-total");
  const pagesStat = createStatItem("Hal", "ch-f-pages");
  const timeStat = createStatItem("Waktu", "ch-f-time");

  const statusText = document.createElement("div");
  statusText.id = "ch-f-status";
  statusText.className = "ch-f-status";
  statusText.textContent = "Siap...";

  const progressContainer = document.createElement("div");
  progressContainer.className = "ch-f-progress-container";
  const progressBar = document.createElement("div");
  progressBar.id = "ch-f-progress-bar";
  progressBar.className = "ch-f-progress-bar";
  progressContainer.appendChild(progressBar);

  // Names of the individual files a bulk download could not fetch. Kept out of
  // the one-line status so the panel stays readable when everything succeeds,
  // and out of the completion line because it is capped there.
  const failureList = document.createElement("div");
  failureList.id = "ch-f-failures";
  failureList.className = "ch-f-failures ch-hidden";

  statsEl.appendChild(totalStat.item);
  statsEl.appendChild(pagesStat.item);
  statsEl.appendChild(timeStat.item);
  statsEl.appendChild(statusText);
  statsEl.appendChild(failureList);
  statsEl.appendChild(progressContainer);

  // Create badge element
  badgeEl = document.createElement("div");
  badgeEl.id = "ch-badge";
  badgeEl.className = "ch-badge";
  badgeEl.textContent = "Cindieh";

  // Wire badge click to toggle the panel.
  badgeEl.addEventListener("click", () => {
    if (!statsEl) return;
    const isOpen = container.classList.contains("ch-panel-open");
    const shouldShow = getToggledPanelVisibility(isOpen);
    if (shouldShow && !isPanelRunning) {
      setIdlePanelContent();
    }
    container.classList.toggle("ch-panel-open", shouldShow);
  });

  // Wrap stats in animation wrapper
  const statsWrap = document.createElement("div");
  statsWrap.className = "ch-floating-stats-wrap";
  statsWrap.appendChild(statsEl);

  container.appendChild(statsWrap);
  container.appendChild(badgeEl);
  document.body.appendChild(container);

  els = {
    statusText,
    statTotal: totalStat.val,
    statPages: pagesStat.val,
    statTime: timeStat.val,
    progressBar,
    failureList,
  };
}

/**
 * Show or clear the per-file failure list. Every panel transition routes through
 * here so a stale list from a previous run can never sit under a fresh
 * completion — the common case is a successful retry after a partial one.
 */
function setFailureList(items: readonly string[] | undefined): void {
  if (!els) return;
  const detail = failedItemsDetail(items);
  els.failureList.textContent = detail;
  els.failureList.classList.toggle("ch-hidden", detail === "");
}

function setIdlePanelContent(): void {
  if (!els) return;
  els.statTotal.textContent = "0";
  els.statPages.textContent = "0";
  els.statTime.textContent = "-";
  els.statusText.textContent = getIdlePanelStatus();
  els.progressBar.style.width = "0%";
  setFailureList(undefined);
}

/**
 * Show the floating stats panel by adding ch-panel-open to its container.
 * Called at the start of every operation to auto-show the panel.
 */
export function showPanel(): void {
  statsEl?.closest("#ch-floating-info-container")?.classList.add("ch-panel-open");
}

// ── Public API: Update Floating Info Bar ───────────────

export function updatePanelProgress(total: number, page: number, elapsed: string, status: string): void {
  if (!els || !statsEl) return;
  isPanelRunning = true;
  statsEl.closest("#ch-floating-info-container")?.classList.add("ch-panel-open");
  setFailureList(undefined);
  els.statTotal.textContent = total.toLocaleString("id-ID");
  els.statPages.textContent = String(page);
  els.statTime.textContent = elapsed;
  els.statusText.textContent = status;

  // The toolbar buttons' running state is the toolbar module's own
  // painting (ui.ts setToolbarRunning): this panel reports progress and
  // does not pick a button per grid kind.
  setToolbarRunning(true);

  els.progressBar.style.width = `${Math.min(95, page * 10 || 5)}%`;
}

/**
 * Write a one-line status into the open panel without touching progress
 * numbers or the buttons' running state.
 *
 * Used by waits and notices that are not scrapes — a reference search that
 * finds nothing, for one — so the panel can speak without claiming a scrape is
 * running (which would flip the export buttons into their stop state).
 */
export function updatePanelStatus(message: string): void {
  if (!els || !statsEl) return;
  statsEl.closest("#ch-floating-info-container")?.classList.add("ch-panel-open");
  els.statusText.textContent = message;
}

export function updatePanelComplete(
  total: number,
  pages: number,
  elapsed: string,
  failureCount?: number,
  kind?: "scrape" | "pdf",
  failedItems?: readonly string[],
): void {
  if (!els || !statsEl) return;
  isPanelRunning = false;
  statsEl.closest("#ch-floating-info-container")?.classList.add("ch-panel-open");
  els.statTotal.textContent = total.toLocaleString("id-ID");
  els.statPages.textContent = String(pages);
  els.statTime.textContent = elapsed;
  setFailureList(failedItems);

  if (failureCount && failureCount > 0) {
    const succeeded = total - failureCount;
    els.statusText.textContent = `${succeeded}/${total} berhasil, ${failureCount} gagal (PDF sudah tidak tersedia)`;
  } else if (isWithholdingPage() && kind !== "scrape") {
    // A withholding run is a PDF job unless the caller asked for data only — the
    // XLSX/CSV export path — which must not claim PDFs it never fetched.
    els.statusText.textContent = `${total} PDF Berhasil`;
  } else {
    els.statusText.textContent = `${total} Data Berhasil`;
  }

  setToolbarRunning(false);

  els.progressBar.style.width = "100%";
}

export function updatePanelError(message: string): void {
  if (!els || !statsEl) return;
  isPanelRunning = false;
  statsEl.closest("#ch-floating-info-container")?.classList.add("ch-panel-open");
  els.statusText.textContent = `${message}`;
  setFailureList(undefined);

  setToolbarRunning(false);
}

export function updatePanelIdle(): void {
  if (!els || !statsEl) return;
  isPanelRunning = false;
  setIdlePanelContent();
  statsEl.closest("#ch-floating-info-container")?.classList.remove("ch-panel-open");

  setToolbarRunning(false);
}

/**
 * The badge as a PAGE SURFACE: the floating bar that shows the run's
 * progress and the result.
 *
 * It lives in <body>, which Angular does not re-render, so the portal
 * cannot take it away — a re-render must not rebuild it either, because
 * a rebuild is what resets the panel's numbers. A PAGE change does reset
 * it, and that is the badge's own business: it is built for the page it
 * is on, and it lives on a page Cindieh serves.
 */
export const badgeSurface: PageSurface = {
  name: "badge",
  paint: () => {
    if (!isSupportedExportPage()) return;
    injectBadge();
  },
  remove: destroyBadge,
  repaintedOnRender: false,
};

/**
 * Clean up badge DOM elements and nullify refs.
 * Call this only when the extension is fully torn down.
 */
export function destroyBadge(): void {
  const container = document.getElementById("ch-floating-info-container");
  if (container) container.remove();
  els = null;
  badgeEl = null;
  // Also drop the stats reference: it points into the removed subtree, and
  // leaving it set contradicted "nullify refs" (the panel guards on `els`,
  // but showPanel() reads statsEl directly).
  statsEl = null;
}
