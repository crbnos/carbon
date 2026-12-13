// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RuntimeValue } from "@carbon/ee/workflows";
import { entityValue, listValue, primitiveValue } from "@carbon/ee/workflows";
import {
  NotificationDestination,
  NotificationEvent
} from "@carbon/notifications";
import { describe, expect, it } from "vitest";
import { notifyEvent } from "./notify";

const text = (value: string) => primitiveValue("string", value);

/** A step that notifies one person, "Order held". */
const base = (overrides: Record<string, RuntimeValue> = {}) =>
  notifyEvent({
    companyId: "cmp_1",
    runId: "run_1",
    inputs: {
      user: entityValue("user", "usr_1"),
      subject: text("Order held"),
      ...overrides
    }
  });

function sent(overrides?: Record<string, RuntimeValue>) {
  const event = base(overrides);
  if (!event.ok) throw new Error(event.error);
  return event.payload;
}

const channels = (...names: string[]) =>
  listValue({ kind: "primitive", of: "string" }, names.map(text)).value;

describe("notifyEvent", () => {
  // No sender: the notify job drops the sender from the recipients, and the
  // owner must hear from their own workflow. No destinations: the job then
  // uses the default channels for this event.
  it("names the person, the company and the run, and no sender or channel", () => {
    expect(sent()).toStrictEqual({
      body: undefined,
      companyId: "cmp_1",
      documentId: "run_1",
      event: NotificationEvent.Workflow,
      recipient: { type: "group", groupIds: ["usr_1"] },
      title: "Order held"
    });
  });

  it("sends one event to a person and a role, about the record named", () => {
    expect(
      sent({
        role: entityValue("group", "grp_1"),
        message: text("Please review it."),
        aboutId: text("job_1"),
        aboutType: text("job")
      })
    ).toMatchObject({
      body: "Please review it.",
      documentId: "job_1",
      documentType: "job",
      recipient: { type: "group", groupIds: ["usr_1", "grp_1"] }
    });
  });

  it.each([
    [
      ["inApp", "slack", "slack"],
      [NotificationDestination.InApp, NotificationDestination.Slack]
    ],
    [["inApp", "carrier-pigeon"], [NotificationDestination.InApp]],
    // None the job knows: its default channels.
    [["carrier-pigeon"], undefined]
  ])("sends %o through %o", (names, destinations) => {
    expect(sent({ channels: channels(...names) })).toStrictEqual({
      ...sent(),
      ...(destinations && { destinations })
    });
  });

  it("refuses when there is neither a person nor a role", () => {
    expect(base({ user: text("usr_1") })).toEqual({
      ok: false,
      error: "This step has nobody to notify."
    });
  });
});
