// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Text, View } from "@react-pdf/renderer";
import {
  type DocumentBlock,
  makeText,
  serviceJobEstimateTexts
} from "../../../template";
import { useTw } from "../tw";
import type { ServiceJobEstimateData } from "./types";

/** The estimate's total, under the Amount column. */
export function SummaryBlock({
  block,
  data
}: {
  block: DocumentBlock;
  data: ServiceJobEstimateData;
}) {
  const tw = useTw();
  const t = makeText(serviceJobEstimateTexts.summary, block, data.vars);
  if (!t.prints("totalValue")) return null;
  return (
    <View
      style={tw("flex flex-row py-3 px-[6px] font-bold text-sm text-gray-800")}
      wrap={false}
    >
      <Text style={tw("w-10/12 pr-4 text-right")}>{t("total")}</Text>
      <Text style={tw("w-2/12 text-right")}>{t("totalValue")}</Text>
    </View>
  );
}
