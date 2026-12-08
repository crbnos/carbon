// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  expect,
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { groupValidator } from "~/modules/users/users.models";

const newGroup = form<TestFormInput<typeof groupValidator>>("group");

/** Who a group holds: other groups, picked from the list as it opens, and
 *  people, found by searching for `search` and picked by their full name. */
export interface Members {
  groups?: string[];
  people?: { name: string; search: string }[];
}

/** Picks each member in the open form's people picker. */
async function pickMembers(ui: RecordContext["ui"], members: Members) {
  for (const group of members.groups ?? []) {
    await ui.press("Group Members");
    await ui.press(group);
  }
  for (const person of members.people ?? []) {
    await ui.search("Group Members", person.search);
    await ui.press(person.name);
  }
}

async function create({ app, ui }: RecordContext, members: Members) {
  await app.goto("/x/users/groups/new");
  await pickMembers(ui, members);
  const entered = await ui.save(newGroup, {
    name: unique(faker.commerce.department())
  });
  return { name: entered.name ?? "", entered };
}

export class Group extends TestRecord<Made<typeof create>> {
  static readonly recordName = "group";
  static readonly create = create;

  /** Its form, opened from the list of groups. */
  private async open() {
    await this.app.goto("/x/users/groups");
    await this.ui.named(this.made.name).click();
  }

  /** Adds members to it and saves it. */
  async add(members: Members) {
    await this.open();
    await pickMembers(this.ui, members);
    await this.ui.form("group").submit();
  }

  /** Takes `member` off its list and saves it. */
  async remove(member: string) {
    await this.open();
    await this.ui.press(`Remove ${member}`);
    await this.ui.form("group").submit();
  }

  readonly assert = {
    /** Its form lists exactly these members. */
    hasMembers: async (members: string[]) => {
      await this.open();
      for (const member of members) {
        await expect(this.ui.named(`Remove ${member}`)).toBeVisible();
      }
      await expect(this.ui.named("Remove ")).toHaveCount(members.length);
    }
  };
}
