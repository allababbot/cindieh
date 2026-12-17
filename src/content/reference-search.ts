// ============================================================
// REFERENCE-SEARCH.TS — searching rows by their Referensi
// ============================================================
// Measured on the live portal (10 Dec 2026, tools/README.md, phases 1+2):
// the server no longer honours ANY prefix MatchMode on `Reference` —
// `startsWith`/`startswith`/`StartsWith` (with and without the entry
// flags), `like`, `contains`, wildcard values, and list-shaped values
// all answer 0 rows for a prefix such as `B4-001`, while `equals` with
// the FULL reference (`B4-0015/12/26`) still answers 1 row. The prefix
// vocabulary ADR-0011/0012 sent is gone from the server (ADR-0046).
//
// So a search is two steps, both bounded (RATE_LIMITING.md):
//   1. one `equals` probe — a full typed reference is answered by the
//      server exactly as before, in one request;
//   2. on a miss, the rows of the scope the grid is already showing are
//      fetched page by page (the paginated loop, paced as every other
//      fetch) and the prefix is matched here, on the client.
//
// This module is the pure half of that: the value normalisation, the
// row predicate, the scope signature that tells "the grid still shows
// what we scanned", and the page a rewritten grid response is built
// from. No DOM, no window, no browser API — the MAIN world owns the
// requests and the response rewriting, the isolated world owns the
// panel wording; both read the constants and predicates from here.

import {
  EXTENSION_FILTER_FIELDS,
  TOTAL_COUNT_FIELDS,
  filterName,
  filterRawValue,
  filtersOf,
  type GridBody,
  type GridFilter,
} from "./grid-request";

export const REFERENCE_FIELD = "Reference";

/**
 * The one server mode that still works on this field: an exact match.
 * Sent for the probe (and kept as the displayed filter when it hits),
 * never as a prefix match — the server treats every other spelling
 * the extension tried as a value nothing equals (phase 1+2 above).
 */
export const REFERENCE_EXACT_MATCH_MODE = "equals";

/**
 * How many scope rows one client-side prefix scan may pull before it
 * stops and reports a truncated result. At the e-Faktur page size
 * (500) that is 40 sequential requests — the same order of work as
 * exporting the masa being searched, and the bound that keeps a
 * year-wide grid (ADR-0044) from turning one search box into an
 * unbounded crawl. The stop check rides between pages, so the page
 * that crosses the bound is still pulled: the scan can land up to one
 * page past it (20,500 rows / 41 requests worst case). The panel
 * reports the scanned count it actually reached and says the result
 * may be incomplete.
 */
export const REFERENCE_SEARCH_MAX_SCANNED_ROWS = 20_000;

/**
 * How long (ms) the MAIN world keeps the rows of the last scanned scope
 * so a repeated or refined search in the SAME scope does not rescan it.
 * A short window on purpose: Coretax data changes server-side and the
 * page world cannot observe every change, so freshness is bounded by
 * this TTL (plus invalidation on scope/filter/Run/reset changes). The
 * exact probe still runs on every search — only the client scan is
 * cached.
 */
export const REFERENCE_SEARCH_SCAN_CACHE_TTL_MS = 60_000;

// The extension's own filter fields (`EXTENSION_FILTER_FIELDS`) and the
// payload total spellings (`TOTAL_COUNT_FIELDS`) are read from
// grid-request.ts — the one list both injection/signature and
// parser/rewrite share, so neither pair can drift apart.

/** Normalise a typed reference the way every search sends it: trimmed, uppercased (the server's Reference filter is case-sensitive). */
export function normalizeReferenceSearchValue(value: unknown): string {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

/** A row's Referensi as the search compares it: trimmed and uppercased, "" when the row carries none. */
export function referenceOfRow(row: Record<string, unknown>): string {
  const value = row[REFERENCE_FIELD];
  return value === undefined || value === null ? "" : String(value).trim().toUpperCase();
}

/** Does this row belong to a search for `prefix`? Rows without a Referensi never match. */
export function rowMatchesReferencePrefix(row: Record<string, unknown>, prefix: string): boolean {
  const wanted = normalizeReferenceSearchValue(prefix);
  if (!wanted) return false;
  const reference = referenceOfRow(row);
  return reference !== "" && reference.startsWith(wanted);
}

/** The rows of a fetched scope whose Referensi starts with `prefix`, in fetch order. */
export function filterRowsByReferencePrefix(
  rows: readonly Record<string, unknown>[],
  prefix: string,
): Record<string, unknown>[] {
  return rows.filter((row) => rowMatchesReferencePrefix(row, prefix));
}

// ── The scope signature ────────────────────────────────────────────────────

/**
 * One filter entry reduced to the facts a scope is made of. Two bodies
 * that differ only in how an entry is spelled (`PropertyName` vs
 * `propertyName`) describe the same scope, so the signature is built
 * from the tolerant reader's answer, never from the raw JSON.
 */
function normalizedFilterOf(filter: GridFilter): Record<string, unknown> {
  return {
    name: filterName(filter),
    value: filterRawValue(filter) ?? null,
    matchMode: filter.MatchMode ?? null,
    caseSensitive: filter.CaseSensitive ?? null,
    asString: filter.AsString ?? null,
    logicalOperator: filter.LogicalOperator ?? null,
  };
}

/**
 * What a grid request is scoped BY, as one comparable string: its
 * filters (minus the extension's own, which the scan strips anyway)
 * and every other body property, with pagination (`First`/`Rows`)
 * and sorting (`SortField`/`SortOrder`) left out — those two are how
 * the portal pages and orders the SAME scope, so a later page or a
 * re-sort still matches the cache the scan built.
 *
 * Two bodies on the same scope — the template the scan fetched with
 * and the portal's next own request — produce the same signature;
 * a body whose masa/year/status filters moved does not, and the
 * rewritten response is then not served (the grid shows its own
 * unfiltered rows instead of matches from another scope).
 */
export function referenceSearchScopeOf(body: GridBody | null): string {
  if (!body) return "";
  const filters = filtersOf(body)
    .filter((filter) => !EXTENSION_FILTER_FIELDS.includes(filterName(filter) as (typeof EXTENSION_FILTER_FIELDS)[number]))
    .map(normalizedFilterOf);
  const ignored = new Set(["Filters", "filters", "First", "Rows", "SortField", "SortOrder"]);
  const extraEntries = Object.keys(body)
    .filter((key) => !ignored.has(key))
    .sort()
    .map((key) => [key, body[key]]);
  return JSON.stringify({ filters, extraEntries });
}

// ── Serving a page of the matches ──────────────────────────────────────────

/** The pagination/sort facts one portal grid request carries. */
export interface GridPageRequest {
  /** `First`: the 0-based offset the portal asked for. */
  first: number;
  /** `Rows`: the page size the portal asked for. */
  rows: number;
  /** `SortField`, when the request carries one. */
  sortField?: string;
  /** `SortOrder` as sent (1/-1 or "asc"/"desc" spellings both occur). */
  sortOrder?: unknown;
}

/** Read the pagination/sort facts out of a parsed grid body. */
export function gridPageRequestOf(body: GridBody | null): GridPageRequest {
  const first = typeof body?.First === "number" && Number.isFinite(body.First) ? body.First : 0;
  const rows = typeof body?.Rows === "number" && Number.isFinite(body.Rows) && body.Rows > 0 ? body.Rows : 10;
  const sortField =
    typeof body?.SortField === "string" && body.SortField !== "" ? body.SortField : undefined;
  return { first, rows, sortField, sortOrder: body?.SortOrder };
}

/** Compare two cell values the way a grid sorts them: numbers numerically, everything else as text. */
function compareCellValues(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const left = a === undefined || a === null ? "" : String(a);
  const right = b === undefined || b === null ? "" : String(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The matches in the order one portal request asked for. A request
 * with no sort field keeps fetch order; a missing/empty sort value
 * sorts last in either direction (a grid row without the sorted
 * column must not jump to the top when the user reverses the sort).
 */
export function sortRowsForGrid(
  rows: readonly Record<string, unknown>[],
  page: GridPageRequest,
): Record<string, unknown>[] {
  if (!page.sortField) return [...rows];
  const field = page.sortField;
  const descending =
    page.sortOrder === -1 ||
    page.sortOrder === "-1" ||
    (typeof page.sortOrder === "string" && page.sortOrder.toLowerCase() === "desc");
  const direction = descending ? -1 : 1;
  return [...rows].sort((a, b) => {
    const aValue = a[field];
    const bValue = b[field];
    const aEmpty = aValue === undefined || aValue === null || aValue === "";
    const bEmpty = bValue === undefined || bValue === null || bValue === "";
    if (aEmpty && bEmpty) return 0;
    if (aEmpty) return 1;
    if (bEmpty) return -1;
    return compareCellValues(aValue, bValue) * direction;
  });
}

/** One page of the matches, in the order and size one portal request asked for. */
export function pageOfMatches(
  matches: readonly Record<string, unknown>[],
  page: GridPageRequest,
): Record<string, unknown>[] {
  const ordered = sortRowsForGrid(matches, page);
  return ordered.slice(page.first, page.first + page.rows);
}

/**
 * The response object a rewritten grid answer carries: the original
 * payload with `Data` replaced by one page of the matches and every
 * total it carried set to the match count, so the portal's paginator
 * pages the matches instead of the scope (`TotalRecords` is always
 * set, even when the original carried no total). Null when the
 * response is not a rows payload — a body the portal must read untouched.
 */
export function filterGridPayloadObject(
  response: unknown,
  matches: readonly Record<string, unknown>[],
  page: GridPageRequest,
): Record<string, unknown> | null {
  if (!response || typeof response !== "object") return null;
  const payload = (response as { Payload?: unknown }).Payload;
  if (!payload || typeof payload !== "object" || !Array.isArray((payload as { Data?: unknown }).Data)) {
    return null;
  }
  const nextPayload: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  for (const field of TOTAL_COUNT_FIELDS) {
    if (field in nextPayload) nextPayload[field] = matches.length;
  }
  nextPayload.TotalRecords = matches.length;
  nextPayload.Data = pageOfMatches(matches, page);
  return { ...(response as Record<string, unknown>), Payload: nextPayload };
}
