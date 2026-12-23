// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import { Badge, Checkbox, cn } from "@carbon/react";
import { SCALE_FORMAT } from "@carbon/utils/format";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { type ReactNode, useCallback, useMemo } from "react";
import type { IconType } from "react-icons";
import {
  LuArrowLeftRight,
  LuArrowRight,
  LuArrowUpDown,
  LuLink,
  LuMinus,
  LuPencil,
  LuPlus,
  LuUnlink
} from "react-icons/lu";
import type { MethodRoot } from "~/modules/items/items.models";
import type { MethodLabels } from "~/modules/items/items.utils";
import type {
  getProcessesList,
  getWorkCentersList
} from "~/modules/resources/resources.service";
import { path } from "~/utils/path";
import {
  type ChangeStory,
  changeStory,
  type OperationNumber,
  type OrderChange,
  type StoryGroup,
  type StoryItem,
  type StoryKind,
  shiftRange
} from "./change-story";
import type {
  ReviewField,
  ReviewGroup,
  ReviewPlace,
  ReviewRow,
  ReviewValue
} from "./review-diff";
import type { WordPart } from "./word-diff";

/** Ticked rows of a review, for an approver who approves some of a request. */
export type RowSelection = {
  keys: ReadonlySet<string>;
  onToggle: (key: string) => void;
};

/** When the "after" side lands: on save, on approval, if approved, or already (History). */
export type StoryMode = "save" | "approve" | "submit" | "history";

const namesOf = (
  rows: readonly { id: string | null; name: string | null }[] | null | undefined
): Record<string, string> =>
  Object.fromEntries(
    (rows ?? []).flatMap((r) => (r.id && r.name ? [[r.id, r.name]] : []))
  );

/**
 * `labels` with the company's work centers and processes behind them: a
 * value picked in the editor is not always named in the method's labels, and
 * a review shows a name, never "Attached", for one it can read.
 */
export function useReviewLabels(labels: MethodLabels): MethodLabels {
  const workCenters = useLoaderQuery<
    Awaited<ReturnType<typeof getWorkCentersList>>
  >(path.to.api.workCenters);
  const processes = useLoaderQuery<
    Awaited<ReturnType<typeof getProcessesList>>
  >(path.to.api.processes);
  const workCenterRows = workCenters.data?.data;
  const processRows = processes.data?.data;
  return useMemo(
    () =>
      !workCenterRows && !processRows
        ? labels
        : {
            ...labels,
            workCenters: { ...namesOf(workCenterRows), ...labels.workCenters },
            processes: { ...namesOf(processRows), ...labels.processes }
          },
    [labels, workCenterRows, processRows]
  );
}

/** Formats one review value (names, numbers with their unit, Yes/No) for the review and the history. */
export function useValueText() {
  const { t } = useLingui();
  const number = useNumberFormatter(SCALE_FORMAT);
  // Stable, so a memo of review groups that names values with it holds.
  return useCallback(
    (value: ReviewValue): string => {
      switch (value.type) {
        case "empty":
          return "—";
        case "text":
          return value.text;
        case "number": {
          const amount = number.format(value.value);
          return value.unit ? `${amount} ${value.unit}` : amount;
        }
        case "boolean":
          return value.value ? t`Yes` : t`No`;
        case "operation": {
          const order = value.order;
          return order === null ? t`Whole method` : t`Op ${order}`;
        }
        case "count":
          return t`${plural(value.value, { one: "# entry", other: "# entries" })}`;
        case "sequence":
          return value.together
            ? t`At the same time as the one before`
            : t`After the one before`;
        case "attached":
          return t`Attached`;
        case "limit": {
          if (value.value === null)
            return value.side === "above" ? t`Above maximum` : t`Below minimum`;
          const amount = number.format(value.value);
          const limit = value.unit ? `${amount} ${value.unit}` : amount;
          return value.side === "above" ? t`Above ${limit}` : t`Below ${limit}`;
        }
      }
    },
    [t, number]
  );
}

type KindLook = {
  variant: "green" | "red" | "purple" | "blue" | "orange" | "yellow";
  icon: IconType;
};

/** One colour and icon per kind, the same on every surface. */
const KIND: Record<StoryKind, KindLook> = {
  added: { variant: "green", icon: LuPlus },
  removed: { variant: "red", icon: LuMinus },
  swapped: { variant: "purple", icon: LuArrowLeftRight },
  moved: { variant: "blue", icon: LuArrowRight },
  reordered: { variant: "blue", icon: LuArrowUpDown },
  linked: { variant: "green", icon: LuLink },
  unlinked: { variant: "orange", icon: LuUnlink },
  edited: { variant: "yellow", icon: LuPencil }
};

const KIND_ORDER: StoryKind[] = [
  "added",
  "removed",
  "swapped",
  "moved",
  "reordered",
  "linked",
  "unlinked",
  "edited"
];

function KindWord({ kind }: { kind: StoryKind }) {
  switch (kind) {
    case "added":
      return <Trans>Added</Trans>;
    case "removed":
      return <Trans>Removed</Trans>;
    case "swapped":
      return <Trans>Swapped</Trans>;
    case "moved":
      return <Trans>Moved</Trans>;
    case "reordered":
      return <Trans>Reordered</Trans>;
    case "linked":
      return <Trans>Linked</Trans>;
    case "unlinked":
      return <Trans>Unlinked</Trans>;
    case "edited":
      return <Trans>Edited</Trans>;
  }
}

function KindBadge({ kind }: { kind: StoryKind }) {
  const { variant, icon: Icon } = KIND[kind];
  return (
    <Badge variant={variant} className="shrink-0 gap-1">
      <Icon aria-hidden className="size-3" />
      <KindWord kind={kind} />
    </Badge>
  );
}

function KindCountWords({ kind, count }: { kind: StoryKind; count: number }) {
  switch (kind) {
    case "added":
      return <Plural value={count} one="# added" other="# added" />;
    case "removed":
      return <Plural value={count} one="# removed" other="# removed" />;
    case "swapped":
      return <Plural value={count} one="# swapped" other="# swapped" />;
    case "moved":
      return <Plural value={count} one="# moved" other="# moved" />;
    case "reordered":
      return <Plural value={count} one="# reordered" other="# reordered" />;
    case "linked":
      return <Plural value={count} one="# linked" other="# linked" />;
    case "unlinked":
      return <Plural value={count} one="# unlinked" other="# unlinked" />;
    case "edited":
      return <Plural value={count} one="# edited" other="# edited" />;
  }
}

function KindCount({ kind, count }: { kind: StoryKind; count: number }) {
  const { variant, icon: Icon } = KIND[kind];
  return (
    <Badge variant={variant} className="gap-1">
      <Icon aria-hidden className="size-3" />
      <KindCountWords kind={kind} count={count} />
    </Badge>
  );
}

/**
 * What a commit changes, told change by change: the order of operations
 * first, then each operation's changes with a colour per kind, text as a word
 * diff, and the rows a moved step carried under it. The review before a save,
 * an approver's review and History all show it the same way.
 */
export function ChangeStoryView({
  groups,
  rootType,
  selection
}: {
  groups: readonly ReviewGroup[];
  rootType: MethodRoot["type"];
  /** With it, each change the user can pick has a tick box. */
  selection?: RowSelection;
}) {
  const story = useMemo(() => changeStory(groups), [groups]);
  return (
    <div className="flex w-full flex-col gap-4">
      <StorySummary story={story} />
      {story.order.length > 0 && (
        <OrderSection order={story.order} selection={selection} />
      )}
      {story.groups.map((group) => (
        <GroupSection
          key={group.operation ?? "method"}
          group={group}
          rootType={rootType}
          selection={selection}
        />
      ))}
    </div>
  );
}

function StorySummary({ story }: { story: ChangeStory }) {
  const kinds = KIND_ORDER.filter((kind) => story.counts[kind] > 0);
  if (kinds.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {kinds.map((kind) => (
        <KindCount key={kind} kind={kind} count={story.counts[kind]} />
      ))}
    </div>
  );
}

function OpChip({ order }: { order: string | null }) {
  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded border border-border bg-background px-1.5 font-mono text-xs whitespace-nowrap">
      {order === null ? <Trans>Whole method</Trans> : <Trans>Op {order}</Trans>}
    </span>
  );
}

/** An operation's number change: Op 2 → Op 1 · Weld. */
function Renumber({
  number,
  strong
}: {
  number: OperationNumber;
  strong?: boolean;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <OpChip order={number.from} />
      <LuArrowRight
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground"
      />
      <OpChip order={number.to} />
      {number.name && (
        <span className={cn("min-w-0 truncate", strong && "font-medium")}>
          {number.name}
        </span>
      )}
    </span>
  );
}

function SelectBox({
  keys,
  selection
}: {
  keys: readonly string[];
  selection?: RowSelection;
}) {
  const { t } = useLingui();
  if (!selection || keys.length === 0) return null;
  const checked = keys.every((key) => selection.keys.has(key));
  return (
    <Checkbox
      aria-label={t`Approve this change`}
      isChecked={checked}
      onCheckedChange={() => {
        for (const key of keys)
          if (selection.keys.has(key) === checked) selection.onToggle(key);
      }}
    />
  );
}

function OrderSection({
  order,
  selection
}: {
  order: readonly OrderChange[];
  selection?: RowSelection;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">
        <Trans>Order of operations</Trans>
      </h3>
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {order.map((change) => (
          <li
            key={
              change.kind === "swapped"
                ? change.a.key
                : change.kind === "moved"
                  ? change.operation.key
                  : "renumbered"
            }
            className="flex flex-col gap-1.5 px-3 py-2 text-sm"
          >
            <OrderChangeLine change={change} selection={selection} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function OrderChangeLine({
  change,
  selection
}: {
  change: OrderChange;
  selection?: RowSelection;
}) {
  const explicit = (numbers: OperationNumber[]) =>
    numbers.filter((n) => !n.auto).map((n) => n.key);
  if (change.kind === "swapped") {
    const aFrom = change.a.from ?? "—";
    const bFrom = change.b.from ?? "—";
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <SelectBox
            keys={explicit([change.a, change.b])}
            selection={selection}
          />
          <KindBadge kind="swapped" />
          <span className="font-medium">
            <Trans>
              Op {aFrom} and Op {bFrom} trade numbers
            </Trans>
          </span>
        </div>
        <div className="flex flex-col gap-1 pl-1">
          <Renumber number={change.a} strong />
          <Renumber number={change.b} strong />
        </div>
      </>
    );
  }
  if (change.kind === "moved") {
    const from = change.operation.from ?? "—";
    const to = change.operation.to ?? "—";
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <SelectBox
            keys={explicit([change.operation])}
            selection={selection}
          />
          <KindBadge kind="moved" />
          <span className="font-medium">
            <Trans>
              Op {from} becomes Op {to}
            </Trans>
          </span>
        </div>
        <div className="pl-1">
          <Renumber number={change.operation} strong />
        </div>
        <Shifted shifted={change.shifted} />
      </>
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <KindBadge kind="reordered" />
        <span className="font-medium">
          <Trans>Renumbered to make room</Trans>
        </span>
      </div>
      <Shifted shifted={change.shifted} />
    </>
  );
}

/** The operations that made room for a moved one. */
function Shifted({ shifted }: { shifted: readonly OperationNumber[] }) {
  if (shifted.length === 0) return null;
  const range = shiftRange(shifted);
  if (range) {
    const [fromFirst, fromLast] = range.from;
    const [toFirst, toLast] = range.to;
    return (
      <p className="pl-1 text-xs text-muted-foreground">
        <Trans>
          To make room, Op {fromFirst}–{fromLast} are now Op {toFirst}–{toLast}.
        </Trans>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1 pl-1 text-xs text-muted-foreground">
      <span>
        <Trans>To make room:</Trans>
      </span>
      {shifted.map((number) => (
        <Renumber key={number.key} number={number} />
      ))}
    </div>
  );
}

/** A correction's own group, or one of its operations. */
function CorrectionHeading({
  correction,
  order,
  name
}: {
  correction: NonNullable<StoryGroup["correction"]>;
  order: StoryGroup["order"];
  name: StoryGroup["name"];
}) {
  const number = correction.number ?? "";
  return (
    <>
      <span className="inline-flex h-5 shrink-0 items-center rounded border border-border bg-background px-1.5 font-mono text-xs whitespace-nowrap">
        {order === null ? (
          <Trans>C{number}</Trans>
        ) : (
          <Trans>
            C{number} · Op {order}
          </Trans>
        )}
      </span>
      <span className="min-w-0 truncate">
        {order === null ? name : (name ?? correction.name)}
      </span>
    </>
  );
}

function OperationHeading({
  order,
  name,
  was
}: {
  order: NonNullable<StoryGroup["order"]>;
  name: StoryGroup["name"];
  was: StoryGroup["was"];
}) {
  return (
    <>
      <OpChip order={order} />
      <span className="min-w-0 truncate">{name}</span>
      {was !== null && (
        <span className="shrink-0 text-xs font-normal text-muted-foreground">
          <Trans>was Op {was}</Trans>
        </span>
      )}
    </>
  );
}

function GroupHeading({
  group,
  rootType
}: {
  group: StoryGroup;
  rootType: MethodRoot["type"];
}) {
  const { order, name, was, correction } = group;
  if (correction)
    return (
      <CorrectionHeading correction={correction} order={order} name={name} />
    );
  if (order !== null)
    return <OperationHeading order={order} name={name} was={was} />;
  if (group.operation)
    return <Trans>An operation no longer on the method</Trans>;
  return rootType === "make" ? (
    <Trans>Materials for the whole method</Trans>
  ) : (
    <Trans>Materials and other changes</Trans>
  );
}

function GroupSection({
  group,
  rootType,
  selection
}: {
  group: StoryGroup;
  rootType: MethodRoot["type"];
  selection?: RowSelection;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex min-w-0 items-center gap-2 text-sm font-medium">
        <GroupHeading group={group} rootType={rootType} />
      </h3>
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {group.items.map((item) => (
          <li key={item.key}>
            <ItemView item={item} selection={selection} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ItemView({
  item,
  selection,
  nested
}: {
  item: StoryItem;
  selection?: RowSelection;
  nested?: boolean;
}) {
  const { row } = item;
  const refused = row.refusals.length > 0;
  // A row the server made follows the row that caused it: it has no tick box.
  const keys = row.auto
    ? []
    : [
        row.key,
        ...(item.partner && !item.partner.auto ? [item.partner.key] : [])
      ];
  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 text-sm",
        nested ? "py-1.5" : "px-3 py-2",
        refused && "border-l-2 border-l-red-500 bg-red-500/5"
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <SelectBox keys={keys} selection={selection} />
        <KindBadge kind={item.kind} />
        <Headline item={item} />
        {row.auto && !nested && (
          <span className="text-xs text-muted-foreground">
            <Trans>Follows another change</Trans>
          </span>
        )}
      </div>
      {row.refusals.map((refusal) => (
        <p
          key={`${refusal.code}:${refusal.key}`}
          className="text-sm text-red-600 dark:text-red-400"
        >
          {refusal.message}
        </p>
      ))}
      {row.fields.length > 0 && (
        <FieldList fields={row.fields} creating={row.op === "create"} />
      )}
      {item.carried.length > 0 && (
        <div className="ml-2 flex flex-col border-l-2 border-border pl-3">
          <span className="text-xs text-muted-foreground">
            <Trans>Carried along with this step</Trans>
          </span>
          {item.carried.map((child) => (
            <ItemView
              key={child.key}
              item={child}
              selection={selection}
              nested
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** What the row is: "Step 3 · Fit blisk", "Tool T-0000032 · Caliper". */
function RowTitle({ row }: { row: ReviewRow }) {
  const name = row.name ?? "—";
  const step = row.step ?? "—";
  switch (row.entity) {
    case "operation":
      return <Trans>Operation · {name}</Trans>;
    case "step":
      return (
        <Trans>
          Step {step} · {name}
        </Trans>
      );
    case "tool":
      return <Trans>Tool {name}</Trans>;
    case "material":
      return <Trans>Part {name}</Trans>;
    case "parameter":
      return <Trans>Parameter · {name}</Trans>;
    case "slide":
      return <Trans>Slide · {name}</Trans>;
    case "toolStep":
      return <Trans>Tool {name}</Trans>;
    case "materialStep":
      return <Trans>Part {name}</Trans>;
    case "materialUse":
      return <Trans>Point of use {name}</Trans>;
    case "correction":
      return <Trans>Correction · {name}</Trans>;
    case "correctionTrigger":
      return <Trans>Result · {name}</Trans>;
  }
}

/** The change in one line: the row, then what happened to it. */
function Headline({ item }: { item: StoryItem }) {
  const { row } = item;
  const title = (
    <span
      className={cn(
        "min-w-0 font-medium",
        item.kind === "removed" && "text-muted-foreground line-through"
      )}
    >
      <RowTitle row={row} />
    </span>
  );
  const what = (() => {
    switch (item.kind) {
      case "moved": {
        const move = row.move!;
        return (
          <span className="flex flex-wrap items-center gap-1.5">
            <Trans>
              from <OpChip order={opOrder(move.from)} /> to{" "}
              <OpChip order={opOrder(move.to)} />
            </Trans>
          </span>
        );
      }
      case "swapped":
        return item.partner ? (
          <span>
            <Trans>
              and <RowTitle row={item.partner} /> swapped places
            </Trans>
          </span>
        ) : null;
      case "reordered":
        return <Placed row={row} />;
      case "linked": {
        const step = row.step ?? "—";
        const stepName = row.stepName ?? "—";
        return (
          <span>
            <Trans>
              now used in step {step} · {stepName}
            </Trans>
          </span>
        );
      }
      case "unlinked": {
        const step = row.step ?? "—";
        const stepName = row.stepName ?? "—";
        return (
          <span>
            <Trans>
              no longer used in step {step} · {stepName}
            </Trans>
          </span>
        );
      }
      default:
        return null;
    }
  })();
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
      {title}
      {what && <span className="text-muted-foreground">{what}</span>}
    </span>
  );
}

const opOrder = (value: ReviewValue) =>
  value.type === "operation" ? value.order : null;

/** Where a reordered row went among its siblings. */
function Placed({ row }: { row: ReviewRow }) {
  const at = row.position;
  if (!at) return <Trans>to a new place</Trans>;
  const from = at.from;
  const to = at.to;
  const above = at.above;
  const numbered = row.entity === "step" && from !== null && to !== null;
  return (
    <span>
      {numbered && (
        <>
          <Trans>
            from step {from} to step {to}
          </Trans>{" "}
        </>
      )}
      {above !== null ? (
        <Trans>now above {above}</Trans>
      ) : to !== null ? (
        <Trans>now last</Trans>
      ) : null}
    </span>
  );
}

function FieldList({
  fields,
  creating
}: {
  fields: readonly ReviewField[];
  creating: boolean;
}) {
  const { i18n } = useLingui();
  const valueText = useValueText();
  return (
    <dl className="grid grid-cols-[minmax(7rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-1">
      {fields.map((field) => (
        <div key={field.field} className="contents">
          <dt className="text-muted-foreground">{i18n._(field.label)}</dt>
          <dd className="min-w-0">
            {field.diff ? (
              <WordDiff parts={field.diff} />
            ) : creating ? (
              <span className="break-words">{valueText(field.after)}</span>
            ) : (
              <BeforeAfter
                before={valueText(field.before)}
                after={valueText(field.after)}
              />
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function BeforeAfter({ before, after }: { before: string; after: string }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      <Removed>{before}</Removed>
      <LuArrowRight
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground"
      />
      <Added>{after}</Added>
    </span>
  );
}

function Removed({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  return (
    <del
      title={t`Before`}
      className="rounded-sm bg-red-500/10 px-0.5 text-red-700 decoration-red-700/60 dark:text-red-400"
    >
      {children}
    </del>
  );
}

function Added({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  return (
    <ins
      title={t`After`}
      className="rounded-sm bg-emerald-500/10 px-0.5 text-emerald-700 no-underline dark:text-emerald-400"
    >
      {children}
    </ins>
  );
}

/** Each part with a key from its own text; a repeat counts up, so no two share one. */
function keyedParts(parts: readonly WordPart[]) {
  const seen = new Map<string, number>();
  return parts.map((part) => {
    const content = `${part.kind}:${part.text}`;
    const nth = seen.get(content) ?? 0;
    seen.set(content, nth + 1);
    return { key: `${content}:${nth}`, part };
  });
}

/** Text with the words struck out and the words written marked in place. */
function WordDiff({ parts }: { parts: readonly WordPart[] }) {
  return (
    <p className="max-h-48 overflow-auto rounded-md border border-border bg-muted/30 px-2 py-1.5 leading-relaxed break-words whitespace-pre-wrap">
      {keyedParts(parts).map(({ key, part }) =>
        part.kind === "same" ? (
          <span key={key}>{part.text}</span>
        ) : part.kind === "removed" ? (
          <Removed key={key}>{part.text}</Removed>
        ) : (
          <Added key={key}>{part.text}</Added>
        )
      )}
    </p>
  );
}

/** Where a row sits, in words: "Op 4 · Step 1 of 3, above Photo". */
export function usePlaceText() {
  const { t } = useLingui();
  return (place: ReviewPlace | null) => {
    if (!place) return t`Not in the method`;
    const where = place.step
      ? t`Under ${place.step}`
      : place.operation
        ? t`Op ${place.operation}`
        : t`Whole method`;
    const at = t`${place.at} of ${place.of}`;
    const above = place.above ? t`above ${place.above}` : t`last`;
    return `${where} · ${at}, ${above}`;
  };
}
