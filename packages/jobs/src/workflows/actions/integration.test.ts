// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  authFailureCopy,
  runIntegrationAction,
  serializeResult,
  vendorFailure
} from "./integration";

// Whose connection a step may use, and whether its token can act, is in the
// ERP's database tests (workflows/piece-auth.test.ts).

const RECONNECT_FOR_SCOPE =
  "The Google Calendar connection needs to be reconnected to grant the permissions this step uses — Settings → Integrations → Google Calendar → Accounts → Reconnect.";

// The shape the Activepieces `HttpError` takes: the message embeds the REQUEST
// body, the vendor's verdict sits on `status` / `responseBody`.
const httpError = (requestBody: unknown, status: number, body: unknown) =>
  Object.assign(
    new Error(
      JSON.stringify({
        response: { status, body },
        request: { body: requestBody }
      })
    ),
    { status, responseBody: body, requestBody }
  );

const failure = (cause: unknown) => vendorFailure(cause, "Google Calendar");

describe("vendorFailure", () => {
  it.each([
    [
      "Slack",
      Object.assign(new Error("An API error occurred: missing_scope"), {
        data: { ok: false, error: "missing_scope" }
      })
    ],
    [
      "Google, in the error's list",
      httpError({}, 403, {
        error: { code: 403, errors: [{ reason: "insufficientPermissions" }] }
      })
    ],
    [
      "Google, in its details, as a string body",
      httpError(
        {},
        403,
        JSON.stringify({
          error: { details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] }
        })
      )
    ],
    [
      "OAuth, through googleapis",
      { response: { status: 403, data: { error: "insufficient_scope" } } }
    ]
  ])("asks to reconnect when %s says a scope is missing", (_, cause) => {
    expect(failure(cause)).toBe(RECONNECT_FOR_SCOPE);
  });

  it.each<[string, unknown, string]>([
    [
      "an email that mentions permissions",
      httpError(
        { raw: "Hi, you have insufficient permission to approve this order." },
        400,
        { error: { code: 400, message: "Invalid To header" } }
      ),
      "Invalid To header"
    ],
    [
      "the recipients of a request whose answer says nothing",
      httpError({ attendees: ["someone@example.com"] }, 502, "<html>"),
      "HTTP 502"
    ],
    [
      "a request with no answer at all",
      Object.assign(new Error("POST body: someone@example.com"), {
        request: {}
      }),
      "The step did not complete."
    ]
  ])("never repeats %s", (_, cause, message) => {
    expect(failure(cause)).toBe(`Google Calendar rejected this: ${message}`);
  });

  it.each<[unknown, string]>([
    [new Error("Invalid attendee email"), "Invalid attendee email"],
    [{ data: { error: "channel_not_found" } }, "channel_not_found"],
    [
      httpError({}, 400, {
        error: "invalid_grant",
        error_description: "Token expired"
      }),
      "invalid_grant: Token expired"
    ],
    [httpError({}, 400, { message: "Bad date" }), "Bad date"],
    ["nope", "The step did not complete."],
    [new Error("x".repeat(400)), `${"x".repeat(300)}…`]
  ])("says what the vendor said: %o", (cause, message) => {
    expect(failure(cause)).toBe(`Google Calendar rejected this: ${message}`);
  });
});

describe("serializeResult", () => {
  // The vendor call has already happened when this runs: a result it cannot
  // keep is null, never a failure a re-run would answer by sending twice.
  const circular: Record<string, unknown> = { id: "evt_1" };
  circular.self = circular;

  it.each<[string, unknown, string | null]>([
    ["a result", { id: "evt_1" }, '{"id":"evt_1"}'],
    ["text as it is", "ok", "ok"],
    ["nothing", undefined, null],
    ["a circular result", circular, null],
    [
      "a result without the tokens in it",
      { id: "1", access_token: "at-1" },
      '{"id":"1","access_token":"[REDACTED]"}'
    ],
    [
      // A GaxiosResponse: `config.data` is the base64 email it sent.
      "a googleapis result without the request it carries",
      {
        config: { url: "https://gmail.googleapis.com", data: "U2VjcmV0" },
        request: { responseURL: "https://gmail.googleapis.com" },
        data: { id: "msg_1" },
        status: 200
      },
      '{"data":{"id":"msg_1"},"status":200}'
    ]
  ])("keeps %s", (_, result, kept) => {
    expect(serializeResult(result)).toBe(kept);
  });
});

describe("authFailureCopy", () => {
  it.each([
    ["no-connection", "This step needs a connection."],
    ["missing-scopes", RECONNECT_FOR_SCOPE],
    [
      "refreshing",
      "The Google Calendar connection was busy refreshing. Try again."
    ],
    ["reconnect", "The Google Calendar connection needs to be reconnected."],
    ["misconfigured", "The Google Calendar connection is unavailable."],
    ["failed", "The Google Calendar connection is unavailable."]
  ] as const)("words %s", (reason, copy) => {
    expect(
      authFailureCopy({ reason, cause: new Error("secret") }, "Google Calendar")
    ).toBe(copy);
  });
});

describe("runIntegrationAction", () => {
  it.each([undefined, null, "  "])(
    "needs a connection: %o names none",
    async (value) => {
      expect(
        await runIntegrationAction({
          companyId: "cmp_1",
          pieceName: "google-calendar",
          actionName: "create_google_calendar_event",
          inputs:
            value === undefined
              ? {}
              : {
                  connectionId:
                    value === null
                      ? { kind: "primitive", of: "null", value }
                      : { kind: "primitive", of: "string", value }
                }
        })
      ).toEqual({ ok: false, error: "This step needs a connection." });
    }
  );
});
