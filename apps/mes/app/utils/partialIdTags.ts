// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { equals, RoundingMode, round } from "@carbon/database/precision";
import type { ShouldRevalidateFunctionArgs } from "react-router";
import { path } from "#/utils/path";

/** The most tags one log saves. The tag route refuses more. */
export const MAX_PARTIAL_ID_TAGS = 200;

/**
 * The longest remarks a tag takes. The label prints them on two wrapped
 * lines (`partialIdTagLines`); longer text would be cut off the tag.
 */
export const MAX_PARTIAL_ID_TAG_REMARKS = 80;

/** The most untagged logs the tag list offers to tag: the newest (`getUntaggedLogs`). */
export const MAX_UNTAGGED_LOGS = 50;

export type PartialIdTagLine = {
  quantity: number;
  remarks: string;
  /** The operator typed this line's remarks, so the shared box leaves it. */
  remarksEdited: boolean;
};

/** How many containers `total` fills at `perContainer` each; 0 when either is not a positive number. */
export function containerCount(total: number, perContainer: number): number {
  if (!(total > 0) || !(perContainer > 0)) return 0;
  if (!Number.isFinite(total) || !Number.isFinite(perContainer)) return 0;
  // Count the full containers, then check the remainder at the quantities'
  // own precision (`SCALE` places). Rounding the ratio instead loses a real
  // remainder (10000.01 at 10000 is 1.000001), and a raw ceil counts float
  // noise (0.9 / 0.3 is 3.0000000000000004) as a container.
  let full = round(total / perContainer, 0, RoundingMode.Down);
  let remainder = round(total - full * perContainer);
  // The ratio fell just under a whole number (0.3 / 0.1 is 2.9999999999999996).
  if (remainder >= perContainer) {
    full += 1;
    remainder = round(total - full * perContainer);
  }
  return remainder > 0 ? full + 1 : full;
}

/** Each container's quantity; the last takes the remainder. None past MAX_PARTIAL_ID_TAGS. */
export function splitIntoContainers(
  total: number,
  perContainer: number
): number[] {
  const count = containerCount(total, perContainer);
  if (count === 0 || count > MAX_PARTIAL_ID_TAGS) return [];
  return Array.from({ length: count }, (_, index) =>
    index < count - 1 ? perContainer : round(total - perContainer * (count - 1))
  );
}

/** The lines' quantities added up, at internal precision (`SCALE` places). */
export function linesTotal(
  lines: Pick<PartialIdTagLine, "quantity">[]
): number {
  return round(lines.reduce((sum, line) => sum + line.quantity, 0));
}

/** Every line holds a positive quantity, and together they make `total`. */
export function linesMatch(
  total: number,
  lines: Pick<PartialIdTagLine, "quantity">[]
): boolean {
  return (
    lines.length > 0 &&
    lines.every((line) => line.quantity > 0) &&
    equals(linesTotal(lines), total)
  );
}

/** The shared remarks, on every line whose own remarks the operator has not typed. */
export function fillRemarks<
  T extends Pick<PartialIdTagLine, "remarks" | "remarksEdited">
>(lines: T[], remarks: string): T[] {
  return lines.map((line) =>
    line.remarksEdited ? line : { ...line, remarks }
  );
}

export type TagDraftLine = PartialIdTagLine & {
  /** The operator typed this line's quantity, so a new split replaces it. */
  quantityEdited: boolean;
};

/**
 * The lines after the logged quantity or the quantity per container changed.
 * Each quantity follows the new split (`quantities`); each line keeps, by
 * position, the remarks the operator typed, and the rest take the shared
 * remarks. `lost` says what the operator typed that the split threw away: a
 * typed quantity it changed or dropped, typed remarks on a dropped line.
 */
export function rebuildTagLines(
  current: TagDraftLine[],
  quantities: number[],
  sharedRemarks: string
): {
  lines: TagDraftLine[];
  lost: { quantities: boolean; remarks: boolean };
} {
  const lines = quantities.map((quantity, index): TagDraftLine => {
    const kept = current[index];
    return kept?.remarksEdited
      ? {
          quantity,
          remarks: kept.remarks,
          remarksEdited: true,
          quantityEdited: false
        }
      : {
          quantity,
          remarks: sharedRemarks,
          remarksEdited: false,
          quantityEdited: false
        };
  });
  return {
    lines,
    lost: {
      quantities: current.some((line, index) => {
        if (!line.quantityEdited) return false;
        const next = quantities[index];
        return next === undefined || !equals(next, line.quantity);
      }),
      remarks: current
        .slice(quantities.length)
        .some((line) => line.remarksEdited && line.remarks !== "")
    }
  };
}

/** Where the tag save stands, after the quantity is logged. */
export type PartialIdTagsSave =
  | { status: "saving" }
  | {
      status: "saved";
      ids: string[];
      /** null: a resent save, whose prints this answer cannot confirm. */
      printFailed: boolean | null;
    }
  | { status: "failed"; message: string };

/** What the tag route answered (`partial-id-tags.new`); undefined: no answer. */
export type TagSaveAnswer =
  | {
      success: true;
      tags: { id: string }[];
      printFailed: boolean | null;
    }
  | { success: false; message: string }
  | undefined;

/**
 * What the outcome shows for a save. A save that settled with no answer (the
 * route redirected, as `authorize` does when the session ended) is failed,
 * so Try again shows instead of Saving forever.
 */
export function tagSaveOutcome({
  isSaving,
  answer
}: {
  isSaving: boolean;
  answer: TagSaveAnswer;
}): PartialIdTagsSave {
  if (isSaving) return { status: "saving" };
  if (!answer) return { status: "failed", message: "" };
  if (answer.success) {
    return {
      status: "saved",
      ids: answer.tags.map((tag) => tag.id),
      printFailed: answer.printFailed
    };
  }
  return { status: "failed", message: answer.message };
}

/** Where a tag's printer is picked: the work center's printer, else the location's. */
export type PrinterPlace = {
  locationId: string | undefined;
  workCenterId: string | undefined;
};

/**
 * Why the tag list cannot tag an untagged log now, or null when it can. Under
 * an ability Block the save refuses every production write; a batch part's
 * tags name the lot open on the screen (the log stores none), and the save
 * refuses one without it.
 */
export function tagLaterBlock({
  abilityBlocked,
  isBatchPart,
  lotId
}: {
  abilityBlocked: boolean;
  isBatchPart: boolean;
  lotId: string | null;
}): "ability" | "noLot" | null {
  if (abilityBlocked) return "ability";
  if (isBatchPart && !lotId) return "noLot";
  return null;
}

/**
 * One tag save at a time. The router may render a save's busy state late, or
 * never (a fast answer), so a second tap on Try again would send the tags
 * again before the button goes: the gate refuses it as it is tapped.
 */
export function createTagSaveGate() {
  let inFlight = false;
  return {
    /** Starts a save; false while one is in flight. */
    open(): boolean {
      if (inFlight) return false;
      inFlight = true;
      return true;
    },
    /** The save answered: Try again may send again. */
    settle(): void {
      inFlight = false;
    },
    get inFlight(): boolean {
      return inFlight;
    }
  };
}

export type CompletionResult =
  | {
      status: "logged";
      redirectTo: string | null;
      /** A step after the record failed; the quantity is logged all the same. */
      warning: string | null;
      /** The Production quantity the log recorded: its tags name it. */
      productionQuantityId: string | null;
    }
  | { status: "failed"; message: string }
  | { status: "unknown" };

/** What the complete action answered to a dialog that sent `returnResult`. */
export function readCompletion(data: unknown): CompletionResult {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return { status: "unknown" };
  }
  const answer = data as {
    completed?: unknown;
    redirectTo?: unknown;
    warning?: unknown;
    success?: unknown;
    message?: unknown;
    productionQuantityId?: unknown;
  };
  if (answer.completed === true) {
    return {
      status: "logged",
      redirectTo:
        typeof answer.redirectTo === "string" ? answer.redirectTo : null,
      warning: typeof answer.warning === "string" ? answer.warning : null,
      productionQuantityId:
        typeof answer.productionQuantityId === "string"
          ? answer.productionQuantityId
          : null
    };
  }
  if (answer.success === false) {
    return {
      status: "failed",
      message: typeof answer.message === "string" ? answer.message : ""
    };
  }
  return { status: "unknown" };
}

export type AfterLog =
  | { next: "close" }
  | {
      next: "saveTags";
      redirectTo: string | null;
      warning: string | null;
      /** The log the tags are of; the tag route refuses a save without it. */
      productionQuantityId: string | null;
    }
  | { next: "showFailure"; message: string }
  | { next: "stay" };

/**
 * What Log Completed does once the complete action answers. Without tags the
 * dialog closes, as it always has. With tags, a logged quantity saves them
 * (never logging again, even when a step after the record failed), a refused
 * log says so, and an answer the dialog cannot read keeps it open: a field
 * error shows in the form, and closing would lose the tag lines.
 */
export function afterLog(
  answer: unknown,
  { tagsOn }: { tagsOn: boolean }
): AfterLog {
  if (!tagsOn) return { next: "close" };
  const result = readCompletion(answer);
  switch (result.status) {
    case "logged":
      return {
        next: "saveTags",
        redirectTo: result.redirectTo,
        warning: result.warning,
        productionQuantityId: result.productionQuantityId
      };
    case "failed":
      return { next: "showFailure", message: result.message };
    case "unknown":
      return { next: "stay" };
  }
}

/**
 * Whether Log Completed still holds its page once the log answered
 * (`holdPageForPartialIdTags`): only after a logged quantity that finished the
 * operation, whose tags' result stays on screen until Close. Any other answer
 * releases it: the dialog stays mounted when hidden, so a hold left on would
 * keep its page from every realtime change.
 */
export function holdsPageAfterLog(after: AfterLog): boolean {
  return after.next === "saveTags" && after.redirectTo !== null;
}

// How many Log Completed dialogs hold their page (`holdPageForPartialIdTags`).
// Read on the client only, by the pages' `shouldRevalidate`.
let pageHolds = 0;

/**
 * Holds the operation or assembly page while Log Completed sends a log with
 * tags and shows its result. The log can finish the job's last operation, and
 * a realtime change to the job then reloads the page, whose floor rule would
 * leave it before the operator reads the tags' result. Answers the release;
 * a second release does nothing.
 */
export function holdPageForPartialIdTags(): () => void {
  pageHolds += 1;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    pageHolds -= 1;
  };
}

/**
 * Whether the operation and assembly pages skip a reload, so the Log
 * Completed dialog stays mounted to save its tags. A log that finishes the
 * job's last operation completes the job, and the reload's floor rule would
 * send the operator away before the tags are saved. Close opens the next page
 * instead. The tag save changes nothing those pages show. While a dialog holds
 * the page, a reload no action caused (a realtime change) is skipped too.
 * Only a reload that stays on the page is skipped: a navigation to another
 * URL (Back to another operation) always loads, or the page would show the
 * old operation under the new URL.
 */
export function keepsPageForPartialIdTags({
  formAction,
  actionResult,
  currentUrl,
  nextUrl
}: Pick<
  ShouldRevalidateFunctionArgs,
  "formAction" | "actionResult" | "currentUrl" | "nextUrl"
>): boolean {
  if (
    currentUrl.pathname !== nextUrl.pathname ||
    currentUrl.search !== nextUrl.search
  ) {
    return false;
  }
  if (formAction === undefined) return pageHolds > 0;
  if (formAction === path.to.partialIdTagsNew) return true;
  if (formAction !== path.to.complete) return false;
  const result = readCompletion(actionResult);
  return result.status === "logged" && result.redirectTo !== null;
}

/**
 * Whether Log Completed may close now. With tags on, not while the log is in
 * flight or its tags are saving: the dialog stays mounted when hidden, so the
 * log's answer would save and print tags no one sees, and a log that finished
 * the operation would leave the page stale. Without tags, it closes as it
 * always has.
 */
export function mayCloseLogDialog({
  tagsOn,
  logInFlight,
  tagsSaving
}: {
  tagsOn: boolean;
  logInFlight: boolean;
  tagsSaving: boolean;
}): boolean {
  return !tagsOn || (!logInFlight && !tagsSaving);
}
