# A reference search probes exactly, then scans the shown scope on the client

Status: Accepted
Date: 2026-12-10
Supersedes: [ADR-0012](0012-reference-search-stops-on-empty-prefix.md) (the server prefix match it relied on no longer exists; its "stop honestly instead of widening" half survives as the zero-count result)

## Context

ADR-0011/0012 made the Reference filter send `startswith`: measured 0.09–0.30 s against `contains`' minutes. After the portal update measured in `tools/README.md` (phases 1 and 2, 10 Dec 2026) that vocabulary is gone from the server: `equals` with the **full** reference answers 1 row, while every prefix candidate answers 0 — `startsWith`/`startswith`/`StartsWith` with and without the entry flags, wildcard values (`%`, `*`) under `equals`, `like`, `contains`, and list-shaped values. A typed prefix therefore always reported "tidak ditemukan" even when the row plainly existed.

Phase 2 also settled where the ground truth could have come from: the portal has no Referensi column filter of its own — that absence is why Cindieh ships this search box at all — so there is no portal entry to copy. The remaining ways to keep a prefix search are a client-side scan, or degrading the feature to full codes only. The user chose the scan, with its request budget made explicit rather than absorbed silently (RATE_LIMITING.md).

## Decision

A search (`START_REFERENCE_SEARCH`, owned by `reference-search-run.ts` in the MAIN world) is two bounded steps:

1. **One `equals` probe** (Rows=10). A hit keeps the exact filter in place, so the portal's display request — and its pagination — ask the server for the same rows, exactly as before.
2. **On a miss, a client scan of the shown scope.** The template is the grid request the portal itself last sent (its masa/year/status filters unchanged, extension filters stripped by `injectFilters` as always); the rows are pulled with the paginated loop (`scrapePaginated`, step 500, the pacing preset's delay, the 3-error breaker), matched by `Reference` prefix here, and capped at `REFERENCE_SEARCH_MAX_SCANNED_ROWS` (20,000 rows ≈ 40 requests). Past the cap the scan stops and the result is reported truncated.

The matches are displayed by serving them into the portal's own display request: `scraper-xhr-patches.ts` arms a non-bulk grid request whose scope signature (`referenceSearchScopeOf`) still matches the scanned scope, and at `readyState` 4 — registered at `open()`, before the portal's reader, the same ordering the download sabotage relies on — rewrites `Payload.Data` to the requested page of matches and the totals to the match count. A scope mismatch (the masa filters moved) is not served: the grid shows its own rows. Sorting is applied to the matches at serve time (`sortRowsForGrid`).

Lifecycle, mirroring the run rules without becoming a Run: a new search supersedes the one in flight (token), clearing the box cancels and un-displays, `RESET_SCRAPER` cancels, and a Run starting cancels the scan and its served result. A search refused while a Run owns the page, or with no grid template, ends in one panel sentence (`REFERENCE_SEARCH_ERROR`) and no click.

## Consequences

- Prefix search works again on the updated portal, at a stated price: 1 probe request, and on a miss a sequential, paced scan of the displayed scope (bounded above), plus the portal's own display request. RATE_LIMITING.md's budget line changes from "1 request per search" to exactly that.
- A full typed reference keeps the old fast path (one request, server pagination) — the scan is paid only for prefixes, which is the common case for this box and the hand-back's full codes are not.
- The scan's scope is whatever the grid is filtered to. On a year-wide grid (ADR-0044) the cap is what keeps one search from crawling the year; the truncated panel line says to narrow by choosing a masa.
- An export started while a client result is displayed exports the scope, not only the matches (the served result is cancelled when the Run starts, and no server filter carries the prefix). The No. Faktur filter remains the targeted-export mechanism. A probe-hit (exact) result keeps the pre-existing behaviour: the exact filter is in the template, so that export is the exact rows.
- The display rewrite assumes the grid stays on XHR (as it is today; the sabotage ordering it relies on is the download path's). If the grid moved to `fetch`, matches would scan and report but the grid would show its unfiltered page — visible, not silent-corrupt, and the place to extend would be `scraper-fetch.ts`.
- `REFERENCE_FAST_MATCH_MODE`, the not-found latch, and `REFERENCE_SEARCH_NOT_FOUND` are deleted; the zero-count client ready is the miss report now, with the same "tidak ditemukan" sentence.
