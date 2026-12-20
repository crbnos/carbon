// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type GateLevel, LEVELS, type Level, levelReaches } from "./levels";
import { PAGES, type PageId } from "./registry";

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

function capitalize(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function buildPermissions(): PermissionsTree {
  const tree: Record<string, Record<string, unknown>> = {};
  for (const page of PAGES) {
    const levels = Object.fromEntries(
      LEVELS.filter(
        (level): level is GateLevel =>
          level !== "None" && levelReaches(page.maxLevel, level)
      ).map((level) => [level, Object.freeze({ [page.id]: level })])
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
  // The tree is built from the same PAGES the type reads; the unit test
  // proves the two agree for every page and level.
  return tree as unknown as PermissionsTree;
}

/**
 * The one way to name a gate: `Permissions.Sales.Quotes.Edit` is
 * `{ "sales.quotes": "Edit" }`. A page offers the levels up to its `maxLevel`.
 * Several pages, all held: spread them
 * (`{ ...Permissions.Sales.Returns.Edit, ...Permissions.Quality.Issues.Create }`).
 */
export const Permissions: PermissionsTree = buildPermissions();
