// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { withEmailDelivery } from "@carbon/ee";
import { describe, expect, it } from "vitest";
import { integrationsForShell } from "./settings.utils";

const row = (id: string, metadata: Record<string, unknown>, active = true) => ({
  id,
  active,
  companyId: "c1",
  metadata,
  secretRef: "vault:1",
  updatedAt: "",
  updatedBy: null
});

// The layout loader's order: Email is settled on the full rows, then rows the
// user cannot read lose their settings.
const shell = (installed: ReturnType<typeof row>[], readable: string[]) =>
  integrationsForShell(
    withEmailDelivery(installed, "c1", false),
    new Set(readable)
  );

describe("integrationsForShell", () => {
  const resend = row("email", { provider: "resend", fromEmail: "a@b.co" });
  const jira = row("jira", { site: "acme" });

  it("tells an employee without Settings what is on, not how it is set up", () => {
    expect(shell([resend, jira], [])).toEqual([
      { ...jira, metadata: {}, secretRef: null },
      { ...resend, metadata: {}, secretRef: null }
    ]);
  });

  it("keeps the settings of the rows the user can read", () => {
    expect(shell([resend, jira], ["email", "jira"])).toEqual([jira, resend]);
  });

  it("still reads Email off when its full row cannot send", () => {
    const gmail = row("email", { provider: "gmail" });
    expect(shell([gmail], [])).toEqual([
      { ...gmail, active: false, metadata: {}, secretRef: null }
    ]);
  });
});
