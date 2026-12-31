// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DangerousGoodsClass } from "@carbon/utils/dangerous-goods";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { DangerousGoodsState } from "~/modules/items/items.models";

// The names of the classes and divisions, as the UN Model Regulations give
// them. The class number itself is never translated; a select shows
// "3 Flammable liquids".
const CLASS_NAMES: Record<DangerousGoodsClass, MessageDescriptor> = {
  "1.1": msg`Explosives with a mass explosion hazard`,
  "1.2": msg`Explosives with a projection hazard`,
  "1.3": msg`Explosives with a fire hazard`,
  "1.4": msg`Explosives with no significant hazard`,
  "1.5": msg`Very insensitive explosives with a mass explosion hazard`,
  "1.6": msg`Extremely insensitive articles`,
  "2.1": msg`Flammable gases`,
  "2.2": msg`Non-flammable, non-toxic gases`,
  "2.3": msg`Toxic gases`,
  "3": msg`Flammable liquids`,
  "4.1": msg`Flammable solids`,
  "4.2": msg`Substances liable to spontaneous combustion`,
  "4.3": msg`Substances that emit flammable gases in contact with water`,
  "5.1": msg`Oxidizing substances`,
  "5.2": msg`Organic peroxides`,
  "6.1": msg`Toxic substances`,
  "6.2": msg`Infectious substances`,
  "7": msg`Radioactive material`,
  "8": msg`Corrosive substances`,
  "9": msg`Miscellaneous dangerous substances and articles`
};

const STATE_TITLES: Record<DangerousGoodsState, MessageDescriptor> = {
  "Not Assessed": msg`Not Assessed`,
  "Not Dangerous Goods": msg`Not Dangerous Goods`,
  "Dangerous Goods": msg`Dangerous Goods`
};

const STATE_DESCRIPTIONS: Record<DangerousGoodsState, MessageDescriptor> = {
  "Not Assessed": msg`Nobody has classified this item yet.`,
  "Not Dangerous Goods": msg`Assessed. Not regulated for transport.`,
  "Dangerous Goods": msg`Regulated for transport. Prints on the packing slip.`
};

export function dangerousGoodsClassName(
  hazardClass: DangerousGoodsClass
): MessageDescriptor {
  return CLASS_NAMES[hazardClass];
}

export function dangerousGoodsStateTitle(
  state: DangerousGoodsState
): MessageDescriptor {
  return STATE_TITLES[state];
}

export function dangerousGoodsStateDescription(
  state: DangerousGoodsState
): MessageDescriptor {
  return STATE_DESCRIPTIONS[state];
}
