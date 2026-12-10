// ============================================================
// RUN-LIFECYCLE.TS — What one Run knows in the isolated world
// ============================================================
// A Run is one operation on a grid: a scrape, a targeted No. Faktur lookup,
// or a bulk PDF download (CONTEXT.md). The MAIN world owns the Run's identity
// and cancellation (scraper-run.ts, ADR-0010); this module owns everything the
// isolated world knows about it — whether it is in flight, what it still owes,
// and what it last produced.
//
// This module replaced `ContentState`, which was ten mutable fields and no
// behaviour. The rule that mattered — a pending request is spent exactly once
// and abandoned with its Run — was remembered in six places across four
// modules and enforced nowhere; it is enforced here now.
//
// No browser or DOM dependency, so the whole module is testable without a
// page. ActionDeps and the export decision tree stay in main-actions.ts
// (ADR-0004, ADR-0014).
// ============================================================

import type { ExportSource } from "./page-context";
import { isResumable, type Sweep } from "./sweep";
import type { ScrapeComplete } from "./scraper-types";
import {
  findMissingInvoices,
  incompleteResultMessage,
  missingInvoicesMessage,
} from "./scrape-result";

// ── Values ─────────────────────────────────────────────

/** The rows a finished Run produced, ready for export, comparison or checking. */
export interface RunResult {
  data: Record<string, unknown>[];
  fields: string[];
  /** Filename hint from the grid request, seeding export and PDF filenames. */
  filenameHint?: string;
  source?: ExportSource;
  /**
   * True when these rows came from a sweep the user stopped.
   *
   * The rows are real and the counts are honest, but the file they produce is
   * not a whole year, and a row count cannot say so — ten months look exactly
   * like twelve to whatever reads the file. The export path names it instead
   * (exporter.ts), and only a deliberate export from here can produce one.
   */
  partialSweep?: boolean;
  /**
   * What each masa of a year-wide sweep contributed, so far, and the plan the
   * sweep covers.
   *
   * Carried with the rows rather than beside them because it is what makes the
   * rows RESUMABLE: `sweep.ts` reads it to say which masa still have to be
   * fetched, and `mergeSweeps` folds a resumed sweep's own counts back in.
   * Present only while the rows came from a sweep.
   */
  sweep?: Sweep;
}

/** The formats an export can be requested in. */
export type ExportFormat = "xlsx" | "csv" | "pdf";

/**
 * Something the Wajib Pajak asked for before the grid data existed.
 *
 * `confirmed` says the user already approved this export in a dialog that
 * described it: a No. Faktur PDF whose numbers had to be found by sweeping the
 * year is confirmed by the sweep's own dialog, which is also the download's
 * (main-actions.ts). A follow-up carrying it must not ask a second time — the
 * two dialogs would be one click.
 */
export type RunIntent =
  | { kind: "export"; format: ExportFormat; confirmed?: boolean }
  | { kind: "compare" }
  | { kind: "check" };

/** A pending intent, carried out by the caller in the order returned. */
export type FollowUp =
  | { kind: "compare" }
  | { kind: "check" }
  | { kind: "export"; format: ExportFormat; confirmed?: boolean };

/**
 * Requested No. Faktur numbers that no returned row carried.
 *
 * A number Coretax has no row for is NOT a lookup failure: the request
 * succeeds with an empty payload, so `partial` and `failedInvoices` both stay
 * empty and the result would otherwise come back silently short.
 */
export interface Shortfall {
  /** How many of the requested numbers came back with no row. */
  count: number;
  /**
   * The panel notice, or null when this run already named the numbers
   * elsewhere — a bulk PDF run lists them in its pre-download dialog, and the
   * panel switches to per-file progress the moment the download starts, so a
   * panel notice could not survive it.
   */
  notice: string | null;
}

/**
 * What `complete()` reports: either the Run finished and here is what it still
 * owes, or it was rejected and here is why.
 */
export type RunOutcome =
  | { kind: "accepted"; followUp: FollowUp[]; shortfall: Shortfall | null }
  /**
   * The user stopped the Run and what it had already collected was kept. Not a
   * rejection (the rows are real) and not an acceptance (the request is not
   * finished, so nothing it owed is spent and nothing runs automatically).
   */
  | { kind: "salvaged" }
  | { kind: "rejected"; message: string };

/**
 * Which kind of Run is starting.
 *
 * `targeted`, `bulk-pdf` and `sweep-resume` behave alike — all three READ the
 * rows already collected, so all three keep them — but they are named apart
 * because they are distinct Runs, and because `sweep-resume` carries one rule
 * of its own: ending it early keeps the union it was adding to (see `stop`).
 */
export type RunStart = "scrape" | "targeted" | "bulk-pdf" | "sweep-resume";

/**
 * How a Run ends when it does not end by completing.
 *
 * The ROW decision is the only thing the stop paths disagree about, so it is a
 * required argument rather than a default: a path that keeps rows says so, and a
 * path that discards them says so, at the call site that knows why it is doing
 * it. What a stop does to the requests the Run carried is NOT a choice — a stop
 * ends the Run those requests belong to, so every stop retires them all
 * (ADR-0022).
 */
export interface StopOptions {
  /**
   * Whether the rows this Run collected outlive it.
   *
   * True when they are still the best thing on hand and a later export can use
   * them: the export click that doubles as a stop, and a stopped sweep's own
   * report, whose rows the salvage adopts. False when the result is being
   * discarded because it cannot be used — the toolbar stop, a failed scrape, a
   * completion refused as incomplete.
   */
  keepRows: boolean;
}

// ── Interface ──────────────────────────────────────────

export interface RunLifecycle {
  /** Whether a Run is in flight. */
  isRunning(): boolean;

  /** Mark a Run as in flight. A full `scrape` retires the previous rows. */
  begin(start: RunStart): void;

  /**
   * End the Run in flight without a usable completion, keeping its rows or not.
   *
   * The ONE door out of a Run that a stop control may take, whatever stopped it:
   * the toolbar button, `Ctrl+Shift+S`, the export click that doubles as a stop,
   * a stopped sweep's own report, a failed scrape, a completion refused as
   * incomplete. Two properties follow, and they are why this is one call rather
   * than three near-copies of it:
   *
   * - **Every request the Run carried dies with it, in one place (ADR-0022).** A
   *   request is spent exactly once, by the Run that recorded it (CONTEXT.md
   *   under "Pending export"). One left pending would be spent by whatever
   *   completion arrived next, and the next one can be a No. Faktur lookup whose
   *   rows are the filtered SUBSET — a comparison spent on those answers
   *   "Tidak ditemukan" for every row the filter left out. No caller can skip
   *   that, because there is no other way to end a Run.
   * - **The row decision is stated by the caller.** Rows are not requests — they
   *   describe the grid — so whether they survive is a real choice, and it is the
   *   only thing the stop paths ever disagreed about. A fourth stop control has
   *   to answer `keepRows` out loud, which makes it a decision rather than a copy
   *   of whichever path it was cloned from.
   *
   * A `sweep-resume` is the exception to the row decision: the kept union it was
   * adding to survives even `keepRows: false`, because that union belongs to an
   * earlier Run that never failed — losing it would make a failed resume worse
   * than no resume at all.
   *
   * Takes no message: every caller already holds the one it is about to show,
   * and storing it would only invite reading it back out of state again.
   */
  stop(options: StopOptions): void;

  /** Forget everything, silently. Navigation and "Bersihkan cache". */
  reset(): void;

  /** Record an intent this Run must fulfil when it completes. */
  request(intent: RunIntent): void;

  /**
   * Drop one pending intent and leave the others alone. The panel uses it when
   * the Wajib Pajak clears or re-runs a comparison, which must not cancel a
   * pending export of the same grid.
   */
  cancelPending(kind: RunIntent["kind"]): void;

  /**
   * The export format this Run was asked for, or null. Read by the readiness
   * resend, which must repeat the original request's intent when the first
   * message reached the page before the Scraper did.
   */
  pendingExport(): ExportFormat | null;

  /**
   * Record the No. Faktur numbers this Run was asked for. Called only once a
   * run is really starting: a declined confirmation must leave nothing behind,
   * because no completion will ever arrive to consume it.
   */
  noteRequestedInvoices(numbers: readonly string[]): void;

  /**
   * Adopt a sweep's rows that outlived the page they were collected on
   * (ADR-0023).
   *
   * A reload takes the rows with it, and the per-masa counts are the only record
   * of which masa the portal already delivered — so the resumable part of a
   * sweep is written where a refreshed tab can find it. This is the other end:
   * the rows come back as a Run's OWN result, never as a Run. Nothing is in
   * flight, no request is owed, and nothing runs. The rows' own flag is restored
   * with them: a stop's kept half is still named `-sebagian`, while a sweep that
   * finished with a failed masa was never a stop and keeps its plain name.
   *
   * Two states qualify, and the test is the same one that decided whether to
   * store them: masa still missing (`sweep.isResumable`). A stopped sweep has
   * the ones it never reached, and a finished sweep has the masa the portal
   * failed to deliver — the retry of a failed month is the same resume.
   *
   * Returns false when nothing was adopted — a result whose year has no masa
   * pending, or a Run already in flight (a page that is already working must not
   * be overwritten by an older one).
   */
  restore(result: RunResult): boolean;

  /**
   * Hear what a resume would start from, whenever it changes.
   *
   * A sweep's rows with masa still missing are the one part of a Run's state
   * that is worth surviving the page — a stop's kept half, or a sweep that
   * finished with a masa the portal failed to deliver — so they are announced
   * like a retirement is: one place,
   * called after every state change, so a new path that drops the rows cannot
   * leave a stale snapshot behind (or a new path that keeps them fail to save).
   *
   * One listener: main.ts writes it to storage, which is a browser concern this
   * module deliberately does not have.
   */
  onResumable(listener: (result: RunResult | null) => void): void;

  /**
   * Hear about the requests a retirement took, in the order the panel runs
   * them.
   *
   * This is the ONE thing a tab cannot see for itself. A tab writes its "waiting
   * for the grid" line on the way in, and the completion that would have
   * replaced it is exactly what a stop, a failure, a rejected transfer or a
   * reset retires — so the line outlived the request and kept promising work
   * that could no longer arrive. Every retirement funnels through here, which is
   * why a new stop path cannot forget to say so.
   *
   * One listener: main.ts is the isolated world's wiring layer and routes each
   * kind to the tab that queued it. The life-cycle itself knows nothing about
   * tabs (or the DOM).
   */
  onRetired(listener: (kinds: readonly RunIntent["kind"][]) => void): void;

  /** The last accepted result, or null when there is no reusable data. */
  result(): RunResult | null;

  /**
   * Settle a finished Run: accept it or reject it, spend everything it owed,
   * and report both what happened and what the caller must now do.
   */
  complete(result: ScrapeComplete): RunOutcome;
}

// ── Implementation ─────────────────────────────────────

/** The export a Run owes, as the completion hands it to the caller. */
type PendingExport = Extract<RunIntent, { kind: "export" }>;

interface RunState {
  isRunning: boolean;
  /**
   * Whether the Run in flight is finishing a sweep a stop interrupted.
   *
   * It exists for ONE rule: a resume can only ever ADD to the union a stop
   * salvaged, so ending it early (a stop, a failure, a rejection) must not take
   * the kept masa with it. Every other start still drops its result when it
   * ends badly (see `stop`).
   */
  resumingSweep: boolean;
  /**
   * The export this Run owes, and whether the user already confirmed it. The
   * flag rides along so the follow-up knows a dialog has been answered for it
   * (see RunIntent).
   */
  pendingExport: PendingExport | null;
  pendingCompare: boolean;
  pendingCheck: boolean;
  requestedInvoices: string[];
  data: Record<string, unknown>[] | null;
  fields: string[] | null;
  filenameHint: string | undefined;
  source: ExportSource | undefined;
  partialSweep: boolean;
  sweep: Sweep | null;
}

function freshState(): RunState {
  return {
    isRunning: false,
    resumingSweep: false,
    pendingExport: null,
    pendingCompare: false,
    pendingCheck: false,
    requestedInvoices: [],
    data: null,
    fields: null,
    filenameHint: undefined,
    source: undefined,
    partialSweep: false,
    sweep: null,
  };
}

export function createRunLifecycle(): RunLifecycle {
  const state = freshState();

  let retireListener: ((kinds: readonly RunIntent["kind"][]) => void) | null = null;
  let resumableListener: ((result: RunResult | null) => void) | null = null;

  /**
   * Everything this Run owes, spent in one step. Returns the kinds it took, so
   * a retirement can be announced with what it cost — and an empty list stays
   * silent, because a Run that owed nothing has nothing to take back.
   */
  function dropPending(): RunIntent["kind"][] {
    const dropped: RunIntent["kind"][] = [];
    if (state.pendingCompare) dropped.push("compare");
    if (state.pendingCheck) dropped.push("check");
    if (state.pendingExport) dropped.push("export");
    state.pendingExport = null;
    state.pendingCompare = false;
    state.pendingCheck = false;
    state.requestedInvoices = [];
    return dropped;
  }

  /** Drop what this Run owed, and say which requests went with it. */
  function retirePending(): void {
    const dropped = dropPending();
    if (dropped.length > 0) retireListener?.(dropped);
  }

  /**
   * Keep what a stopped Run had collected.
   *
   * A stop is not a completion. The rows stay so the user can still export them
   * by hand, and everything the Run still owed is dropped: nothing may run
   * automatically on a request that was interrupted. A pending comparison is
   * the sharpest case — spent against eleven of twelve months it would produce
   * a result that looks complete, which is the one thing a partial year must
   * never do.
   *
   * Adopting the rows is the whole of what is special here; ending the Run is
   * `stop({ keepRows: true })`, the same door the other two stop paths take, so
   * the retirement (and its announcement) cannot differ between them.
   *
   * Reached only from `complete`, which opens this door for a completion that
   * HAS rows — so what arrives here is kept as it stands rather than
   * re-litigated with guards that could never fire.
   */
  function salvage(
    completion: Pick<ScrapeComplete, "data" | "fields" | "filenameHint" | "source" | "periods">,
  ): void {
    state.data = completion.data;
    state.fields = completion.fields;
    state.filenameHint = completion.filenameHint;
    state.source = completion.source;
    state.partialSweep = true;
    // The union, when a resume was stopped mid-way (main.ts merges the incoming
    // counts into the kept ones before settling); the sweep's own counts
    // otherwise. Either way this is what a later resume reads to know what is
    // still missing.
    state.sweep = completion.periods ?? state.sweep;
    endRun({ keepRows: true });
  }

  /** The reusable state, in the shape callers read it. */
  function readResult(): RunResult | null {
    // Both guards, because the export path has always required both: a
    // successful PDF run carries no fields of its own and keeps the grid
    // schema it was scraped with.
    if (!state.data || !state.fields) return null;
    const result: RunResult = {
      data: state.data,
      fields: state.fields,
      filenameHint: state.filenameHint,
      source: state.source,
    };
    // Omitted rather than set false: an absent flag IS a whole run, which is
    // the export path's own default, so only the exception is carried.
    if (state.partialSweep) result.partialSweep = true;
    // Same reasoning: only a sweep's rows carry the per-masa counts a resume
    // needs to know which masa are still missing.
    if (state.sweep) result.sweep = state.sweep;
    return result;
  }

  /**
   * Tell the one listener what a resume would start from now.
   *
   * Called after EVERY state change that can touch the rows or the counts — the
   * four mutators below — which is what makes persisting a rule rather than a
   * thing three stop paths remember. A listener that sees the same content twice
   * is expected (a resume start and its stop both announce the kept half).
   */
  function announce(): void {
    resumableListener?.(readResult());
  }

  /** Everything this Run produced. */
  function dropResult(): void {
    state.data = null;
    state.fields = null;
    state.filenameHint = undefined;
    state.source = undefined;
    // The partial flag and the per-masa counts travel with the rows they
    // describe: leaving either set would mark the NEXT run's file as partial or
    // let it be resumed against months it never fetched.
    state.partialSweep = false;
    state.sweep = null;
  }

  /**
   * The one end-of-Run path a stop control takes, whatever stopped it.
   *
   * Order matters twice. The resume exception is read BEFORE the flag it lives
   * in is cleared, and the retirement runs before the rows are dropped, so a tab
   * hanging off `onRetired` sees the same kinds whichever row decision ended the
   * Run.
   *
   * Internal on purpose: the interface's `stop` is this call plus the one
   * announcement of what a resume would start from, and `salvage`, `settle` and
   * `reset` use it directly so a completion announces once rather than twice.
   */
  function endRun({ keepRows }: StopOptions): void {
    state.isRunning = false;
    // A resume can only ever ADD to the union a stop salvaged, so ending it
    // early — a stop, a failure, a rejected result — costs the masa it was
    // fetching and never the masa already kept. Dropping the rows here would
    // make a failed resume worse than no resume at all.
    const keep = keepRows || state.resumingSweep;
    state.resumingSweep = false;
    // Everything this Run owed, dropped in one step — the comparison and the
    // check included, not only the export a click happened to name (ADR-0022).
    retirePending();
    if (!keep) dropResult();
  }

  /**
   * Settle a finished Run. Every path returns, so the announcement lives in
   * `complete` in the returned interface rather than at each of these returns.
   */
  function settle(completion: ScrapeComplete): RunOutcome {
    // Settled BEFORE the incompleteness rules, which count `cancelled` as a
    // rejection — and rightly so, for the one cancellation that carries
    // nothing. A stopped sweep that got rows is the exception: they are real,
    // they are the user's, and they must not be thrown away with the request.
    if (completion.cancelled && (completion.data?.length ?? 0) > 0) {
      salvage(completion);
      return { kind: "salvaged" };
    }

    const rejection = incompleteResultMessage(completion);
    if (rejection) {
      // A refused result is not usable, so it goes the way of a stop that
      // keeps nothing — including a resumed sweep, whose union survives while
      // the half this Run was fetching does not (ADR-0023).
      endRun({ keepRows: false });
      return { kind: "rejected", message: rejection };
    }

    state.isRunning = false;
    state.data = completion.data || null;
    // Successful PDF downloads carry no fields; retain the original grid
    // schema rather than discarding it.
    if (completion.fields?.length) state.fields = completion.fields;
    state.filenameHint = completion.filenameHint;
    state.source = completion.source;
    state.resumingSweep = false;
    // A completion that reached this line is whole: whatever the previous run
    // kept as a partial sweep does not describe these rows.
    state.partialSweep = false;
    // The counts travel with the rows they describe, and this completion just
    // REPLACED those rows — so a completion that carries no counts describes
    // no sweep, and one that came before it must not survive it. That covers
    // a targeted No. Faktur lookup (whose rows are the filtered SUBSET) and a
    // bulk PDF run's own grid scrape: leaving the old counts behind would let
    // the next year-export offer to "resume" a year whose masa the isolated
    // world no longer holds, and a finished resume would drop the `-sebagian`
    // name off a file that is not a whole year.
    state.sweep = completion.periods ?? null;

    // The request is spent here, whatever happens next, so a later Run can
    // never be diffed against a stale list.
    const requested = state.requestedInvoices;
    state.requestedInvoices = [];

    const missing = findMissingInvoices(requested, completion.data ?? []);
    const shortfall: Shortfall | null =
      missing.length === 0
        ? null
        : {
            count: missing.length,
            notice:
              completion.kind === "pdf"
                ? null
                : missingInvoicesMessage(requested.length, missing),
          };

    // Spend what this Run owed, in the order the panel has always run it.
    const followUp: FollowUp[] = [];
    if (state.pendingCompare) {
      state.pendingCompare = false;
      followUp.push({ kind: "compare" });
    }
    if (state.pendingCheck) {
      state.pendingCheck = false;
      followUp.push({ kind: "check" });
    }
    if (state.pendingExport) {
      const pending = state.pendingExport;
      state.pendingExport = null;
      // The flag is only carried when it was set: an ordinary export is spent
      // without one, and its follow-up still asks its own questions.
      followUp.push(
        pending.confirmed
          ? { kind: "export", format: pending.format, confirmed: true }
          : { kind: "export", format: pending.format },
      );
    }

    return { kind: "accepted", followUp, shortfall };
  }

  return {
    isRunning: () => state.isRunning,

    begin(start) {
      state.isRunning = true;
      // A full scrape is about to replace the grid, so the previous rows stop
      // being reusable. A targeted lookup, a bulk PDF download and a resumed
      // sweep all read the kept rows, so they keep them.
      if (start === "scrape") dropResult();
      // The resume rule in `endRun` lasts only as long as the Run that declared
      // it, so it is set here for every start.
      state.resumingSweep = start === "sweep-resume";
      announce();
    },

    stop(options) {
      endRun(options);
      announce();
    },

    reset() {
      // "Bersihkan cache" and SPA navigation forget everything, and forgetting IS
      // a stop that keeps nothing: the same door, so a reset cannot leave behind
      // a debt, a row or a request the other paths take. A tab may still be
      // showing the line it wrote when it queued its request, and a reset
      // retires that request too — forgetting silently is this path's documented
      // job, but a promise left standing is not part of forgetting (ADR-0026).
      endRun({ keepRows: false });
      // `freshState()` is the one definition of a fresh Run, so a field added to
      // RunState later is cleared here without anyone remembering to. It is also
      // what makes this forget a resumed sweep's union, which `endRun` itself
      // keeps: navigation must not leave rows to resume against.
      Object.assign(state, freshState());
      // Announced AFTER the wipe: the stored half-year is part of what this
      // forgets, and a listener reading it any earlier would see the rows the
      // wipe is about to take.
      announce();
    },

    restore(result) {
      if (state.isRunning) return false;
      // Rows already here are newer than anything on disk, and a second set
      // cannot be merged into them: only a resume's own completion may add to
      // the union it is finishing (ADR-0023).
      if (state.data) return false;
      if (!result.sweep) return false;
      // Only a year with masa still missing is resumable: a whole sweep has
      // nothing to offer, and adopting it would hand every later click a resume
      // to decide against for no reason.
      if (!isResumable(result.sweep)) return false;
      if (result.data.length === 0 || result.fields.length === 0) return false;

      state.data = result.data;
      state.fields = result.fields;
      state.filenameHint = result.filenameHint;
      state.source = result.source;
      // The flag travels with the rows it describes: restoring a stopped sweep
      // must not quietly drop the `-sebagian` name off its file, and restoring a
      // finished sweep must not add one.
      state.partialSweep = result.partialSweep === true;
      state.sweep = result.sweep;
      announce();
      return true;
    },

    onResumable(listener) {
      resumableListener = listener;
    },

    onRetired(listener) {
      retireListener = listener;
    },

    request(intent) {
      if (intent.kind === "export") {
        state.pendingExport = {
          kind: "export",
          format: intent.format,
          confirmed: intent.confirmed,
        };
      }
      if (intent.kind === "compare") state.pendingCompare = true;
      if (intent.kind === "check") state.pendingCheck = true;
    },

    pendingExport: () => state.pendingExport?.format ?? null,

    cancelPending(kind) {
      if (kind === "export") state.pendingExport = null;
      if (kind === "compare") state.pendingCompare = false;
      if (kind === "check") state.pendingCheck = false;
    },

    noteRequestedInvoices(numbers) {
      state.requestedInvoices = [...numbers];
    },

    result: readResult,

    complete(completion) {
      const outcome = settle(completion);
      // After the settle, whichever way it went: a salvage just adopted the rows
      // a reload could offer, and a rejection just dropped them.
      announce();
      return outcome;
    },
  };
}

// ── Module singleton ───────────────────────────────────
// Production consumers (main.ts, main-actions.ts, ui-comparer.ts) use this.
// Tests call createRunLifecycle() for an independent instance.

export const runLifecycle: RunLifecycle = createRunLifecycle();
