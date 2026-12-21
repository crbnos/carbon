// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { allowlistEntry, PIECE_ALLOWLIST } from "./allowlist";
import {
  getPieceAction,
  getPieceActions,
  UnknownPieceActionError
} from "./registry";

describe("piece registry", () => {
  it("resolves an allowlisted action", async () => {
    const action = await getPieceAction(
      "google-calendar",
      "create_google_calendar_event"
    );
    expect(action.displayName).toBe("Create Event");
    expect(action.props.title?.type).toBe("SHORT_TEXT");
  });

  it("refuses an action the piece has but the allowlist does not", async () => {
    // A real action on the piece — the allowlist, not the piece, is the gate.
    await expect(
      getPieceAction("google-calendar", "custom_api_call")
    ).rejects.toBeInstanceOf(UnknownPieceActionError);
  });
});

describe("slack", () => {
  it("exposes exactly the allowlisted actions", async () => {
    const actions = await getPieceActions("slack");
    expect(Object.keys(actions).sort()).toEqual([
      "send_channel_message",
      "send_direct_message",
      "slack-create-channel",
      "slack-find-user-by-email"
    ]);
  });

  // The piece's own consent URL asks for a personal user token as well — the reason
  // the allowlist row overrides `authUrl` and `scope`.
});

describe("gmail", () => {
  it("exposes exactly the one allowlisted action", async () => {
    const actions = await getPieceActions("gmail");
    expect(Object.keys(actions)).toEqual(["gmail_send_email"]);
  });

  // The piece offers OAuth2 and a service-account CustomAuth; only the former is ours.
});

describe("allowlistEntry", () => {
  it("finds an allowlisted piece", () => {
    expect(allowlistEntry("google-calendar")?.label).toBe("Google Calendar");
  });

  it.each(["__proto__", "constructor", "toString", "not-a-piece"])(
    "treats %s as an unknown piece",
    (piece) => {
      expect(allowlistEntry(piece)).toBeUndefined();
    }
  );
});

// A sandbox filters only the recipient props an allowlist entry names: a list
// of email addresses left out would email live customers from a sandbox.
describe("recipientProps", () => {
  const NOT_RECIPIENTS = new Set(["gmail_send_email.reply_to"]);

  it("names every email list prop of an allowlisted action", async () => {
    const missed: string[] = [];
    for (const piece of Object.keys(PIECE_ALLOWLIST)) {
      const named = allowlistEntry(piece)?.recipientProps ?? {};
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      const actions = await getPieceActions(piece);
      for (const [actionName, action] of Object.entries(actions)) {
        const recipients = named[actionName];
        const covered = new Set(
          [recipients?.to, recipients?.cc, recipients?.bcc].filter(Boolean)
        );
        for (const [propName, prop] of Object.entries(action.props)) {
          const text = `${prop.displayName} ${prop.description ?? ""}`;
          if (
            prop.type === "ARRAY" &&
            /e-?mail/i.test(text) &&
            !covered.has(propName) &&
            !NOT_RECIPIENTS.has(`${actionName}.${propName}`)
          ) {
            missed.push(`${piece} ${actionName}.${propName}`);
          }
        }
      }
    }
    expect(missed).toEqual([]);
  });
});
