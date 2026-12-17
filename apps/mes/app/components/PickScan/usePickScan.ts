// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import { hasOpenDialog, useKeyboardWedge } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { action } from "#/routes/x+/picking.$pickingListId.scan";
import type { PickScanResult } from "#/services/pickScan.server";
import { parseItemCode } from "#/utils/itemScan";
import { path } from "#/utils/path";
import { scanFeedback } from "#/utils/scanFeedback";
import { parseTravelerCode } from "#/utils/traveler";

function isPickableCode(input: string) {
  if (parseItemCode(input)) return true;
  return !URL.canParse(input) && !parseTravelerCode(input);
}

/** What the scan sheet shows: a pick to confirm, or a refusal to dismiss. */
export type PickScanSheetState =
  | { kind: "pick"; result: Extract<PickScanResult, { kind: "pick" }> }
  | { kind: "refused"; title: string; detail?: string };

/**
 * Scans on an open picking list, from anywhere on the screen: the server
 * matches the item to the list and says how many to take for which kits.
 * A serial or batch item opens its line's lot picker (`onTracked`).
 * While a pick waits for its confirm, another scan is refused: the picker
 * confirms or cancels first, so no pick is dropped unseen.
 */
export function usePickScan({
  pickingListId,
  active,
  onTracked
}: {
  pickingListId: string;
  active: boolean;
  onTracked: (lineId: string) => void;
}) {
  const { t } = useLingui();
  const [sheet, setSheet] = useState<PickScanSheetState | null>(null);

  const refuse = (title: string, detail?: string) => {
    scanFeedback("bad");
    setSheet({ kind: "refused", title, detail });
  };

  const confirm = useAction<typeof action>({
    onSuccess: () => {
      scanFeedback("good");
      setSheet(null);
    },
    onError: (result) => {
      refuse(t`Not picked`, "message" in result ? result.message : undefined);
    }
  });

  const lookUp = async (code: string) => {
    if (sheet?.kind === "pick") {
      scanFeedback("bad");
      return;
    }
    let result: PickScanResult;
    try {
      const response = await fetch(path.to.pickingScan(pickingListId, code));
      if (!response.ok) throw new Error(String(response.status));
      result = await response.json();
    } catch {
      return refuse(t`Could not look up this scan`, t`Scan it again.`);
    }
    switch (result.kind) {
      case "pick":
        scanFeedback("good");
        return setSheet({ kind: "pick", result });
      case "tracked":
        scanFeedback("good");
        setSheet(null);
        return onTracked(result.lineId);
      case "complete":
        return refuse(t`Already picked`, result.item.name);
      case "closed":
        return refuse(t`This list is closed`);
      case "notOnList":
        return refuse(t`Not on this list`, code);
    }
  };

  useKeyboardWedge({
    // An item sticker or a bare part number. Travelers, kanbans and other
    // links stay the layout's; an open dialog (Short, a lot picker) keeps its
    // own scans. This hook's own sheet is a dialog too, on a tablet or desk,
    // and a scan over it is the next item.
    test: (input) =>
      (sheet !== null || !hasOpenDialog()) && isPickableCode(input),
    callback: lookUp,
    active
  });

  const submitConfirm = (quantity: number) => {
    if (sheet?.kind !== "pick") return;
    const { item, targets } = sheet.result;
    const formData = new FormData();
    formData.append("itemId", item.id);
    formData.append("quantity", String(quantity));
    formData.append(
      "expected",
      JSON.stringify(targets.map((target) => [target.lineId, target.picked]))
    );
    confirm.submit(formData, {
      method: "post",
      action: path.to.pickingScan(pickingListId)
    });
  };

  return {
    sheet,
    dismiss: () => setSheet(null),
    confirm: submitConfirm,
    isConfirming: confirm.isPending
  };
}
