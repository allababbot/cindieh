// Unit tests for the MAIN world's state holder (scraper-state.ts):
// the captured request and its subscribers, the extension filter
// state (snapshot isolation included), the Referensi exact filter's
// ownership, and the one clear.
import { describe, expect, it, vi } from "vitest";
import { createScraperState } from "../content/scraper-state";
import type { CapturedRequest } from "../content/scraper-types";

function capture(source: CapturedRequest["source"] = "OUTPUT_TAX"): CapturedRequest {
  return {
    url: "https://example.com/api/list",
    headers: {},
    body: null,
    rawBody: "{}",
    response: null,
    initialData: [],
    initialFirst: 0,
    source,
  };
}

describe("the held capture", () => {
  it("starts empty, stores, and invalidates", () => {
    const state = createScraperState();
    expect(state.captured()).toBeNull();
    expect(state.capturedAt()).toBe(0);

    const held = capture();
    state.storeCapture(held, 1234);
    expect(state.captured()).toBe(held);
    expect(state.capturedAt()).toBe(1234);

    state.invalidateCapture();
    expect(state.captured()).toBeNull();
    expect(state.capturedAt()).toBe(0);
  });

  it("wakes each subscriber exactly once, then drains them", () => {
    const state = createScraperState();
    const first = vi.fn();
    const second = vi.fn();
    state.subscribeCapture(first);
    const unsubscribe = state.subscribeCapture(second);
    unsubscribe();

    const held = capture();
    state.storeCapture(held, 1);
    state.publishCapture(held);
    expect(first).toHaveBeenCalledOnce();
    expect(first).toHaveBeenCalledWith(held);
    expect(second).not.toHaveBeenCalled();

    // One-shot: a second publish reaches nobody.
    state.publishCapture(held);
    expect(first).toHaveBeenCalledOnce();
  });

  it("storing alone does not wake waiters — publishing is the separate step", () => {
    const state = createScraperState();
    const waiter = vi.fn();
    state.subscribeCapture(waiter);
    state.storeCapture(capture(), 1);
    // The install wiring observes the capture between the two steps;
    // until it publishes, waiters still wait.
    expect(waiter).not.toHaveBeenCalled();
  });
});

describe("extension filter state", () => {
  it("sets, reads, replaces and removes entries", () => {
    const state = createScraperState();
    state.setFilter("Reference", { value: "EE-1", matchMode: "equals" });
    expect(state.filter("Reference")).toEqual({ value: "EE-1", matchMode: "equals" });

    state.setFilter("Reference", { value: "EE-2", matchMode: "contains" });
    expect(state.filter("Reference")).toEqual({ value: "EE-2", matchMode: "contains" });

    state.removeFilter("Reference");
    expect(state.filter("Reference")).toBeUndefined();
  });

  it("hands out snapshots, never the live record", () => {
    const state = createScraperState();
    state.setFilter("TaxInvoiceNumber", { value: ["001"], matchMode: "equals" });

    const snapshot = state.filterSnapshot();
    // Writing into the snapshot cannot reach the holder...
    snapshot.Reference = { value: "X", matchMode: "equals" };
    delete snapshot.TaxInvoiceNumber;
    expect(state.filter("TaxInvoiceNumber")).toEqual({ value: ["001"], matchMode: "equals" });
    expect(state.filter("Reference")).toBeUndefined();

    // ...and a later holder change does not appear in the old snapshot.
    state.setFilter("Reference", { value: "EE-1", matchMode: "equals" });
    expect(snapshot.Reference).toEqual({ value: "X", matchMode: "equals" });
    expect(state.filterSnapshot().Reference).toEqual({ value: "EE-1", matchMode: "equals" });
  });

  it("takes a filter aside and restores it only into an empty slot", () => {
    const state = createScraperState();
    state.setFilter("TaxInvoiceNumber", { value: ["001"], matchMode: "equals" });

    const held = state.takeFilter("TaxInvoiceNumber");
    expect(held).toEqual({ value: ["001"], matchMode: "equals" });
    expect(state.filter("TaxInvoiceNumber")).toBeUndefined();

    state.restoreFilterIfAbsent("TaxInvoiceNumber", held);
    expect(state.filter("TaxInvoiceNumber")).toEqual({ value: ["001"], matchMode: "equals" });

    // A filter set while held aside is newer: restore must not overwrite it.
    const heldAgain = state.takeFilter("TaxInvoiceNumber");
    state.setFilter("TaxInvoiceNumber", { value: ["002"], matchMode: "equals" });
    state.restoreFilterIfAbsent("TaxInvoiceNumber", heldAgain);
    expect(state.filter("TaxInvoiceNumber")).toEqual({ value: ["002"], matchMode: "equals" });

    // Restoring an absent held filter is a no-op.
    state.restoreFilterIfAbsent("Reference", undefined);
    expect(state.filter("Reference")).toBeUndefined();
  });
});

describe("the Referensi exact filter's ownership", () => {
  it("sets the filter under the search's token and clears only for that token at that value", () => {
    const state = createScraperState();
    state.setExactFilter("EE-0300", 7);
    expect(state.filter("Reference")).toEqual({ value: "EE-0300", matchMode: "equals" });

    // A different token cannot retreat from it.
    state.clearExactFilterIfCurrent("EE-0300", 8);
    expect(state.filter("Reference")).toBeDefined();

    // Nor can the owning token at a different value.
    state.clearExactFilterIfCurrent("EE-9999", 7);
    expect(state.filter("Reference")).toBeDefined();

    state.clearExactFilterIfCurrent("EE-0300", 7);
    expect(state.filter("Reference")).toBeUndefined();
  });

  it("clears outright with null, releasing ownership", () => {
    const state = createScraperState();
    state.setExactFilter("EE-0300", 7);
    state.setExactFilter(null, 9);
    expect(state.filter("Reference")).toBeUndefined();

    // Ownership was released by the clear: a stale token retreats nothing.
    state.setFilter("Reference", { value: "EE-0300", matchMode: "equals" });
    state.clearExactFilterIfCurrent("EE-0300", 7);
    expect(state.filter("Reference")).toBeDefined();
  });

  it("adoption releases ownership but keeps the filter a Run scraped with", () => {
    const state = createScraperState();
    state.setExactFilter("EE-0300", 7);
    state.adoptExactFilter();

    expect(state.filter("Reference")).toEqual({ value: "EE-0300", matchMode: "equals" });
    // The superseded probe's late retreat must not delete the Run's filter.
    state.clearExactFilterIfCurrent("EE-0300", 7);
    expect(state.filter("Reference")).toBeDefined();
  });

  it("a legacy release likewise keeps the value but drops the token's claim", () => {
    const state = createScraperState();
    state.setExactFilter("EE-0300", 7);
    state.releaseExactFilterOwnership();
    state.clearExactFilterIfCurrent("EE-0300", 7);
    expect(state.filter("Reference")).toBeDefined();
  });
});

describe("clear — the one reset operation", () => {
  it("empties the capture, its waiters, every filter and the ownership", () => {
    const state = createScraperState();
    const waiter = vi.fn();
    state.subscribeCapture(waiter);
    state.storeCapture(capture(), 99);
    state.setFilter("TaxInvoiceNumber", { value: ["001"], matchMode: "equals" });
    state.setExactFilter("EE-0300", 7);

    state.clear();

    expect(state.captured()).toBeNull();
    expect(state.capturedAt()).toBe(0);
    expect(state.filterSnapshot()).toEqual({});

    // Waiters were dropped, not woken.
    state.publishCapture(capture());
    expect(waiter).not.toHaveBeenCalled();

    // Ownership went with the filters: re-setting the same value as a
    // plain filter is not the old token's to retreat from.
    state.setFilter("Reference", { value: "EE-0300", matchMode: "equals" });
    state.clearExactFilterIfCurrent("EE-0300", 7);
    expect(state.filter("Reference")).toBeDefined();
  });
});
