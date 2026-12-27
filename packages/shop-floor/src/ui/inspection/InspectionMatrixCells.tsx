// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MeasurementFeatureSpec } from "@carbon/database/inspection-verdict";
import {
  measurementDeviation,
  valuateMeasurement
} from "@carbon/database/inspection-verdict";
import { cn } from "@carbon/react";
import {
  formatReading,
  parseMeasurementToken
} from "@carbon/utils/inspection-entry";
import { useId, useState } from "react";
import { LuCheck, LuX } from "react-icons/lu";
import { FAIL_TONE, PASS_TONE } from "./PassFail";

// Only a failure is coloured: a passing reading is ordinary data, so the few
// out-of-tolerance cells are what the operator's eye finds.
function verdictFill(status: string | undefined) {
  return status === "Failed"
    ? "bg-red-500/10 font-semibold text-red-700 dark:text-red-400"
    : "bg-transparent text-foreground hover:bg-muted/40 focus:bg-background";
}

// The text typed over a cell's saved value. It holds only while that value is
// the one it was typed over: a new saved value (a save response, a reload)
// shows instead.
function useReadingDraft(
  value: number | null,
  onCommit: (value: string) => void
) {
  const persisted = value == null ? "" : formatReading(value);
  const [edit, setEdit] = useState<{
    text: string;
    over: number | null;
  } | null>(null);
  const draft =
    edit !== null && Object.is(edit.over, value) ? edit.text : persisted;
  const isDirty = draft.trim() !== persisted;
  const draftValue = parseMeasurementToken(draft);

  const commit = () => {
    if (!isDirty) return;
    // A draft that is not a number is dropped too: the saved value comes
    // back rather than being sent.
    setEdit(null);
    if (draft.trim() === "") onCommit("");
    else if (draftValue !== null) onCommit(formatReading(draftValue));
  };

  return {
    draft,
    setDraft: (text: string) => setEdit({ text, over: value }),
    isDirty,
    draftValue,
    commit
  };
}

// While typing, the draft's own verdict; a draft that does not parse yet
// shows no verdict. A saved value shows its stored status.
function readingVerdict({
  isDirty,
  status,
  spec,
  draftValue,
  value
}: {
  isDirty: boolean;
  status: string | undefined;
  spec: MeasurementFeatureSpec | null;
  draftValue: number | null;
  value: number | null;
}) {
  const typedStatus =
    draftValue !== null && spec
      ? valuateMeasurement(spec, draftValue)
      : undefined;
  const shownStatus = isDirty ? typedStatus : status;
  const shownValue = isDirty ? draftValue : value;
  const deviation =
    shownStatus === "Failed" && spec
      ? measurementDeviation(spec, shownValue)
      : null;
  return { shownStatus, deviation };
}

type ReadingLabels = {
  aboveLabel: string;
  belowLabel: string;
  passLabel: string;
  failLabel: string;
};

// The verdict is otherwise only the cell's colour: say it as text too.
function readingStatusText(
  { shownStatus, deviation }: ReturnType<typeof readingVerdict>,
  { aboveLabel, belowLabel, passLabel, failLabel }: ReadingLabels
) {
  if (deviation) return deviation === "above" ? aboveLabel : belowLabel;
  if (shownStatus === "Failed") return failLabel;
  if (shownStatus === "Passed") return passLabel;
  return null;
}

/** A numeric characteristic's reading: a text input that saves on blur. */
export function NumericCell({
  ariaLabel,
  disabled,
  status,
  spec,
  value,
  onCommit,
  ...labels
}: {
  ariaLabel: string;
  disabled: boolean;
  status: string | undefined;
  spec: MeasurementFeatureSpec | null;
  value: number | null;
  onCommit: (value: string) => void;
} & ReadingLabels) {
  const statusId = useId();
  const { draft, setDraft, isDirty, draftValue, commit } = useReadingDraft(
    value,
    onCommit
  );
  const verdict = readingVerdict({ isDirty, status, spec, draftValue, value });
  const { shownStatus, deviation } = verdict;
  const statusText = readingStatusText(verdict, labels);

  return (
    <>
      <input
        aria-label={ariaLabel}
        aria-invalid={shownStatus === "Failed" || undefined}
        aria-describedby={statusText ? statusId : undefined}
        type="text"
        inputMode="decimal"
        disabled={disabled}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        // Spreadsheet entry: typing into a filled cell replaces its value.
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        className={cn(
          "block h-full min-h-12 w-full min-w-[104px] text-center text-base tabular-nums outline-none transition-colors focus:ring-2 focus:ring-inset focus:ring-ring disabled:cursor-not-allowed disabled:opacity-40",
          verdictFill(shownStatus),
          // Room for the ↑ / ↓ marker, so a long reading never runs under it.
          deviation && "pl-1 pr-5"
        )}
      />
      {deviation && (
        <span
          aria-hidden
          className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-sm font-semibold text-red-600 dark:text-red-400"
        >
          {deviation === "above" ? "↑" : "↓"}
        </span>
      )}
      {statusText ? (
        <span id={statusId} className="sr-only">
          {statusText}
        </span>
      ) : null}
    </>
  );
}

// A closed lot shows the recorded result as text, not as dead buttons.
function RecordedResult({
  status,
  passLabel,
  failLabel
}: {
  status: string | undefined;
  passLabel: string;
  failLabel: string;
}) {
  return (
    <div
      className={cn(
        "flex h-full min-h-12 items-center justify-center gap-1 text-sm",
        status === "Passed" && "text-emerald-600 dark:text-emerald-400",
        status === "Failed" &&
          "bg-red-500/10 font-semibold text-red-700 dark:text-red-400",
        status !== "Passed" && status !== "Failed" && "text-muted-foreground/50"
      )}
    >
      {status === "Passed" ? (
        <>
          <LuCheck className="size-4" aria-hidden />
          {passLabel}
        </>
      ) : status === "Failed" ? (
        <>
          <LuX className="size-4" aria-hidden />
          {failLabel}
        </>
      ) : (
        "—"
      )}
    </div>
  );
}

/** A go / no-go characteristic's result: a pass and a fail button. */
export function PassFailCell({
  label,
  disabled,
  status,
  passLabel,
  failLabel,
  onToggle
}: {
  label: string;
  disabled: boolean;
  status: string | undefined;
  passLabel: string;
  failLabel: string;
  onToggle: (passed: "true" | "false") => void;
}) {
  if (disabled) {
    return (
      <RecordedResult
        status={status}
        passLabel={passLabel}
        failLabel={failLabel}
      />
    );
  }
  return (
    <div
      role="group"
      aria-label={label}
      className="flex h-full min-h-12 items-stretch"
    >
      <button
        type="button"
        disabled={disabled}
        aria-label={passLabel}
        aria-pressed={status === "Passed"}
        data-verdict="true"
        onClick={() => onToggle("true")}
        className={cn(
          "flex flex-1 items-center justify-center border-r border-border transition-colors disabled:cursor-not-allowed disabled:opacity-40",
          status === "Passed"
            ? PASS_TONE
            : "text-muted-foreground hover:bg-accent"
        )}
      >
        <LuCheck className="size-5" />
      </button>
      <button
        type="button"
        disabled={disabled}
        aria-label={failLabel}
        aria-pressed={status === "Failed"}
        data-verdict="false"
        onClick={() => onToggle("false")}
        className={cn(
          "flex flex-1 items-center justify-center transition-colors disabled:cursor-not-allowed disabled:opacity-40",
          status === "Failed"
            ? FAIL_TONE
            : "text-muted-foreground hover:bg-accent"
        )}
      >
        <LuX className="size-5" />
      </button>
    </div>
  );
}
