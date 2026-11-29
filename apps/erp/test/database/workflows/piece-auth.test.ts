// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Which connected account a workflow step may act as. The read is the service
// role's, so its own company filter is all that keeps another's token out.
import {
  createConnection,
  disconnectConnection
} from "@carbon/ee/integrations/connections";
import { afterAll, beforeAll, expect, vi } from "vitest";
import { resolvePieceAuth } from "@packages/jobs/src/workflows/integrations/piece-auth";
import { type Fixture, USER } from "../fixtures/always-post";
import { type TwoCompanies, twoCompanyTest } from "../two-companies";

const CALENDAR = "google-calendar";

beforeAll(() => {
  vi.stubEnv("GOOGLE_CLIENT_ID", "client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "client-secret");
  vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URL", "https://erp.test/callback");
});

afterAll(() => vi.unstubAllEnvs());

/** A Google Calendar account of `f`'s company, whose token does not expire. */
async function connect(
  t: TwoCompanies,
  f: Fixture,
  metadata: Record<string, unknown> = {}
) {
  const { id } = await createConnection(t.client, {
    companyId: f.companyId,
    pieceName: CALENDAR,
    name: `${f.prefix} ${JSON.stringify(metadata)}`,
    metadata,
    tokens: { accessToken: `token of ${f.companyId}`, refreshToken: "rt" },
    expiresAt: null,
    createdBy: USER
  });
  return id;
}

const authOf = (t: TwoCompanies, connectionId: string, piece = CALENDAR) =>
  resolvePieceAuth(t.client, t.ours.companyId, piece, connectionId);

twoCompanyTest("answers our connection's own token", async (t) => {
  const ours = await connect(t, t.ours);
  await connect(t, t.theirs);
  expect(await authOf(t, ours)).toEqual({
    ok: true,
    accessToken: `token of ${t.ours.companyId}`
  });
});

twoCompanyTest(
  "another company's connection is no connection, and neither is another piece's",
  async (t) => {
    const ours = await connect(t, t.ours);
    const theirs = await connect(t, t.theirs);
    const none = { ok: false, reason: "no-connection" };
    expect(await authOf(t, theirs)).toEqual(none);
    expect(await authOf(t, "missing")).toEqual(none);
    expect(await authOf(t, ours, "gmail")).toEqual(none);
  }
);

// Said before the vendor is called, so nothing is half done.
twoCompanyTest(
  "an account that lacks a scope the piece needs must reconnect for it",
  async (t) => {
    const calendar = "https://www.googleapis.com/auth/calendar";
    const some = await connect(t, t.ours, { scopes: `${calendar}.events` });
    const all = await connect(t, t.ours, {
      scopes: [
        `${calendar}.events`,
        `${calendar}.calendarlist.readonly`,
        "https://www.googleapis.com/auth/userinfo.email"
      ].join(" ")
    });
    expect(await authOf(t, some)).toEqual({
      ok: false,
      reason: "missing-scopes"
    });
    expect(await authOf(t, all)).toMatchObject({ ok: true });
  }
);

twoCompanyTest(
  "a disconnected account must reconnect, and theirs stays connected",
  async (t) => {
    const ours = await connect(t, t.ours);
    const theirs = await connect(t, t.theirs);
    await disconnectConnection(
      t.client,
      t.ours.companyId,
      CALENDAR,
      ours,
      USER
    );
    expect(await authOf(t, ours)).toEqual({ ok: false, reason: "reconnect" });
    expect(
      await resolvePieceAuth(t.client, t.theirs.companyId, CALENDAR, theirs)
    ).toMatchObject({ ok: true });
  }
);

twoCompanyTest(
  "a piece whose OAuth app this server lacks is the server's failure, not the account's",
  async (t) => {
    const ours = await connect(t, t.ours);
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    try {
      expect(await authOf(t, ours)).toMatchObject({
        ok: false,
        reason: "misconfigured"
      });
    } finally {
      vi.stubEnv("GOOGLE_CLIENT_SECRET", "client-secret");
    }
  }
);
