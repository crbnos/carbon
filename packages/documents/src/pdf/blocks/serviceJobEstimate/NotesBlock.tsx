// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Text, View } from "@react-pdf/renderer";
import {
  type DocumentBlock,
  makeText,
  printedNotes,
  serviceJobEstimateTexts
} from "../../../template";
import { Note } from "../../components";
import { useTw } from "../tw";
import type { ServiceJobEstimateData } from "./types";

/**
 * The closing note under the total. A service job has no notes for the
 * customer, so only an edit's draft notes print above it.
 */
export function NotesBlock({
  block,
  data
}: {
  block: DocumentBlock;
  data: ServiceJobEstimateData;
}) {
  const tw = useTw();
  const t = makeText(serviceJobEstimateTexts.notes, block, data.vars);
  const notes = printedNotes(block, undefined);
  return (
    <View style={tw("text-[8px] text-gray-500")}>
      {notes && Object.keys(notes).length > 0 ? (
        <View style={tw("mb-1")}>
          <Note content={notes} />
        </View>
      ) : null}
      {t.prints("notAnInvoice") ? <Text>{t("notAnInvoice")}</Text> : null}
    </View>
  );
}
