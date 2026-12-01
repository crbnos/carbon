// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  defineRecord,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  fixedAssetRegisterValidator,
  fixedAssetValidator
} from "~/modules/accounting/accounting.models";
import { usd } from "../made-up.ts";

const newAsset = form<TestFormInput<typeof fixedAssetValidator>>("fixedAsset");
type RegisterInput = TestFormInput<typeof fixedAssetRegisterValidator>;
const registration = form<RegisterInput>("fixedAsset.register");

export const fixedAsset = defineRecord({
  name: "fixedAsset",

  /** A draft until it is registered. */
  async create({ app, ui }, input: { usefulLifeMonths: number }) {
    await app.open("/x/accounting/fixed-assets/new");
    const entered = await ui.save(newAsset, {
      name: unique(faker.commerce.productName()),
      fixedAssetClassId: any,
      description: faker.commerce.productDescription(),
      serialNumber: unique("SN").replace(" ", "-"),
      depreciationMethod: "Straight Line",
      residualValuePercent: 0,
      ...input
    });
    return { id: await ui.recordId("fixed-asset"), entered };
  },

  actions: (asset, { app, ui }) => {
    const page = `/x/fixed-asset/${asset.id}`;
    return {
      /** Records it as bought before, for `acquisitionCost`. */
      async register(input: RegisterInput) {
        await app.open(page);
        await ui.press("Register");
        await ui.save(registration, input);
      },
      assert: {
        /** Its form shows what was `entered`. */
        async matchesEntered() {
          await app.open(`${page}/details`);
          await ui.form("fixedAsset").shows(asset.entered);
        },
        async hasStatus(status: string) {
          await app.open(page);
          await ui.status().sees(status);
        },
        /** What has been depreciated of it. */
        async hasDepreciated(amount: number) {
          await app.open(page);
          await ui.in("group", "Accum. Depreciation").sees(usd(amount));
        }
      }
    };
  }
});
