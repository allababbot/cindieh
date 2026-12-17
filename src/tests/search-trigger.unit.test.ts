// Unit tests for the isolated world's search trigger adapter
// (search-trigger.ts). The matcher it delegates to is covered
// purely in search-button.unit.test.ts; here the adapter's own
// business is exercised: the delayed click and the click-time guard.
import { afterEach, describe, expect, it, vi } from "vitest";
import { triggerSearch } from "../content/search-trigger";

describe("triggerSearch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function makeButton(overrides: Partial<HTMLButtonElement> = {}): HTMLButtonElement {
    return {
      id: "",
      textContent: "",
      querySelector: () => null,
      click: vi.fn(),
      ...overrides,
    } as unknown as HTMLButtonElement;
  }

  function captureSchedule() {
    const scheduled: Array<() => void> = [];
    const schedule = (fn: () => void) => {
      scheduled.push(fn);
      return 1;
    };
    return { scheduled, schedule };
  }

  it("schedules a delayed click on the matching search button", () => {
    const click = vi.fn();
    vi.stubGlobal("document", {
      querySelectorAll: () => [makeButton({ textContent: "Cari", click })],
    });
    const { scheduled, schedule } = captureSchedule();

    triggerSearch(schedule);

    expect(scheduled).toHaveLength(1);
    scheduled[0]();
    expect(click).toHaveBeenCalledOnce();
  });

  it("matches buttons by refresh text", () => {
    const click = vi.fn();
    vi.stubGlobal("document", {
      querySelectorAll: () => [makeButton({ textContent: "Refresh Data", click })],
    });
    const { scheduled, schedule } = captureSchedule();

    triggerSearch(schedule);

    expect(scheduled).toHaveLength(1);
  });

  it("matches buttons carrying a pi-search icon even without matching text", () => {
    const click = vi.fn();
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        makeButton({ textContent: "Export", querySelector: () => ({}) as Element, click }),
      ],
    });
    const { scheduled, schedule } = captureSchedule();

    triggerSearch(schedule);

    expect(scheduled).toHaveLength(1);
  });

  it("ignores Cindieh's own ch-* buttons and clicks the real search button", () => {
    const chClick = vi.fn();
    const cariClick = vi.fn();
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        makeButton({ id: "ch-export", textContent: "Export", click: chClick }),
        makeButton({ textContent: "Cari", click: cariClick }),
      ],
    });
    const { scheduled, schedule } = captureSchedule();

    triggerSearch(schedule);

    expect(scheduled).toHaveLength(1);
    scheduled[0]();
    expect(chClick).not.toHaveBeenCalled();
    expect(cariClick).toHaveBeenCalledOnce();
  });

  it("skips the click when the guard says the page can no longer take it", () => {
    const click = vi.fn();
    vi.stubGlobal("document", {
      querySelectorAll: () => [makeButton({ textContent: "Cari", click })],
    });
    const { scheduled, schedule } = captureSchedule();

    triggerSearch(schedule, () => false);

    expect(scheduled).toHaveLength(1);
    scheduled[0]();
    expect(click).not.toHaveBeenCalled();
  });

  it("schedules nothing when no search button exists", () => {
    vi.stubGlobal("document", { querySelectorAll: () => [] });
    const { scheduled, schedule } = captureSchedule();

    triggerSearch(schedule);

    expect(scheduled).toHaveLength(0);
  });
});
