// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { flags } from "@carbon/env/flags.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";

// The import screen sends the stored upload, the header chosen for each
// column and, to apply, the preview's confirmation. Everything else (lines,
// positions, dates, quantities) the server works out again.
const columns = {
  filePath: z.string().min(1),
  partNumber: z.string().min(1),
  serialNumber: z.string().min(1),
  expirationDate: zfd.text(z.string().optional())
};
const importForm = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("preview"), ...columns }),
  z.object({
    intent: z.literal("apply"),
    ...columns,
    confirmation: z.string().min(1)
  })
]);

export async function action(args: ActionFunctionArgs) {
  const input = await validator(importForm).request(args, {
    params: ["receiptId"]
  });
  if ("invalid" in input) return input.invalid;
  const { receiptId } = input.params;
  const { api, companyId, email } = await authorize(args.request);

  // Off, the import is refused before anything is read: a page still open
  // with the button, or a saved confirmation, cannot stage serials.
  if (!(await flags.bool("receipt-serial-import", { companyId, email }))) {
    return {
      data: null,
      error: {
        category: "forbidden",
        message: "Importing serial numbers is turned off.",
        status: 403
      }
    } as const;
  }

  const { intent, filePath, partNumber, serialNumber, expirationDate } =
    input.data;
  const request = {
    receiptId,
    filePath,
    mapping: {
      partNumber,
      serialNumber,
      ...(expirationDate ? { expirationDate } : {})
    }
  };
  return intent === "preview"
    ? api.inventory.previewReceiptSerialImport(request)
    : api.inventory.applyReceiptSerialImport({
        ...request,
        confirmation: input.data.confirmation
      });
}
