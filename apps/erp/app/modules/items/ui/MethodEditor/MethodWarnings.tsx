// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import {
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import { Link } from "react-router";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
import type { getWorkCentersList } from "~/modules/resources/resources.service";
import { itemType } from "~/modules/shared/shared.models";
import type { ItemType } from "~/modules/shared/types";
import { path } from "~/utils/path";
import { flowInputOf } from "./flow-input";
import {
  type MethodWarning,
  type MethodWarningCode,
  methodWarnings,
  type WorkCenterProcesses
} from "./method-warnings";
import { useSelection } from "./selection";
import {
  useLabels,
  useMethodEditor,
  useMethodEditorStore
} from "./state/hooks";
import {
  correctionNumbers,
  operationLabel,
  operationLabels,
  partsOffOperation,
  type RowKey,
  rowValues
} from "./state/model";

const NO_WORK_CENTERS: WorkCenterProcesses = new Map();

/**
 * The processes each active work center runs: the Work center picker's own
 * read, so the page asks once. Empty until it arrives.
 */
export function useWorkCenterProcesses(): WorkCenterProcesses {
  const workCenters = useLoaderQuery<
    Awaited<ReturnType<typeof getWorkCentersList>>
  >(path.to.api.workCenters);
  const rows = workCenters.data?.data;
  return useMemo(
    () =>
      rows
        ? new Map<string, readonly string[]>(
            rows.map((wc) => [wc.id ?? "", wc.processes ?? []])
          )
        : NO_WORK_CENTERS,
    [rows]
  );
}

/** The method's warnings, again after each change to the model. */
export function useMethodWarnings(): MethodWarning[] {
  const model = useMethodEditor((s) => s.model);
  const saved = useMethodEditor((s) => s.head);
  // The store's labels, not the head's: they hold items picked since the load.
  const labels = useLabels();
  // The model changes in place: `version` reads it again when it does.
  const version = useMethodEditor((s) => s.version);
  const workCenters = useWorkCenterProcesses();
  return useMemo(() => {
    const head = { ...saved, labels };
    return methodWarnings(model, head, flowInputOf(model, head), workCenters);
    // oxlint-disable-next-line react/exhaustive-deps -- version marks an in-place change of model
  }, [model, saved, labels, version, workCenters]);
}

/** The warnings on one row, for its mark. */
export function useRowWarnings(key: RowKey): MethodWarning[] {
  const all = useMethodWarnings();
  return useMemo(() => all.filter((w) => w.target === key), [all, key]);
}

export function useWarningText(): (
  code: MethodWarningCode,
  count?: number
) => string {
  const { t } = useLingui();
  return (code, count = 1) => {
    switch (code) {
      case "unreachable-correction":
        return t`No step result leads to this correction.`;
      case "unlimited-reinspect":
        return t`This correction re-inspects with no attempt limit.`;
      case "correction-no-operations":
        return t`This correction continues with no operations, so it has nothing to run.`;
      case "unlimited-return":
        return t`This correction goes back to an earlier operation with no attempt limit.`;
      case "no-return-target":
        return t`The operation this correction goes back to is no longer in the routing.`;
      case "return-target-not-earlier":
        return t`The operation this correction goes back to does not come before the operation that leads to it.`;
      case "no-work-center":
        return t`This operation has no work center.`;
      case "no-supplier-process":
        return t`This operation has no supplier process.`;
      case "part-no-operation":
        return t`No operation issues this part.`;
      case "no-continuing-result":
        return t`No result of this step continues the routing.`;
      case "kit-part-listed-twice":
        return t`A part on this operation is also in a kit on this method, so the job issues it twice.`;
      case "trigger-step-off":
        return t`A rework path is triggered by an invisible step.`;
      case "return-target-off":
        return t`A rework path goes back to an invisible operation.`;
      case "kit-parts-unplaced":
        return count === 1
          ? t`1 kit part is not placed at any step.`
          : t`${count} kit parts are not placed at any step.`;
      case "part-at-no-step":
        return t`Other parts on this operation are used at steps, but no step uses this one.`;
      case "part-off-operation":
        return t`A step on another operation uses this part. The method cannot be saved until the part is on that operation.`;
      case "kit-empty":
        return t`This kit has no parts: its item has no Active method.`;
      case "made-part-no-method":
        return t`This part is made in the job, but it has no method of its own.`;
      case "measurement-no-limits":
        return t`This measurement has no lowest or highest allowed value.`;
      case "list-no-options":
        return t`This list step has no options to choose from.`;
      case "inspection-no-result":
        return t`This inspection step has no result to record.`;
      case "mentions-missing-part":
        return count === 1
          ? t`The instruction names a part that is not on this method.`
          : t`The instruction names ${count} parts that are not on this method.`;
      case "work-center-not-process":
        return t`This operation's work center does not run its process.`;
      case "inspection-operation-steps":
        return count === 1
          ? t`The shop floor runs an Inspection operation's inspection plan, not its steps: this step is not shown, and its results start no correction. Make it a Process or Assembly operation to run the step.`
          : t`The shop floor runs an Inspection operation's inspection plan, not its steps: these ${count} steps are not shown, and their results start no correction. Make it a Process or Assembly operation to run them.`;
      case "inspection-operation-no-plan":
        return t`This Inspection operation has no inspection plan, so the shop floor records only an overall pass or fail.`;
    }
  };
}

/** A row's warnings as one amber mark, with their text on hover. */
export function RowWarningMark({ rowKey }: { rowKey: RowKey }) {
  const { t } = useLingui();
  const warnings = useRowWarnings(rowKey);
  const textOf = useWarningText();
  if (warnings.length === 0) return null;
  const blocks = warnings.some((w) => w.blocks);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={t`Warnings`}
          className={cn(
            "inline-flex shrink-0 items-center gap-1 self-center",
            blocks ? "text-red-600" : "text-amber-600"
          )}
        >
          <LuTriangleAlert className="size-3.5 shrink-0" />
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        <ul className="flex flex-col gap-1">
          {warnings.map((w) => (
            <li key={w.code}>{textOf(w.code, w.count)}</li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The method's warnings, behind one button on every view: grouped by the
 * operation they are on, each one selects its row, and a part off its step's
 * operation moves there in one click.
 */
export function MethodWarningsButton({
  isDisabled = false
}: {
  /** The method is read only: no quick fix. */
  isDisabled?: boolean;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const warnings = useMethodWarnings();
  const textOf = useWarningText();
  const labels = useLabels();
  const model = useMethodEditor((s) => s.model);
  const head = useMethodEditor((s) => s.head);
  const root = useMethodEditor((s) => s.root);
  const place = useMethodEditor((s) => s.place);
  const { select } = useSelection();
  const [open, setOpen] = useState(false);
  if (warnings.length === 0) return null;

  const opLabels = operationLabels(model);
  const numbers = correctionNumbers(model);
  const blocks = warnings.some((w) => w.blocks);
  /** A correction's warnings, and its own rows', go under "Corrections". */
  const CORRECTIONS = "corrections";
  const groupOf = (w: MethodWarning): RowKey | typeof CORRECTIONS | null =>
    w.target.startsWith("correction:") ||
    (w.operation && model.rows.get(w.operation)?.level)
      ? CORRECTIONS
      : w.operation;
  const groups = new Map<RowKey | typeof CORRECTIONS | null, MethodWarning[]>();
  for (const w of warnings) {
    const group = groupOf(w);
    const list = groups.get(group) ?? [];
    list.push(w);
    groups.set(group, list);
  }
  const ordered = [...groups.entries()].sort(([a], [b]) => {
    const order = [...opLabels.keys()];
    const rank = (k: RowKey | typeof CORRECTIONS | null) =>
      k === CORRECTIONS
        ? Number.MAX_SAFE_INTEGER
        : k
          ? order.indexOf(k)
          : Infinity;
    return rank(a) - rank(b);
  });
  const off = partsOffOperation(model);

  /** "C1 · " before a row of a correction's own. */
  const levelPrefix = (key: RowKey) => {
    const level = model.rows.get(key)?.level;
    return level ? `C${numbers.get(level) ?? ""} · ` : "";
  };
  const nameOf = (target: string): string => {
    const key = target as RowKey;
    const row = model.rows.get(key);
    if (!row) return target.startsWith("correction:") ? t`Correction` : "";
    const v = rowValues(row, model.edits.get(key));
    switch (row.entity) {
      case "correction": {
        const number = numbers.get(key) ?? "";
        const name = String(v.name ?? "");
        return t`C${number} · ${name}`;
      }
      case "material":
        return (
          labels.items[String(v.itemId)]?.readableIdWithRevision ?? t`Part`
        );
      case "step":
        return `${levelPrefix(key)}${String(v.name ?? "")}`;
      case "operation": {
        const label = operationLabel(model, key);
        return `${levelPrefix(key)}${t`Op ${label}`}`;
      }
      default:
        return "";
    }
  };

  /**
   * A made part's or a kit's own records, opened in a new tab so the method
   * stays as it is: its item, and its method when it has one.
   */
  const linksOf = (target: string) => {
    const key = target as RowKey;
    const row = model.rows.get(key);
    if (row?.entity !== "material") return null;
    const v = rowValues(row, model.edits.get(key));
    const itemId = typeof v.itemId === "string" ? v.itemId : "";
    const type = (itemType as readonly string[]).includes(String(v.itemType))
      ? (v.itemType as ItemType)
      : null;
    const methodId =
      (typeof v.materialMakeMethodId === "string" && v.materialMakeMethodId) ||
      (row.id ? head.childMethods[row.id] : undefined) ||
      null;
    return {
      part: itemId && type ? getLinkToItemDetails(type, itemId) : null,
      method: methodId ? path.to.method(root.type, methodId) : null
    };
  };
  const LINK =
    "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-muted";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "ml-auto inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium hover:bg-accent",
            blocks
              ? "border-red-600/40 text-red-600"
              : "border-border text-amber-600"
          )}
        >
          <LuTriangleAlert className="size-4" />
          <Plural value={warnings.length} one="# warning" other="# warnings" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-[min(32rem,70vh)] w-[min(26rem,90vw)] overflow-auto border-border p-0"
      >
        {ordered.map(([operation, list]) => (
          <section
            key={operation ?? ""}
            className="border-b border-border last:border-b-0"
          >
            <h3 className="px-3 pt-2.5 pb-1 text-xs font-medium text-muted-foreground">
              {operation === CORRECTIONS ? (
                <Trans>Corrections</Trans>
              ) : operation ? (
                <Trans>Op {opLabels.get(operation) ?? ""}</Trans>
              ) : (
                <Trans>No operation</Trans>
              )}
            </h3>
            <ul className="pb-1.5">
              {list.map((w) => {
                const move = off.get(w.target as RowKey);
                const canSelect = model.rows.has(w.target as RowKey);
                const links =
                  w.code === "made-part-no-method" || w.code === "kit-empty"
                    ? linksOf(w.target)
                    : null;
                return (
                  <li
                    key={`${w.code}:${w.target}`}
                    className="flex items-start gap-2 px-3 py-1.5 text-sm hover:bg-accent/50"
                  >
                    <LuTriangleAlert
                      aria-hidden
                      className={cn(
                        "mt-0.5 size-3.5 shrink-0",
                        w.blocks ? "text-red-600" : "text-amber-600"
                      )}
                    />
                    <button
                      type="button"
                      disabled={!canSelect}
                      onClick={() => {
                        select([w.target as RowKey]);
                        setOpen(false);
                      }}
                      className="flex min-w-0 flex-1 flex-col items-start text-left disabled:cursor-default"
                    >
                      <span className="max-w-full truncate font-medium">
                        {nameOf(w.target)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {textOf(w.code, w.count)}
                      </span>
                    </button>
                    {w.code === "work-center-not-process" && (
                      <button
                        type="button"
                        disabled={isDisabled}
                        onClick={() =>
                          store.getState().setFields(w.target as RowKey, {
                            workCenterId: null
                          })
                        }
                        className="shrink-0 rounded px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-muted disabled:opacity-50"
                      >
                        <Trans>Clear work center</Trans>
                      </button>
                    )}
                    {links?.part && (
                      <Link
                        to={links.part}
                        target="_blank"
                        rel="noreferrer"
                        className={LINK}
                      >
                        <Trans>Open part</Trans>
                      </Link>
                    )}
                    {links?.method && (
                      <Link
                        to={links.method}
                        target="_blank"
                        rel="noreferrer"
                        className={LINK}
                      >
                        <Trans>Open method</Trans>
                      </Link>
                    )}
                    {move && (
                      <button
                        type="button"
                        onClick={() =>
                          place(w.target as RowKey, {
                            to: move.operation,
                            step: move.step,
                            from: move.step,
                            after: false
                          })
                        }
                        className="shrink-0 rounded px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-muted"
                      >
                        <Trans>
                          Move to Op {opLabels.get(move.operation) ?? ""}
                        </Trans>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </PopoverContent>
    </Popover>
  );
}
