// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  defineRecord,
  expect,
  faker,
  form,
  type RecordContext,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import type { createEmployeeValidator } from "~/modules/users/users.models";
import type { Browser, Context } from "../../context.ts";
import { newestMail } from "../../mail.ts";

type Input = TestFormInput<typeof createEmployeeValidator>;

const newEmployee = form<Input>("employee");

/** A person invited to the company: an employee of it, not signed in until
 *  they join from the invite mailed to them. */
export const employee = defineRecord({
  name: "employee",

  async create({ app, ui }: RecordContext, input: Input = {}) {
    await app.goto("/x/users/employees/new");
    const firstName = faker.person.firstName();
    const lastName = faker.person.lastName();
    const entered = await ui.save(newEmployee, {
      // faker's own emails repeat across runs, and an address is invited once.
      email:
        `${firstName}.${crypto.randomUUID().slice(0, 8)}@example.com`.toLowerCase(),
      firstName,
      lastName,
      employeeType: any,
      ...input
    });
    return {
      id: await ui.recordId("person"),
      name: `${entered.firstName} ${entered.lastName}`,
      entered
    };
  },

  actions: (person, { browser }: Context) => {
    /** The link of the invite mailed to them. */
    const inviteLink = async () => {
      const mail = await newestMail(
        person.entered.email ?? "",
        /^You have been invited to join /
      );
      const [link] = mail.text.match(/https?:\/\/\S+\/invite\/[\w-]+/) ?? [];
      if (!link) throw new Error(`the invite to ${person.name} has no link`);
      return link;
    };
    return {
      inviteLink,
      /**
       * Joins from the invite mailed to them, in `into` or a new browser of
       * its own, and returns that browser signed in as them.
       */
      async join(into?: Browser): Promise<Browser> {
        const at = into ?? (await browser.new());
        await join(at.page, await inviteLink(), {
          someoneElseSignedIn: at.signedIn
        });
        at.signedIn = true;
        return at;
      },
      assert: {}
    };
  }
});

/**
 * Joins the company from an invite's link in `page`, as its person does.
 * Where someone else is signed in, Join signs them out and opens the invite
 * again; Join then signs the invited person in.
 */
async function join(
  page: Page,
  link: string,
  { someoneElseSignedIn = false } = {}
) {
  await page.goto(link);
  const joinButton = page.getByRole("button", { name: /^Join / });
  if (someoneElseSignedIn) {
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.startsWith("/invite/")
      ),
      joinButton.click()
    ]);
    await expect(joinButton).toBeVisible();
  }
  await joinButton.click();
  await expect
    .poll(() => new URL(page.url()).pathname, {
      message: "joining did not sign the person in",
      timeout: 30_000
    })
    .toMatch(/^\/x(\/|$)/);
}
