// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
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

/** A draft until it is registered. */
async function create(
  { app, ui }: RecordContext,
  input: { usefulLifeMonths: number }
) {
  await app.goto("/x/accounting/fixed-assets/new");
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
}

export class FixedAsset extends TestRecord<Made<typeof create>> {
  static readonly recordName = "fixedAsset";
  static readonly create = create;

  private get page() {
    return `/x/fixed-asset/${this.made.id}`;
  }

  /** Records it as bought before, for `acquisitionCost`. */
  async register(input: RegisterInput) {
    await this.app.goto(this.page);
    await this.ui.press("Register");
    await this.ui.save(registration, input);
  }

  readonly assert = {
    /** Its form shows what was `entered`. */
    matchesEntered: async () => {
      await this.app.goto(`${this.page}/details`);
      await this.ui.form("fixedAsset").shows(this.made.entered);
    },
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    },
    /** What has been depreciated of it. */
    hasDepreciated: async (amount: number) => {
      await this.app.goto(this.page);
      await this.ui.in("group", "Accum. Depreciation").sees(usd(amount));
    }
  };
}
