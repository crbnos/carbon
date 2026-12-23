// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Text, View } from "@react-pdf/renderer";
import type { ReactNode } from "react";
import {
  type DocumentBlock,
  makeText,
  serviceJobEstimateTexts
} from "../../../template";
import { useTextRows } from "../textRows";
import { useTw } from "../tw";
import type { ServiceJobEstimateData } from "./types";

/** The facts row: the customer and site, the unit, its warranty, the date. */
export function PartiesBlock({
  block,
  data
}: {
  block: DocumentBlock;
  data: ServiceJobEstimateData;
}) {
  const tw = useTw();
  const t = makeText(serviceJobEstimateTexts.parties, block, data.vars);
  const { row } = useTextRows(t);
  // A warranty the unit does not have prints the "None" text as its value.
  const warrantyRow = (
    label: "labor" | "parts",
    value: "laborValue" | "partsValue",
    token: "warranty.labor" | "warranty.parts"
  ) =>
    t.shows(label) ? (
      <Text>
        {[t(label), data.vars[token] ? t(value) : t("none")]
          .filter(Boolean)
          .join(" ")}
      </Text>
    ) : null;

  const fact = (heading: string, lines: ReactNode) => (
    <View style={tw("flex flex-col flex-1")}>
      <Text style={tw("font-bold text-gray-600 uppercase text-[8px] mb-1")}>
        {heading}
      </Text>
      {lines}
    </View>
  );

  return (
    <View style={tw("flex flex-row gap-6 mb-6 text-xs text-gray-800")}>
      {fact(
        t("customer"),
        <>
          {row("customerName")}
          {row("siteName")}
          {row("siteAddress")}
        </>
      )}
      {fact(
        t("unit"),
        <>
          {row("item")}
          {row("serial")}
        </>
      )}
      {fact(
        t("warranty"),
        <>
          {warrantyRow("labor", "laborValue", "warranty.labor")}
          {warrantyRow("parts", "partsValue", "warranty.parts")}
        </>
      )}
      {fact(t("date"), row("dateValue"))}
    </View>
  );
}
