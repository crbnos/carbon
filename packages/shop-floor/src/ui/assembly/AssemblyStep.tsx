// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Button,
  ClientOnly,
  generateHTML,
  ShortcutKey
} from "@carbon/react";
import { documentHasImages } from "@carbon/utils/tiptap";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { forwardRef, type ReactNode } from "react";
import { LuCheck, LuCircleDot, LuListChecks, LuUndo2 } from "react-icons/lu";
import { MentionLinks, type RenderMention } from "../MentionLinks";

/** A TipTap document's text, mention labels included, on one line. */
function richTextToPlainText(doc: unknown): string {
  if (typeof doc === "string") return doc;
  if (!doc || typeof doc !== "object") return "";
  const parts: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (typeof node.text === "string") parts.push(node.text);
    else if (node.type === "mention" && node.attrs?.label)
      parts.push(node.attrs.label);
    if (Array.isArray(node.content)) node.content.forEach(walk);
  };
  walk(doc);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** The step's description as HTML; empty for none, `{}` or a document of only "{}". */
function descriptionHtml(description: unknown): string {
  const doc = description as
    | Parameters<typeof generateHTML>[0]
    | null
    | undefined;
  const text = richTextToPlainText(doc);
  const has = (text.length > 0 && text !== "{}") || documentHasImages(doc);
  return doc && has ? generateHTML(doc) : "";
}

/**
 * The step on screen: its number, its state and type, the value recorded for
 * this unit, its name and its description, then what the host adds
 * (`children`). With no step, says so.
 */
export function AssemblyCurrentStep({
  step,
  number,
  done,
  bad,
  value,
  renderMention,
  children
}: {
  step: {
    name?: string | null;
    type?: string | null;
    description?: unknown;
  } | null;
  /** 1-based. */
  number: number;
  done: boolean;
  /** Recorded out of spec. */
  bad: boolean;
  /** The value recorded for this unit, as the operator reads it. */
  value?: string | null;
  /** The card a part mention in the description opens. Mentions are plain text without it. */
  renderMention?: RenderMention;
  /** Below the description: a result step's results. */
  children?: ReactNode;
}) {
  const { t } = useLingui();
  // What the step asks of the operator, not its field type. A plain task
  // needs no label: its Record button says it.
  const stepActionLabels: Record<string, string | undefined> = {
    Value: t`Enter a value`,
    Measurement: t`Measure`,
    Checkbox: t`Check off`,
    Timestamp: t`Record the time`,
    Person: t`Sign off`,
    List: t`Choose one`,
    File: t`Attach a file`,
    Inspection: t`Inspect`
  };
  const actionLabel = step ? stepActionLabels[step.type ?? "Task"] : undefined;
  return (
    <div className="flex shrink-0 flex-col gap-3 p-6">
      {step ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-full bg-foreground text-xs font-bold text-background">
              {number}
            </span>
            {done &&
              (bad ? (
                <Badge variant="red">
                  <Trans>Out of spec</Trans>
                </Badge>
              ) : (
                <Badge variant="green">
                  <Trans>Done</Trans>
                </Badge>
              ))}
            {actionLabel ? (
              <Badge variant="secondary" className="normal-case">
                {actionLabel}
              </Badge>
            ) : null}
            {/* Here the value has room to wrap: a touch screen has no hover to reveal a truncated one. */}
            {value ? (
              <Badge
                variant={bad ? "red" : "green"}
                className="min-w-0 max-w-full whitespace-normal break-words rounded-[0.75rem] normal-case tabular-nums"
              >
                {value}
              </Badge>
            ) : null}
          </div>
          <p className="text-lg font-medium leading-relaxed">
            {step.name ?? t`Step ${number}`}
          </p>
          {/* generateHTML renders nothing on the server, so this renders in the browser only. */}
          <ClientOnly>
            {() => {
              const html = descriptionHtml(step.description);
              return html ? (
                <MentionLinks
                  html={html}
                  renderMention={renderMention}
                  className="prose prose-sm max-w-[72ch] text-sm text-foreground dark:prose-invert [&_img]:max-h-[calc(var(--op-vh,1vh)*65)] [&_img]:w-full [&_img]:rounded-lg [&_img]:object-contain"
                />
              ) : null;
            }}
          </ClientOnly>
          {children}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          <Trans>No steps defined for this operation.</Trans>
        </p>
      )}
    </div>
  );
}

/**
 * Under the parts: the step's primary action (`children`) and Skip. While
 * tracked parts of the step wait for a scan, a line says how many.
 */
export const AssemblyStepActions = forwardRef<
  HTMLDivElement,
  {
    /** Tracked parts of the step still to scan for this unit; shown while the step is open. */
    pendingScans: number;
    /** The step's primary action; nothing with no step. */
    children?: ReactNode;
    isLastStep: boolean;
    onSkip: () => void;
  }
>(function AssemblyStepActions(
  { pendingScans, children, isLastStep, onSkip },
  primaryRef
) {
  return (
    <div className="flex w-full shrink-0 flex-col gap-2 border-t border-border p-3">
      {pendingScans > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-foreground">
          <LuCircleDot className="size-3.5 shrink-0 text-amber-500" />
          <Plural
            value={pendingScans}
            one="Scan # part to complete this step"
            other="Scan # parts to complete this step"
          />
        </p>
      )}
      {/* A container: the shortcut keys show only when the row has room for them. */}
      <div className="@container flex w-full items-stretch gap-2">
        {children ? (
          // Space/Enter on the primary action is the step shortcut's own key.
          <div ref={primaryRef} className="min-w-0 flex-1">
            {children}
          </div>
        ) : null}
        <Button
          variant="outline"
          size="lg"
          className="shrink-0 px-4"
          isDisabled={isLastStep}
          onClick={onSkip}
          aria-keyshortcuts="ArrowRight"
        >
          <Trans>Skip</Trans>
          <ShortcutKey
            aria-hidden
            shortcut="arrowright"
            variant="medium"
            className="hidden op-md:@min-[17rem]:flex"
          />
        </Button>
      </div>
    </div>
  );
});

/** A recorded step: Recorded (a value) or Completed (a task), and Undo for whoever recorded it. */
export function AssemblyStepDone({
  recordedValue,
  canUndo,
  busy,
  onUndo,
  onResults
}: {
  /** The step recorded a value, not only done. */
  recordedValue: boolean;
  canUndo: boolean;
  busy?: boolean;
  onUndo: () => void;
  /**
   * A result step: opens its results, so a decided unit's stay readable
   * (which position failed, and why) before it is fired again.
   */
  onResults?: () => void;
}) {
  const { t } = useLingui();
  return (
    <div className="flex h-full items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
      <LuCheck className="size-4 shrink-0 text-emerald-500" />
      <span className="min-w-0 flex-1 truncate text-sm text-emerald-600 dark:text-emerald-400">
        {recordedValue ? t`Recorded` : t`Completed`}
      </span>
      {onResults && (
        <Button
          variant="ghost"
          size="sm"
          isIcon
          aria-label={t`Results`}
          title={t`Results`}
          onClick={onResults}
        >
          <LuListChecks className="size-3.5 text-muted-foreground" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        isIcon
        aria-label={t`Undo`}
        isLoading={busy}
        isDisabled={!canUndo}
        title={
          canUndo ? t`Undo` : t`Only the operator who recorded this can undo it`
        }
        onClick={onUndo}
      >
        <LuUndo2 className="size-3.5 text-muted-foreground" />
      </Button>
    </div>
  );
}

/** An open step's action: Mark done for a task, Record for a step that takes a value. */
export function AssemblyStepPrimary({
  task,
  busy,
  disabled,
  onClick
}: {
  task: boolean;
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant="primary"
      size="lg"
      leftIcon={<LuCheck />}
      isLoading={busy}
      isDisabled={disabled}
      className="w-full px-4"
      onClick={onClick}
      aria-keyshortcuts="Enter Space"
    >
      {task ? <Trans>Mark done</Trans> : <Trans>Record</Trans>}
      <ShortcutKey
        aria-hidden
        shortcut="enter"
        variant="medium"
        className="hidden op-md:@min-[17rem]:flex"
      />
    </Button>
  );
}
