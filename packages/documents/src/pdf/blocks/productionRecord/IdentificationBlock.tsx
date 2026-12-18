// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Text, View } from "@react-pdf/renderer";
import {
  type DocumentBlock,
  makeText,
  productionRecordTexts
} from "../../../template";
import { breakLongItemWord } from "../itemText";
import { useTw } from "../tw";
import type {
  ProductionRecordIdentification,
  ProductionRecordPdfData
} from "./types";

type RowKey =
  | Exclude<keyof ProductionRecordIdentification, "durationDays">
  | "duration";

// Company details print only when the company has them.
const SKIPPED_WHEN_EMPTY = new Set<RowKey>(["address", "taxId", "vatNumber"]);

/** The superseded notice, the record's identification rows and the correction reason. */
export function IdentificationBlock({
  block,
  data
}: {
  block: DocumentBlock;
  data: ProductionRecordPdfData;
}) {
  const tw = useTw();
  const t = makeText(
    productionRecordTexts.recordIdentification,
    block,
    data.vars
  );
  // The notice must always print: a blank text prints its default words.
  const words = (
    key: "supersededBy" | "supersededOn" | "supersededNoticeUndated"
  ) =>
    t(key) ||
    (productionRecordTexts.recordIdentification.find(
      (entry) => entry.key === key
    )?.default ??
      "");
  // The version and date print from code, so no wording can drop or change them.
  const supersededNotice = !data.superseded
    ? null
    : data.superseded.version === null
      ? words("supersededNoticeUndated")
      : `${words("supersededBy")} ${data.superseded.version} ${words("supersededOn")} ${data.superseded.date}`;
  const id = data.identification;
  const duration =
    id.durationDays === null
      ? ""
      : `${id.durationDays} ${id.durationDays === 1 ? t("day") : t("days")}`;
  const values: Record<RowKey, string> = {
    company: id.company,
    address: id.address,
    taxId: id.taxId,
    vatNumber: id.vatNumber,
    job: id.job,
    item: id.item,
    quantity: id.quantity,
    location: id.location,
    startDate: id.startDate,
    endDate: id.endDate,
    duration
  };
  const rows = [
    ...(Object.keys(values) as RowKey[])
      .filter(
        (key) => !SKIPPED_WHEN_EMPTY.has(key) || values[key].trim() !== ""
      )
      .map((key) => ({
        key,
        label: t(key),
        value: values[key].trim() || "—"
      })),
    ...data.customFields.map((field, index) => ({
      key: `customField-${index}`,
      label: field.name,
      value: field.value
    }))
  ];

  return (
    <View style={tw("flex flex-col text-[9px] text-gray-800")}>
      {supersededNotice ? (
        <Text style={tw("mb-4 border border-gray-400 p-2 font-bold")}>
          {supersededNotice}
        </Text>
      ) : null}
      <View style={tw("flex flex-col gap-[3px]")}>
        {rows.map((row) => (
          <View key={row.key} style={tw("flex flex-row")}>
            <Text style={tw("w-[110px] pr-2 text-gray-600")}>{row.label}</Text>
            <Text style={tw("flex-1")} hyphenationCallback={breakLongItemWord}>
              {row.value}
            </Text>
          </View>
        ))}
      </View>
      {data.correctionReason ? (
        <View
          wrap={false}
          style={tw("mt-4 flex flex-col gap-1 border border-gray-300 p-2")}
        >
          <Text style={tw("text-[8px] font-bold uppercase text-gray-600")}>
            {t("correctionReason")}
          </Text>
          <Text hyphenationCallback={breakLongItemWord}>
            {data.correctionReason}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
