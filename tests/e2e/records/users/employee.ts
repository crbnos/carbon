// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { magicLinkValidator } from "@carbon/auth";
import {
  any,
  expect,
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { createEmployeeValidator } from "~/modules/users/users.models";
import type { Browser, Context } from "../../context.ts";
import { newestMail } from "../../mail.ts";

type Input = TestFormInput<typeof createEmployeeValidator>;

const newEmployee = form<Input>("employee");
const signInForm = form<TestFormInput<typeof magicLinkValidator>>("login");

async function create({ app, ui }: RecordContext, input: Input = {}) {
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
}

/** A person invited to the company: an employee of it, not signed in until
 *  they join from the invite mailed to them. */
export class Employee extends TestRecord<Made<typeof create>, Context> {
  static readonly recordName = "employee";
  static readonly create = create;

  /** The link of the invite mailed to them. */
  async inviteLink() {
    const { name, entered } = this.made;
    const mail = await newestMail(
      entered.email ?? "",
      /^You have been invited to join /
    );
    const [link] = mail.text.match(/https?:\/\/\S+\/invite\/[\w-]+/) ?? [];
    if (!link) throw new Error(`the invite to ${name} has no link`);
    return link;
  }

  /**
   * Joins from the invite mailed to them, in `into` or a new browser of its
   * own, and returns that browser signed in as them.
   */
  async join(into?: Browser): Promise<Browser> {
    const at = into ?? (await this.context.browser.new());
    await join(at, await this.inviteLink(), {
      email: this.made.entered.email ?? "",
      someoneElseSignedIn: at.signedIn
    });
    at.signedIn = true;
    return at;
  }

  /** Today's People board. */
  private async peopleBoard() {
    await this.app.goto("/x/priority/people?range=day");
  }

  /** Puts them at `workCenter` today, from the People board. An unplaced
   *  person's card opens "Assign … to…"; its stations are named with their
   *  staffing too ("Nobody yet"), so the day is edited in the hours dialog. */
  async scheduleAt(workCenter: { name: string }) {
    await this.peopleBoard();
    await this.ui.press(this.made.name);
    await this.ui.press("Edit hours or split the day…");
    const hours = this.ui.in("dialog");
    await hours.press("Add station");
    await hours.press("Select station");
    await this.ui.press(workCenter.name);
    await hours.press("Save", { saves: true });
  }

  readonly assert = {
    /** The People board lists them at `workCenter` today. Not the picker an
     *  unplaced person's card opens: it lists every station. */
    isScheduledAt: async (workCenter: { name: string }) => {
      await this.peopleBoard();
      await this.ui.in("region", workCenter.name).sees(this.made.name);
    }
  };
}

/**
 * Joins the company from an invite's link in `at`, as its person does. Where
 * someone else is signed in, Join signs them out and opens the invite again;
 * signed out, Join sends the person to sign in with the code mailed to them,
 * and accepting the invite brings them into the app.
 */
async function join(
  at: Browser,
  link: string,
  {
    email,
    someoneElseSignedIn = false
  }: { email: string; someoneElseSignedIn?: boolean }
) {
  const { page, ui } = at;
  await page.goto(link);
  const joinButton = page.getByRole("button", { name: /^Join / });
  if (someoneElseSignedIn) {
    await Promise.all([
      // oxlint-disable-next-line carbon/no-wait-for-response -- the page comes back looking the same, and one click sends one post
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
      message: "Join did not send the signed-out person to sign in"
    })
    .toBe("/login");
  await ui.save(signInForm, { email });
  const mail = await newestMail(email, /sign-in (link|code)/i);
  const [code] = mail.text.match(/\b\d{6}\b/) ?? [];
  if (!code) throw new Error("the sign-in mail holds no code");
  await page.getByRole("textbox", { name: "Sign-in code" }).click();
  await page.keyboard.type(code);
  await expect
    .poll(() => new URL(page.url()).pathname, {
      message: "joining did not sign the person in",
      timeout: 30_000
    })
    .toMatch(/^\/x(\/|$)/);
}
