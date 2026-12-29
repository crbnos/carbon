// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type GateLevel,
  higherLevel,
  LEVELS,
  type Level,
  levelReaches
} from "./levels";
import { PAGES, type PageId } from "./registry";
import type { PageGate } from "./resolve";

type RegistryPage = (typeof PAGES)[number];

/** The gate levels up to `Max`, in `LEVELS` order. */
type LevelsUpTo<
  Max extends Level,
  Rest extends readonly Level[] = typeof LEVELS,
  Held extends Level = never
> = Rest extends readonly [
  infer Next extends Level,
  ...infer After extends readonly Level[]
]
  ? Next extends Max
    ? Exclude<Held | Next, "None">
    : LevelsUpTo<Max, After, Held | Next>
  : Exclude<Held, "None">;

/** One page's gates: `{ View: { "sales.quotes": "View" }, … }`, up to its `maxLevel`. */
type PageGates<Id extends PageId> = {
  readonly [L in LevelsUpTo<Extract<RegistryPage, { id: Id }>["maxLevel"]>]: {
    readonly [K in Id]: L;
  };
};

type ModuleOf<Id> = Id extends `${infer M}.${string}` ? M : Id;
type PageName<Id> = Id extends `${string}.${infer P}` ? P : never;

/** Every gate of the registry, as `Permissions.<Module>.<Page>.<Level>`. */
export type PermissionsTree = {
  readonly [M in ModuleOf<PageId> as Capitalize<M>]: M extends PageId
    ? PageGates<M>
    : {
        readonly [
          Id in Extract<PageId, `${M}.${string}`> as Capitalize<PageName<Id>>
        ]: PageGates<Id>;
      };
};

/** The pages a gate's type names; none for a `PageGate` typed wide. */
type NamedPages<G> = PageId extends keyof G ? never : keyof G;

/** A page two of the gates name. */
type Repeated<G extends readonly unknown[], Seen = never> = G extends readonly [
  infer Head,
  ...infer Rest
]
  ? (NamedPages<Head> & Seen) | Repeated<Rest, Seen | NamedPages<Head>>
  : never;

/** `all`'s gates, or an error naming the page they repeat. */
type NoRepeat<G extends readonly unknown[]> = [Repeated<G>] extends [never]
  ? unknown
  : { readonly [K in keyof G]: `${Repeated<G> & string} is named twice` };

type Intersected<U> = (U extends unknown ? (u: U) => void : never) extends (
  i: infer I
) => void
  ? I
  : never;

/** Every page of every gate, at its level. */
type AllOf<G extends readonly PageGate[]> = {
  readonly [K in keyof Intersected<G[number]>]: Intersected<G[number]>[K];
};

/**
 * Every gate at once: `Permissions.all(Permissions.Sales.Returns.Edit,
 * Permissions.Quality.Issues.Create)` needs both. A page two gates name is
 * refused by the types; a gate typed wide (`postingGate`) is checked at run
 * time only, where the page keeps the higher level.
 */
function all<const G extends readonly PageGate[]>(
  ...gates: G & NoRepeat<G>
): AllOf<G> {
  const merged: Partial<Record<PageId, GateLevel>> = {};
  for (const gate of gates) {
    for (const [page, level] of Object.entries(gate) as [PageId, GateLevel][]) {
      const held = merged[page];
      merged[page] = held ? (higherLevel(held, level) as GateLevel) : level;
    }
  }
  return Object.freeze(merged) as AllOf<G>;
}

/**
 * Any one of the gates: `Permissions.some(Permissions.Sales.Quotes.View,
 * Permissions.Invoicing.SalesInvoices.View)` passes with either. A gate in it
 * may be an `all`; a `some` in a `some` or an `all` is refused by the types.
 */
function some<const G extends readonly PageGate[]>(...gates: G): Readonly<G> {
  return Object.freeze([...gates]) as unknown as Readonly<G>;
}

function capitalize(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function buildPermissions(): PermissionsTree {
  const tree: Record<string, Record<string, unknown>> = {};
  for (const page of PAGES) {
    const levels = Object.freeze(
      Object.fromEntries(
        LEVELS.filter(
          (level): level is GateLevel =>
            level !== "None" && levelReaches(page.maxLevel, level)
        ).map((level) => [level, Object.freeze({ [page.id]: level })])
      )
    );
    const dot = page.id.indexOf(".");
    if (dot === -1) {
      tree[capitalize(page.id)] = levels;
      continue;
    }
    const module = capitalize(page.id.slice(0, dot));
    tree[module] ??= {};
    tree[module][capitalize(page.id.slice(dot + 1))] = levels;
  }
  for (const module of Object.values(tree)) Object.freeze(module);
  // The tree is built from the same PAGES the type reads; the unit test
  // proves the two agree for every page and level.
  return tree as unknown as PermissionsTree;
}

/**
 * The one way to name a gate: `Permissions.Sales.Quotes.Edit` is
 * `{ "sales.quotes": "Edit" }`. A page offers the levels up to its `maxLevel`.
 * Several pages, all held: `Permissions.all(...)`; any one: `Permissions.some(...)`.
 * Frozen, every level of it.
 */
export const Permissions: PermissionsTree & {
  readonly all: typeof all;
  readonly some: typeof some;
} = Object.freeze({ ...buildPermissions(), all, some });
