// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * A lifecycle as data: the states a status column can hold and the moves
 * between them. Every write to a lifecycle column reads its allowed
 * from-states here, so the rule lives in one place that people, the UI and
 * agents can read. See `.claude/rules/lifecycle.md`.
 */

/** Named groups of states, such as `locked` or `open`. */
type Sets<S extends string, K extends string> = {
  readonly [name in K]: readonly S[];
};

/**
 * The declaration of one lifecycle column. `K` names its sets:
 * `defineMachine<SalesOrderStatus, "locked" | "open">`.
 */
export type MachineSpec<S extends string, K extends string = never> = {
  /** The table and column the machine governs. */
  table: string;
  column: string;
  /** Every value of the column's enum, in display order. */
  states: readonly S[];
  /** States a new row may be inserted in. */
  initial: readonly S[];
  /**
   * The moves a write may make: for each state, the states it may move to.
   * Staying in the same state is always allowed and is not listed.
   */
  moves: { readonly [From in S]: readonly S[] };
  /** A plain name for one row, used in refusal messages ("sales order"). */
  noun: string;
} & ([K] extends [never]
  ? { sets?: Sets<S, K> }
  : {
      /**
       * Named groups of states the code asks about ("may this be edited?").
       * Each replaces a hand-written list.
       */
      sets: Sets<S, K>;
    });

/** A declared lifecycle, with the questions every writer and reader asks. */
export type Machine<S extends string, K extends string = never> = Omit<
  MachineSpec<S, K>,
  "sets"
> & {
  sets: Sets<S, K>;
  /** Whether a row in `from` may move to `to`. */
  can(from: S, to: S): boolean;
  /** The states a row in `from` may move to, `from` itself left out. */
  next(from: S): readonly S[];
  /**
   * The states a row may be in for a write to `to` to be allowed, `to`
   * itself included. Use it as the write's predicate:
   * `.in("status", machine.from(to))`.
   *
   * An operation that may start from fewer states names them in `among`:
   * `.in("status", machine.from("Confirmed", ["Draft"]))`. It throws when one
   * of them cannot move to `to`, so the operation and the machine cannot drift.
   */
  from(to: S, among?: readonly S[]): readonly S[];
  /** Whether `state` belongs to the named set. A missing status belongs to none. */
  is(set: K, state: string | null | undefined): state is S;
  /** The sentence a refused write returns, naming where the row can go. */
  refusal(current: S | null, to: S): string;
};

/**
 * A write the machine refused, thrown with `refusal(current, to)` as its
 * message. `status` 422: the caller can fix it, so `toServerFnError` reports a
 * rule refusal with the sentence, not a server failure.
 */
export class MoveRefusedError extends Error {
  readonly status = 422;

  constructor(message: string) {
    super(message);
    this.name = "MoveRefusedError";
  }
}

/** Declares a lifecycle. It throws when the declaration names a state that is not in `states`. */
export function defineMachine<S extends string, K extends string = never>(
  spec: MachineSpec<S, K>
): Machine<S, K> {
  const sets = (spec.sets ?? {}) as Sets<S, K>;
  const known = new Set<string>(spec.states);
  const unknown = [
    ...spec.initial,
    ...Object.keys(spec.moves),
    ...Object.values<readonly S[]>(spec.moves).flat(),
    ...Object.values<readonly S[]>(sets).flat()
  ].filter((state) => !known.has(state));
  if (unknown.length > 0) {
    throw new Error(
      `${spec.table}.${spec.column}: ${[...new Set(unknown)].join(", ")} is not a state of this column`
    );
  }

  const next = (from: S): readonly S[] =>
    (spec.moves[from] ?? []).filter((to) => to !== from);
  const can = (from: S, to: S) => from === to || next(from).includes(to);
  const fromStates = new Map<S, readonly S[]>(
    spec.states.map((to) => [to, spec.states.filter((from) => can(from, to))])
  );
  const list = (states: readonly string[]) =>
    states.length === 1
      ? states[0]
      : `${states.slice(0, -1).join(", ")} or ${states.at(-1)}`;

  return {
    ...spec,
    sets,
    can,
    next,
    from: (to, among) => {
      if (!among) return fromStates.get(to) ?? [];
      const refused = among.filter((from) => !can(from, to));
      if (refused.length > 0) {
        throw new Error(
          `${spec.table}.${spec.column}: ${list(refused)} cannot move to ${to}. Add the move to the machine, or leave it out of this operation.`
        );
      }
      return among;
    },
    is: (set, state): state is S =>
      state != null && (sets[set] as readonly string[]).includes(state),
    refusal: (current, to) => {
      if (current === null) {
        return `This ${spec.noun} cannot move to ${to} from the state it is in now.`;
      }
      const onward = next(current);
      const article = /^[AEIOU]/i.test(current) ? "An" : "A";
      return onward.length === 0
        ? `${article} ${current} ${spec.noun} is final: it cannot move to ${to}.`
        : `${article} ${current} ${spec.noun} cannot move to ${to}. It can move to ${list(onward)}.`;
    }
  };
}
