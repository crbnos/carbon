// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Text, View } from "@react-pdf/renderer";
import {
  type DocumentBlock,
  makeText,
  productionRecordTexts
} from "../../../template";
import { useTw } from "../tw";
import type {
  ProductionRecordPdfData,
  ProductionRecordSignature
} from "./types";

export function SignOffBlock({
  block,
  data
}: {
  block: DocumentBlock;
  data: ProductionRecordPdfData;
}) {
  const tw = useTw();
  const t = makeText(productionRecordTexts.recordSignOff, block, data.vars);
  const signatures: {
    heading: string;
    signature: ProductionRecordSignature;
  }[] = [
    { heading: t("reviewedBy"), signature: data.signOff.reviewed },
    { heading: t("confirmedBy"), signature: data.signOff.confirmed }
  ];
  return (
    // Unbreakable: the sign-off never splits from its caption.
    <View
      wrap={false}
      style={tw("mt-8 flex flex-row gap-8 text-[9px] text-gray-800")}
    >
      {signatures.map(({ heading, signature }, index) => (
        <View key={index} style={tw("w-[240px]")}>
          <Text style={tw("mb-1 font-bold uppercase text-gray-600")}>
            {heading}
          </Text>
          <View style={tw("mb-1 h-[36px] border-b border-gray-400")} />
          <Text style={tw("text-[8px] text-gray-600")}>
            {[signature.name.trim(), signature.date]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </View>
      ))}
    </View>
  );
}
