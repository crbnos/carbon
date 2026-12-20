// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Page, pageById } from "@carbon/database/access";
import { describe, expect, it } from "vitest";
import { pageReadNote } from "~/modules/users/users.utils";

const page = (id: string) => {
  const found = pageById(id) as Page | undefined;
  if (!found) throw new Error(`no page ${id}`);
  return found;
};

describe("pageReadNote", () => {
  it("notes a page whose every table RLS reads on it alone", () => {
    expect(pageReadNote(page("settings.webhooks"))).toBe("thisPage");
    expect(pageReadNote(page("accounting.bankAccounts"))).toBe("thisPage");
    expect(pageReadNote(page("people.payrollTotals"))).toBe("thisPage");
  });

  it("adds the owner branch for timecards", () => {
    expect(pageReadNote(page("people.timecards"))).toBe("thisPageAndOwner");
  });

  it("says RLS stays module-wide for journal entries", () => {
    expect(pageReadNote(page("accounting.journalEntries"))).toBe(
      "anyModulePage"
    );
  });

  it("makes no claim for a page with only some private tables", () => {
    expect(page("settings.integrations").privateReads?.length).toBeGreaterThan(
      0
    );
    expect(pageReadNote(page("settings.integrations"))).toBeNull();
    expect(pageReadNote(page("settings.apiKeys"))).toBeNull();
  });

  it("makes no claim for a page with no tables", () => {
    expect(page("settings.people").tables).toHaveLength(0);
    expect(pageReadNote(page("settings.people"))).toBeNull();
  });

  it("makes no claim for a page with no private tables", () => {
    expect(pageReadNote(page("people.employees"))).toBeNull();
  });
});
