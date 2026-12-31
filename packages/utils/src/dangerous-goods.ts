// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The transport classification of a dangerous good, and the text a shipping
// document prints for it. 49 CFR 172.202, the UN Model Regulations 5.4.1.4 and
// IMDG 5.4.1.4 require the same elements in the same order, so one function
// builds the text and nobody types it.

/**
 * The classes and divisions. The same list is in the CHECK constraints of
 * `itemDangerousGoods` (hazardClass, subsidiaryHazards): change both together.
 */
export const dangerousGoodsClasses = [
  "1.1",
  "1.2",
  "1.3",
  "1.4",
  "1.5",
  "1.6",
  "2.1",
  "2.2",
  "2.3",
  "3",
  "4.1",
  "4.2",
  "4.3",
  "5.1",
  "5.2",
  "6.1",
  "6.2",
  "7",
  "8",
  "9"
] as const;
export type DangerousGoodsClass = (typeof dangerousGoodsClasses)[number];

export const dangerousGoodsPackingGroups = ["I", "II", "III"] as const;
export type DangerousGoodsPackingGroup =
  (typeof dangerousGoodsPackingGroups)[number];

/** Class 1 only. The alphabet has no I, M or O here. */
export const dangerousGoodsCompatibilityGroups = [
  "A",
  "B",
  "C",
  "D",
  "E",
  "F",
  "G",
  "H",
  "J",
  "K",
  "L",
  "N",
  "S"
] as const;
export type DangerousGoodsCompatibilityGroup =
  (typeof dangerousGoodsCompatibilityGroups)[number];

export const MAX_DANGEROUS_GOODS_SUBSIDIARY_HAZARDS = 3;
export const MAX_DANGEROUS_GOODS_NAME_LENGTH = 200;

/**
 * What a dangerous good is classified as. An item's row and a posted shipment
 * line's copy both have this shape.
 */
export type DangerousGoodsClassification = {
  unNumber: string;
  properShippingName: string;
  technicalName: string | null;
  hazardClass: string;
  compatibilityGroup: string | null;
  subsidiaryHazards: string[];
  packingGroup: string | null;
  limitedQuantity: boolean;
  marinePollutant: boolean;
};

/** A classification as a form or a caller sends it, before it is checked. */
export type DangerousGoodsDraft = {
  [K in keyof DangerousGoodsClassification]?:
    | DangerousGoodsClassification[K]
    | null;
};

export type DangerousGoodsProblem = {
  field: keyof DangerousGoodsClassification;
  message: string;
};

/** "un 1263" → "UN1263". The prefix is part of the number: NA1993 is not UN1993. */
export function normalizeUnNumber(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

/** UN, NA or ID, then four digits. Expects a normalized value. */
export function isUnNumber(value: string): boolean {
  return /^(UN|NA|ID)[0-9]{4}$/.test(value);
}

/** Explosives carry a compatibility group letter: 1.4S. */
export function requiresCompatibilityGroup(
  hazardClass: string | null | undefined
): boolean {
  return Boolean(hazardClass?.startsWith("1."));
}

/** Explosives, gases, infectious substances and radioactive material have no packing group. */
export function allowsPackingGroup(
  hazardClass: string | null | undefined
): boolean {
  if (!hazardClass) return true;
  return !(
    hazardClass.startsWith("1.") ||
    hazardClass.startsWith("2.") ||
    hazardClass === "6.2" ||
    hazardClass === "7"
  );
}

const isOneOf = (list: readonly string[], value: string) =>
  list.includes(value);

/**
 * Every rule a dangerous goods classification breaks, by field. Empty when it
 * can be saved. Expects `unNumber` normalized.
 */
export function dangerousGoodsProblems(
  draft: DangerousGoodsDraft
): DangerousGoodsProblem[] {
  const problems: DangerousGoodsProblem[] = [];
  const unNumber = draft.unNumber ?? "";
  const properShippingName = (draft.properShippingName ?? "").trim();
  const technicalName = (draft.technicalName ?? "").trim();
  const hazardClass = draft.hazardClass ?? "";
  const compatibilityGroup = draft.compatibilityGroup ?? "";
  const packingGroup = draft.packingGroup ?? "";
  const subsidiaryHazards = draft.subsidiaryHazards ?? [];

  if (!unNumber) {
    problems.push({ field: "unNumber", message: "UN number is required" });
  } else if (!isUnNumber(unNumber)) {
    problems.push({
      field: "unNumber",
      message: "Enter UN, NA or ID and 4 digits, for example UN1263"
    });
  }

  if (!properShippingName) {
    problems.push({
      field: "properShippingName",
      message: "Proper shipping name is required"
    });
  } else if (properShippingName.length > MAX_DANGEROUS_GOODS_NAME_LENGTH) {
    problems.push({
      field: "properShippingName",
      message: `Proper shipping name is at most ${MAX_DANGEROUS_GOODS_NAME_LENGTH} characters`
    });
  }

  if (technicalName.length > MAX_DANGEROUS_GOODS_NAME_LENGTH) {
    problems.push({
      field: "technicalName",
      message: `Technical name is at most ${MAX_DANGEROUS_GOODS_NAME_LENGTH} characters`
    });
  }

  if (!hazardClass) {
    problems.push({
      field: "hazardClass",
      message: "Class or division is required"
    });
  } else if (!isOneOf(dangerousGoodsClasses, hazardClass)) {
    problems.push({
      field: "hazardClass",
      message: "Select a class or division from the list"
    });
  }

  if (requiresCompatibilityGroup(hazardClass)) {
    if (!compatibilityGroup) {
      problems.push({
        field: "compatibilityGroup",
        message: "Class 1 needs a compatibility group"
      });
    }
  } else if (compatibilityGroup) {
    problems.push({
      field: "compatibilityGroup",
      message: "Only Class 1 has a compatibility group"
    });
  }
  if (
    compatibilityGroup &&
    !isOneOf(dangerousGoodsCompatibilityGroups, compatibilityGroup)
  ) {
    problems.push({
      field: "compatibilityGroup",
      message: "Select a compatibility group from the list"
    });
  }

  if (packingGroup) {
    if (!isOneOf(dangerousGoodsPackingGroups, packingGroup)) {
      problems.push({
        field: "packingGroup",
        message: "Packing group is I, II or III"
      });
    } else if (!allowsPackingGroup(hazardClass)) {
      problems.push({
        field: "packingGroup",
        message: `Class ${hazardClass} has no packing group`
      });
    }
  }

  if (subsidiaryHazards.length > MAX_DANGEROUS_GOODS_SUBSIDIARY_HAZARDS) {
    problems.push({
      field: "subsidiaryHazards",
      message: `At most ${MAX_DANGEROUS_GOODS_SUBSIDIARY_HAZARDS} subsidiary hazards`
    });
  } else if (
    subsidiaryHazards.some((value) => !isOneOf(dangerousGoodsClasses, value))
  ) {
    problems.push({
      field: "subsidiaryHazards",
      message: "Select subsidiary hazards from the list"
    });
  } else if (new Set(subsidiaryHazards).size !== subsidiaryHazards.length) {
    problems.push({
      field: "subsidiaryHazards",
      message: "A subsidiary hazard is listed twice"
    });
  } else if (hazardClass && subsidiaryHazards.includes(hazardClass)) {
    problems.push({
      field: "subsidiaryHazards",
      message: "A subsidiary hazard cannot repeat the class"
    });
  }

  return problems;
}

/**
 * A stored row as a classification: an item's row or a posted shipment line's
 * copy. Null when a required element is missing, which is how an item's
 * "assessed, not dangerous goods" row reads.
 */
export function toDangerousGoodsClassification(
  row: DangerousGoodsDraft | null | undefined
): DangerousGoodsClassification | null {
  if (!row?.unNumber || !row.properShippingName || !row.hazardClass) {
    return null;
  }
  return {
    unNumber: row.unNumber,
    properShippingName: row.properShippingName,
    technicalName: row.technicalName || null,
    hazardClass: row.hazardClass,
    compatibilityGroup: row.compatibilityGroup || null,
    subsidiaryHazards: row.subsidiaryHazards ?? [],
    packingGroup: row.packingGroup || null,
    limitedQuantity: row.limitedQuantity ?? false,
    marinePollutant: row.marinePollutant ?? false
  };
}

/**
 * The text a shipping document prints for a dangerous good:
 * `UN1263, Paint, 3, PG II`. The UN number, the proper shipping name (with
 * the technical name in parentheses), the class (with a Class 1 compatibility
 * group), the subsidiary hazards in parentheses, the packing group, then
 * "Limited Quantity" and "Marine Pollutant". The words are English in every
 * language: they are the regulations' own.
 *
 * Empty for no classification, and for one missing a required element.
 */
export function formatDangerousGoodsDescription(
  classification: DangerousGoodsDraft | null | undefined
): string {
  if (!classification) return "";
  const unNumber = (classification.unNumber ?? "").trim();
  const name = (classification.properShippingName ?? "").trim();
  const hazardClass = (classification.hazardClass ?? "").trim();
  if (!unNumber || !name || !hazardClass) return "";

  const technicalName = (classification.technicalName ?? "").trim();
  const subsidiaryHazards = classification.subsidiaryHazards ?? [];

  return [
    unNumber,
    technicalName ? `${name} (${technicalName})` : name,
    `${hazardClass}${classification.compatibilityGroup ?? ""}`,
    subsidiaryHazards.length > 0 ? `(${subsidiaryHazards.join(", ")})` : "",
    classification.packingGroup ? `PG ${classification.packingGroup}` : "",
    classification.limitedQuantity ? "Limited Quantity" : "",
    classification.marinePollutant ? "Marine Pollutant" : ""
  ]
    .filter((part) => part !== "")
    .join(", ");
}
