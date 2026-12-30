// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { LuLandmark } from "react-icons/lu";
import { z } from "zod";
import { defineIntegration } from "../fns";

export const Plaid = defineIntegration({
  name: "Plaid",
  id: "plaid",
  active: true,
  category: "Banking",
  providerRole: "banking" as const,
  logo: LuLandmark,
  description:
    "Connect a bank through Plaid. Choose a Carbon bank account and a start date for each feed. Carbon imports posted transactions for reconciliation.",
  shortDescription: "Import posted bank transactions for reconciliation.",
  images: [],
  settings: [],
  schema: z.object({})
});
