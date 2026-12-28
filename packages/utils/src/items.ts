// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

type Item = {
  id: string;
  readableIdWithRevision: string;
};

/** A parts per unit a line can store: a value of 1 or more. 0, NaN, a fraction
 *  below 1, null and undefined are no parts per unit. */
export function validPartsPerUnit(
  partsPerUnit: number | null | undefined
): number | undefined {
  return partsPerUnit !== null &&
    partsPerUnit !== undefined &&
    partsPerUnit >= 1
    ? partsPerUnit
    : undefined;
}

/**
 * The quantity and parts per unit a material line stores. With parts per unit
 * (how many parts one unit of the material makes, such as 72 from one sheet),
 * the quantity is 1 / partsPerUnit, unrounded, so count × quantity stays whole
 * (numeric-precision.md); without it, the line keeps the quantity it was given. A value below 1 (0, NaN, a fraction) is no
 * parts per unit. Its SQL twin is the trigger `util.set_quantity_from_parts_per_unit`,
 * which gives a writer that bypasses this function the same quantity.
 */
export function partsPerUnitQuantity(line: {
  quantity: number;
  partsPerUnit?: number | null;
}): { quantity: number; partsPerUnit: number | undefined } {
  const partsPerUnit = validPartsPerUnit(line.partsPerUnit);
  return {
    quantity: partsPerUnit === undefined ? line.quantity : 1 / partsPerUnit,
    partsPerUnit
  };
}

/**
 * Whether a revision is an item's initial one: "0", blank or none. A material
 * size is a revision, so an initial revision is a material with no size.
 */
export const isInitialRevision = (
  revision?: string | null
): revision is "0" | "" | null | undefined => !revision || revision === "0";

/** `readableId.revision`, or the bare readableId for the initial revision. */
export const getReadableIdWithRevision = (
  readableId: string,
  revision?: string | null
) => {
  if (!isInitialRevision(revision)) {
    return `${readableId}.${revision}`;
  }

  return readableId;
};

/**
 * Get the readable ID for an item given its ID
 * @param items - Array of items from useItems hook
 * @param itemId - The item ID to look up
 * @returns The readable ID with revision, or undefined if not found
 */
export function getItemReadableId(
  items: Item[],
  itemId?: string | null
): string | undefined {
  if (!itemId) return undefined;
  // Indexed loop — `.find` allocates a closure per call. Hot path: list
  // rendering looks up readable ids per row.
  const len = items.length;
  for (let i = 0; i < len; i++) {
    const item = items[i]!;
    if (item.id === itemId) return item.readableIdWithRevision;
  }
  return undefined;
}

/**
 * The secondary text shown with an item's readable id — its name, or a line's
 * description — or undefined when it only repeats the readable id. A service's
 * readable id IS its name, and a part's name is sometimes typed the same as its
 * number; showing both reads as a stutter. Compares the text, not the item
 * type, so an edited line description still shows.
 */
export function distinctItemText(
  primary: string | null | undefined,
  secondary: string | null | undefined
): string | undefined {
  const text = secondary?.trim();
  if (!text) return undefined;
  return text === primary?.trim() ? undefined : secondary!;
}

/**
 * Get an item by its ID
 * @param items - Array of items from useItems hook
 * @param itemId - The item ID to look up
 * @returns The item, or undefined if not found
 */
export function getItemById<T extends Item>(
  items: T[],
  itemId: string
): T | undefined {
  const len = items.length;
  for (let i = 0; i < len; i++) {
    const item = items[i]!;
    if (item.id === itemId) return item;
  }
  return undefined;
}

// Build a separator-joined string from a fixed-arity record without
// allocating an intermediate `[…].filter().join()` array — saves two array
// allocations and a closure per call. Falsy parts (undefined, "") are
// dropped to match the prior `.filter((p) => !!p)` behaviour.
function joinTruthy(parts: (string | undefined)[], sep: string): string {
  let out = "";
  const len = parts.length;
  for (let i = 0; i < len; i++) {
    const part = parts[i];
    if (!part) continue;
    out = out.length === 0 ? part : out + sep + part;
  }
  return out;
}

export function getMaterialDescription(material: {
  materialType?: string;
  substance?: string;
  grade?: string;
  shape?: string;
  dimensions?: string;
  finish?: string;
}) {
  return joinTruthy(
    [
      material.grade,
      material.substance,
      material.materialType,
      material.shape,
      material.dimensions,
      material.finish
    ],
    " "
  );
}

export function getMaterialId(material: {
  materialTypeCode?: string;
  substanceCode?: string;
  grade?: string;
  shapeCode?: string;
  dimensions?: string;
  finish?: string;
}) {
  return joinTruthy(
    [
      material.grade,
      material.substanceCode,
      material.materialTypeCode,
      material.shapeCode,
      material.dimensions,
      material.finish
    ],
    "-"
  );
}

/**
 * The text a part link in a work instruction shows: the part number, then the
 * name, or the number alone when the name adds nothing. The `@` menu and the
 * `@[part number]` text both label a link with it.
 */
export function partLinkLabel(item: {
  name: string | null;
  readableIdWithRevision: string;
}): string {
  const name = distinctItemText(item.readableIdWithRevision, item.name);
  return name
    ? `${item.readableIdWithRevision} · ${name}`
    : item.readableIdWithRevision;
}

type RefItem = {
  id: string;
  name: string | null;
  readableId: string;
  readableIdWithRevision: string;
};

/**
 * Matches part numbers to items: a number with its revision (`ST-050.B`)
 * names that revision, a bare number the one revision it has. A bare number
 * with several revisions is ambiguous rather than guessed, and so is a number
 * several items share (a part and a tool of one number): its options are the
 * distinct numbers, one when they all read alike. Each match is labelled as
 * the editor's `@` labels a part.
 */
export function resolveItemRefs(refs: string[], items: RefItem[]) {
  const found = new Map<string, { id: string; label: string }>();
  const unknown: string[] = [];
  const ambiguous: { ref: string; options: string[] }[] = [];
  const byRevision = Map.groupBy(items, (item) => item.readableIdWithRevision);
  const byNumber = Map.groupBy(items, (item) => item.readableId);
  for (const ref of refs) {
    const matches = byRevision.get(ref) ?? byNumber.get(ref) ?? [];
    if (matches.length === 1) {
      const item = matches[0]!;
      found.set(ref, { id: item.id, label: partLinkLabel(item) });
    } else if (matches.length === 0) {
      unknown.push(ref);
    } else {
      ambiguous.push({
        ref,
        options: [
          ...new Set(matches.map((item) => item.readableIdWithRevision))
        ].sort()
      });
    }
  }
  return { found, unknown, ambiguous };
}
