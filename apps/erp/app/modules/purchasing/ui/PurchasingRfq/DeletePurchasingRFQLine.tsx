// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";
import { useParams } from "react-router";
import { ConfirmDelete } from "~/components/Modals";
import type { PurchasingRFQLine } from "~/modules/purchasing/types";
import { path } from "~/utils/path";

export default function DeletePurchasingRFQLine({
  isOpen,
  line,
  onCancel
}: {
  isOpen?: boolean;
  line: PurchasingRFQLine;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const { rfqId } = useParams();
  if (!rfqId) throw new Error("id not found");
  if (!line.id) return null;

  return (
    <ConfirmDelete
      action={path.to.deletePurchasingRfqLine(rfqId, line.id)}
      isOpen={isOpen}
      name={line.description ?? "this line"}
      text={t`Are you sure you want to delete the line: ${line.description}? This cannot be undone.`}
      onCancel={onCancel}
      onSubmit={onCancel}
    />
  );
}
