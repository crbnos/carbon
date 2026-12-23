// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ReviewGroup, ReviewRow } from "./review-diff";

// What a commit did, told as a reader asks it: which operations traded
// numbers, what moved where and with what, what was linked, what text
// changed. It only regroups `reviewGroups`' rows; it decides nothing.

/** One kind of change, each with its own colour and word in the story. */
export type StoryKind =
  | "added"
  | "removed"
  | "swapped"
  | "moved"
  | "reordered"
  | "linked"
  | "unlinked"
  | "edited";

export type StoryItem = {
  /** The row's key: what an approver ticks. */
  key: string;
  kind: StoryKind;
  row: ReviewRow;
  /** The row it traded places with, for `swapped`. */
  partner: ReviewRow | null;
  /** Rows this change carried along: the tools and parts of a moved step. */
  carried: StoryItem[];
};

/** An operation in a change of order: its number before and after. */
export type OperationNumber = {
  key: string;
  name: string | null;
  from: string | null;
  to: string | null;
  /** Shifted by another operation's move, not moved by the user. */
  auto: boolean;
};

export type OrderChange =
  | { kind: "swapped"; a: OperationNumber; b: OperationNumber }
  /** One operation dragged to a new number; `shifted` made room for it. */
  | { kind: "moved"; operation: OperationNumber; shifted: OperationNumber[] }
  /** Operations renumbered by several moves at once. */
  | { kind: "renumbered"; shifted: OperationNumber[] };

export type StoryGroup = Omit<ReviewGroup, "rows"> & {
  /** The operation's number before, when it changed. */
  was: string | null;
  items: StoryItem[];
};

export type ChangeStory = {
  /** The order of operations: told once, above the operations. */
  order: OrderChange[];
  groups: StoryGroup[];
  /** Headline changes by kind; carried rows count with their cause. */
  counts: Record<StoryKind, number>;
};

const LINKS = new Set<ReviewRow["entity"]>([
  "toolStep",
  "materialStep",
  "materialUse"
]);

/** PURE. The one word a row's change is told by. */
export function storyKind(row: ReviewRow): StoryKind {
  const link = LINKS.has(row.entity);
  if (row.op === "delete") return link ? "unlinked" : "removed";
  if (row.op === "create") return link ? "linked" : "added";
  if (row.move) return "moved";
  if (row.reordered) return "reordered";
  return "edited";
}

const orderOf = (value: NonNullable<ReviewRow["move"]>["from"]) =>
  value.type === "operation" ? value.order : null;

const traded = (
  a: { from: unknown; to: unknown },
  b: { from: unknown; to: unknown }
) => a.from !== null && a.from === b.to && b.from === a.to;

/** PURE. The changes of a commit as statements, operation by operation. */
export function changeStory(groups: readonly ReviewGroup[]): ChangeStory {
  const numbers: OperationNumber[] = [];
  const was = new Map<string, string | null>();
  for (const group of groups)
    for (const row of group.rows) {
      if (row.entity !== "operation" || row.op !== "update" || !row.move)
        continue;
      const number = {
        key: row.key,
        name: row.name,
        from: orderOf(row.move.from),
        to: orderOf(row.move.to),
        auto: row.auto
      };
      numbers.push(number);
      was.set(row.key, number.from);
    }
  const order = orderChanges(numbers);

  const counts: Record<StoryKind, number> = {
    added: 0,
    removed: 0,
    swapped: 0,
    moved: 0,
    reordered: 0,
    linked: 0,
    unlinked: 0,
    edited: 0
  };
  for (const change of order)
    if (change.kind !== "renumbered") counts[change.kind]++;

  const story: StoryGroup[] = [];
  for (const { rows, ...group } of groups) {
    const items: StoryItem[] = [];
    for (const row of rows) {
      // An operation's new number is told in the order above.
      const own =
        row.entity === "operation" && row.op === "update" && row.move
          ? { ...row, move: null }
          : row;
      if (own !== row && own.fields.length === 0 && own.refusals.length === 0)
        continue;
      items.push({
        key: own.key,
        kind: storyKind(own),
        row: own,
        partner: null,
        carried: []
      });
    }
    const top = foldCarried(pairSwaps(items));
    for (const item of top) counts[item.kind]++;
    if (top.length === 0) continue;
    story.push({
      ...group,
      was: group.operation ? (was.get(group.operation) ?? null) : null,
      items: top
    });
  }
  return { order, groups: story, counts };
}

/**
 * PURE. How many changes a story tells: the sum of its counts by kind, so a
 * total beside the counts always agrees with them.
 */
export function storyChangeCount(story: Pick<ChangeStory, "counts">): number {
  return Object.values(story.counts).reduce((sum, n) => sum + n, 0);
}

function orderChanges(numbers: OperationNumber[]): OrderChange[] {
  if (numbers.length === 0) return [];
  if (numbers.length === 2 && traded(numbers[0]!, numbers[1]!)) {
    // The one the user moved first.
    const [a, b] = numbers.toSorted((x, y) => Number(x.auto) - Number(y.auto));
    return [{ kind: "swapped", a: a!, b: b! }];
  }
  const moved = numbers.filter((n) => !n.auto);
  const shifted = numbers
    .filter((n) => n.auto)
    .toSorted((x, y) => Number(x.from) - Number(y.from));
  if (moved.length === 1)
    return [{ kind: "moved", operation: moved[0]!, shifted }];
  return [
    ...moved.map((operation) => ({
      kind: "moved" as const,
      operation,
      shifted: []
    })),
    ...(shifted.length > 0 ? [{ kind: "renumbered" as const, shifted }] : [])
  ];
}

/** Two rows of one kind that traded places read as one swap. */
function pairSwaps(items: StoryItem[]): StoryItem[] {
  const out: StoryItem[] = [];
  const taken = new Set<StoryItem>();
  for (const item of items) {
    if (taken.has(item)) continue;
    const at = item.row.position;
    const partner =
      item.kind === "reordered" && at
        ? items.find(
            (other) =>
              other !== item &&
              !taken.has(other) &&
              other.kind === "reordered" &&
              other.row.entity === item.row.entity &&
              other.row.position !== null &&
              traded(at, other.row.position)
          )
        : undefined;
    if (partner) {
      taken.add(partner);
      out.push({ ...item, kind: "swapped", partner: partner.row });
    } else out.push(item);
  }
  return out;
}

/** A row carried by a step's move goes under that step, when the step is told here too. */
function foldCarried(items: StoryItem[]): StoryItem[] {
  const byKey = new Map(items.map((item) => [item.key, item]));
  const top: StoryItem[] = [];
  for (const item of items) {
    const cause = item.row.causedBy ? byKey.get(item.row.causedBy) : undefined;
    if (cause && cause !== item) cause.carried.push(item);
    else top.push(item);
  }
  return top;
}

/**
 * PURE. Shifted operations as one range ("Op 1–3 are now Op 2–4") when they
 * are consecutive numbers that all moved by the same step; null otherwise.
 */
export function shiftRange(
  shifted: readonly OperationNumber[]
): { from: [string, string]; to: [string, string] } | null {
  if (shifted.length < 2) return null;
  const pairs = shifted.map((n) => [Number(n.from), Number(n.to)] as const);
  if (pairs.some(([a, b]) => !Number.isInteger(a) || !Number.isInteger(b)))
    return null;
  const step = pairs[0]![1] - pairs[0]![0];
  for (let i = 1; i < pairs.length; i++) {
    if (pairs[i]![0] !== pairs[i - 1]![0] + 1) return null;
    if (pairs[i]![1] - pairs[i]![0] !== step) return null;
  }
  const first = shifted[0]!;
  const last = shifted.at(-1)!;
  return {
    from: [first.from!, last.from!],
    to: [first.to!, last.to!]
  };
}
