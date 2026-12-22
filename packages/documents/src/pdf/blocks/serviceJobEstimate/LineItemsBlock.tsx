// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { View } from "@react-pdf/renderer";
import {
  DEFAULT_LINE_ITEMS_OPTIONS,
  type LineItemsBlock as LineItemsBlockType,
  makeText,
  serviceJobEstimateTexts
} from "../../../template";
import { TextCell } from "../Cell";
import { columnWidths } from "../columns";
import { itemTextOverflowStyle } from "../itemText";
import { useTw } from "../tw";
import type { ServiceJobEstimateData } from "./types";
import { buildServiceJobEstimateLineVars } from "./vars";

/** The estimate lines: the work, its quantity, its price and its amount. */
export function LineItemsBlock({
  block,
  data
}: {
  block: LineItemsBlockType;
  data: ServiceJobEstimateData;
}) {
  const tw = useTw();
  const opts = { ...DEFAULT_LINE_ITEMS_OPTIONS, ...block.options };
  const overflow = itemTextOverflowStyle(opts);
  const t = makeText(serviceJobEstimateTexts.lineItems, block, data.vars);
  const w = columnWidths(
    [
      { key: "work", width: 50 },
      { key: "quantity", width: 100 / 6 },
      { key: "unitPrice", width: 100 / 6 },
      { key: "amount", width: 100 / 6 }
    ],
    t.shows,
    "work"
  );
  return (
    <View style={tw("text-xs text-gray-800")}>
      <View
        style={tw(
          "flex flex-row py-2 px-[6px] border-t border-b border-gray-300 font-bold uppercase text-[8px] text-gray-600"
        )}
      >
        <TextCell width={w.work} style={tw("pr-4")}>
          {t("work")}
        </TextCell>
        <TextCell width={w.quantity} style={tw("text-right pr-4")}>
          {t("quantity")}
        </TextCell>
        <TextCell width={w.unitPrice} style={tw("text-right pr-4")}>
          {t("unitPrice")}
        </TextCell>
        <TextCell width={w.amount} style={tw("text-right")}>
          {t("amount")}
        </TextCell>
      </View>

      {data.estimate.lines.map((line, index) => {
        const row = data.values.row(
          "line",
          line.id,
          buildServiceJobEstimateLineVars(line)
        );
        return (
          <View
            key={line.id ?? index}
            style={tw("flex flex-row py-2 px-[6px] border-b border-gray-200")}
            wrap={false}
          >
            <TextCell width={w.work} style={{ ...tw("pr-4"), ...overflow }}>
              {t("workCell", row)}
            </TextCell>
            <TextCell width={w.quantity} style={tw("text-right pr-4")}>
              {t(line.isLabor ? "laborQuantityCell" : "quantityCell", row)}
            </TextCell>
            <TextCell width={w.unitPrice} style={tw("text-right pr-4")}>
              {t(line.isLabor ? "laborUnitPriceCell" : "unitPriceCell", row)}
            </TextCell>
            <TextCell width={w.amount} style={tw("text-right")}>
              {t("amountCell", row)}
            </TextCell>
          </View>
        );
      })}
    </View>
  );
}
