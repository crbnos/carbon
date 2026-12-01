// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test as base } from "@e2e-dev/web";
import { faker } from "@faker-js/faker/locale/en";
import { type Company, companyOf, connect, type Db } from "./db.ts";
import type { MesApp } from "./mes.ts";
import { createUi, type Ui } from "./ui.ts";

export { expect } from "e2e";
export { faker };
export { type Company, type Db, row, rows } from "./db.ts";
export {
  type BoundKind,
  bindRecord,
  defineRecord,
  type RecordContext,
  unique
} from "./record.ts";
export { getRegistryId, TestRegistry } from "./registry.ts";
export type { MesApp } from "./mes.ts";
export { form, type TestFormInput } from "./form.ts";
export type { Ui } from "./ui.ts";

/** What the suite needs from the place it runs: the database and the user it signs in as. */
function setting(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set; see packages/testing/AGENTS.md`);
  return value;
}

/**
 * e2e's `test`, with `ui`, `mes`, `db` and `company` ready in every test. A
 * suite extends it with its own records: `test.extend({ carbon: … })` with
 * `bindRecord`.
 */
export const test = base.extend<
  { fakerSeed: number; ui: Ui; mes: MesApp },
  { db: Db; company: Company }
>({
  db: [
    // oxlint-disable-next-line no-empty-pattern -- e2e reads what a fixture needs from this pattern
    async ({}, use) => {
      await use(
        connect(
          setting("CARBON_TEST_API_URL"),
          setting("CARBON_TEST_SERVICE_ROLE_KEY")
        )
      );
    },
    { scope: "worker" }
  ],
  company: [
    async ({ db }, use) => {
      await use(await companyOf(db, setting("CARBON_TEST_EMAIL")));
    },
    { scope: "worker" }
  ],
  // Every test starts the same sequence, so what it makes up depends on neither
  // the other tests nor the worker it runs in, and CARBON_TEST_SEED repeats it.
  fakerSeed: [
    // oxlint-disable-next-line no-empty-pattern -- e2e reads what a fixture needs from this pattern
    async ({}, use) => {
      const seed = Number(setting("CARBON_TEST_SEED"));
      faker.seed(seed);
      await use(seed);
    },
    { auto: true }
  ],
  mes: async ({ app }, use) => {
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- an e2e fixture hands its value to use(); it is not a React hook
    await use({
      open: (path) => app.open(`${setting("CARBON_TEST_MES_URL")}${path}`)
    });
  },
  ui: async ({ screen, browser }, use) => {
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- an e2e fixture hands its value to use(); it is not a React hook
    await use(createUi(screen, browser));
  }
});
