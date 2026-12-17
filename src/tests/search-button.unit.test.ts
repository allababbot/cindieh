// Unit tests for the pure portal search-button matcher
// (search-button.ts) — the one definition both worlds share.
import { describe, expect, it } from "vitest";
import { isPortalSearchButton } from "../content/search-button";

describe("isPortalSearchButton", () => {
  it.each(["Cari", "Cari Data", "cari"])("matches the Indonesian search text %j", (text) => {
    expect(isPortalSearchButton({ text })).toBe(true);
  });

  it.each(["Search", "SEARCH DATA", "search"])(
    "matches the English search text %j (the union kept from the MAIN copy)",
    (text) => {
      expect(isPortalSearchButton({ text })).toBe(true);
    },
  );

  it.each(["Refresh", "Refresh Data"])("matches refresh text %j", (text) => {
    expect(isPortalSearchButton({ text })).toBe(true);
  });

  it.each(["pi-search", "pi-refresh", "pi-filter"])(
    "matches a button carrying the %s icon even without matching text",
    (icon) => {
      expect(isPortalSearchButton({ text: "Export", iconClasses: [icon] })).toBe(true);
    },
  );

  it("matches when the icon sits among other classes", () => {
    expect(
      isPortalSearchButton({ text: "", iconClasses: ["pi", "pi-search", "mr-1"] }),
    ).toBe(true);
  });

  it("excludes Cindieh's own ch- buttons even when they would otherwise match", () => {
    expect(isPortalSearchButton({ id: "ch-export", text: "Cari" })).toBe(false);
    expect(isPortalSearchButton({ id: "ch-scrape-btn", iconClasses: ["pi-refresh"] })).toBe(
      false,
    );
  });

  it("does not match unrelated text or icons", () => {
    expect(isPortalSearchButton({ text: "Export", iconClasses: ["pi-download"] })).toBe(false);
    expect(isPortalSearchButton({ text: "Unduh PDF" })).toBe(false);
  });

  it("does not match a button with no facts at all", () => {
    expect(isPortalSearchButton({})).toBe(false);
    expect(isPortalSearchButton({ id: null, text: null, iconClasses: [] })).toBe(false);
  });

  it("matches text case-insensitively", () => {
    expect(isPortalSearchButton({ text: "CARI" })).toBe(true);
    expect(isPortalSearchButton({ text: "ReFrEsH" })).toBe(true);
  });
});
