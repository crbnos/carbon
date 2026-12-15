// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  addressList,
  keepSandboxRecipients,
  sandboxSendRecord
} from "./outbound";

// A sandbox holds a copy of live customers: only its own people and the
// addresses it allowed may receive anything it sends.
describe("keepSandboxRecipients", () => {
  const policy = (
    overrides: Partial<Parameters<typeof keepSandboxRecipients>[1]> = {}
  ) => ({
    employeeEmails: new Set(["jo@acme.co"]),
    allowlist: [] as string[],
    ...overrides
  });
  const recipients = (to: string[], cc: string[] = [], bcc: string[] = []) => ({
    to,
    cc,
    bcc
  });

  it("keeps an employee and removes a customer", () => {
    expect(
      keepSandboxRecipients(
        recipients(["jo@acme.co", "buyer@customer.com"]),
        policy()
      )
    ).toEqual({
      kept: recipients(["jo@acme.co"]),
      removed: ["buyer@customer.com"]
    });
  });

  it("keeps an exact allowlist entry and every address of an allowed domain", () => {
    expect(
      keepSandboxRecipients(
        recipients(
          ["tester@inbox.dev", "a@friendly.co"],
          ["b@Friendly.co"],
          ["c@other.co"]
        ),
        policy({ allowlist: ["tester@inbox.dev", "@friendly.co"] })
      )
    ).toEqual({
      kept: recipients(
        ["tester@inbox.dev", "a@friendly.co"],
        ["b@Friendly.co"]
      ),
      removed: ["c@other.co"]
    });
  });

  it("matches addresses whatever their case", () => {
    expect(keepSandboxRecipients(recipients(["Jo@ACME.co"]), policy())).toEqual(
      { kept: recipients(["Jo@ACME.co"]), removed: [] }
    );
  });

  // A transport splits "a, b" into two recipients: an allowed domain at the
  // end must not carry a customer in with it.
  it.each([
    ["a list in one entry", "buyer@customer.com, qa@friendly.co"],
    ["a list split by a semicolon", "buyer@customer.com;qa@friendly.co"]
  ])("removes %s", (_name, entry) => {
    expect(
      keepSandboxRecipients(
        recipients([entry]),
        policy({ allowlist: ["@friendly.co", "@customer.com"] })
      )
    ).toEqual({ kept: recipients([]), removed: [entry] });
  });

  it("moves the bcc up when it is all that is left", () => {
    expect(
      keepSandboxRecipients(
        recipients(["buyer@customer.com"], [], ["jo@acme.co"]),
        policy()
      )
    ).toEqual({
      kept: recipients(["jo@acme.co"]),
      removed: ["buyer@customer.com"]
    });
  });

  it("moves the cc up when no main recipient is left", () => {
    expect(
      keepSandboxRecipients(
        recipients(["buyer@customer.com"], ["jo@acme.co"]),
        policy()
      )
    ).toEqual({
      kept: recipients(["jo@acme.co"]),
      removed: ["buyer@customer.com"]
    });
  });
});

// The invoice must say where it really went: a sandbox removes the customer.
describe("sandboxSendRecord", () => {
  it("names who got it and who was removed", () => {
    expect(
      sandboxSendRecord({
        deliveredTo: ["jo@acme.co"],
        removed: ["buyer@customer.com"]
      })
    ).toEqual({
      sentTo: "jo@acme.co (Sandbox: removed buyer@customer.com)"
    });
  });

  it("names only who got it when nobody was removed", () => {
    expect(
      sandboxSendRecord({ deliveredTo: ["jo@acme.co"], removed: [] })
    ).toEqual({ sentTo: "jo@acme.co" });
  });

  it("records a send error when nobody was left", () => {
    expect(
      sandboxSendRecord({ deliveredTo: [], removed: ["buyer@customer.com"] })
    ).toEqual({ sendError: "Sandbox: not sent. Removed buyer@customer.com" });
  });
});

describe("addressList", () => {
  it.each([
    ["a single address", "a@b.co", ["a@b.co"]],
    ["a list with blanks", ["a@b.co", " ", "c@d.co "], ["a@b.co", "c@d.co"]],
    ["nothing", undefined, []]
  ])("reads %s", (_name, value, expected) => {
    expect(addressList(value)).toEqual(expected);
  });
});
