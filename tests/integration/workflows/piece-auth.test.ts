// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"GOOGLE_CLIENT_ID":"client-id","GOOGLE_CLIENT_SECRET":"client-secret","GOOGLE_OAUTH_REDIRECT_URL":"https://erp.test/callback"}

// Which connected account a workflow step may act as. The read is the service
// role's, so its own company filter is all that keeps another's token out.
import type { Json } from "@carbon/database";
import {
  createConnection,
  disconnectConnection
} from "@carbon/ee/integrations/connections";
import { resolvePieceAuth } from "@packages/jobs/src/workflows/integrations/piece-auth";
import { type TwoCompanies } from "@tests/helpers/callers";
import { type Company, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";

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
  company: Company,
  metadata: { [key: string]: Json } = {}
) {
  const { id } = await createConnection(t.client, {
    companyId: company.companyId,
    pieceName: CALENDAR,
    name: `${company.prefix} ${JSON.stringify(metadata)}`,
    metadata,
    tokens: {
      accessToken: `token of ${company.companyId}`,
      refreshToken: "rt"
    },
    expiresAt: null,
    createdBy: USER
  });
  return id;
}

const authOf = (t: TwoCompanies, connectionId: string, piece = CALENDAR) =>
  resolvePieceAuth(t.client, t.company.companyId, piece, connectionId);

test("answers our connection's own token", async ({
  companies,
  company,
  otherCompany
}) => {
  const ours = await connect(companies, company);
  await connect(companies, otherCompany);
  expect(await authOf(companies, ours)).toEqual({
    ok: true,
    accessToken: `token of ${company.companyId}`
  });
});

test("another company's connection is no connection, and neither is another piece's", async ({
  companies,
  company,
  otherCompany
}) => {
  const ours = await connect(companies, company);
  const theirs = await connect(companies, otherCompany);
  const none = { ok: false, reason: "no-connection" };
  expect(await authOf(companies, theirs)).toEqual(none);
  expect(await authOf(companies, "missing")).toEqual(none);
  expect(await authOf(companies, ours, "gmail")).toEqual(none);
});

// Said before the vendor is called, so nothing is half done.
test("an account that lacks a scope the piece needs must reconnect for it", async ({
  companies,
  company
}) => {
  const calendar = "https://www.googleapis.com/auth/calendar";
  const some = await connect(companies, company, {
    scopes: `${calendar}.events`
  });
  const all = await connect(companies, company, {
    scopes: [
      `${calendar}.events`,
      `${calendar}.calendarlist.readonly`,
      "https://www.googleapis.com/auth/userinfo.email"
    ].join(" ")
  });
  expect(await authOf(companies, some)).toEqual({
    ok: false,
    reason: "missing-scopes"
  });
  expect(await authOf(companies, all)).toMatchObject({ ok: true });
});

test("a disconnected account must reconnect, and theirs stays connected", async ({
  client,
  companies,
  company,
  otherCompany
}) => {
  const ours = await connect(companies, company);
  const theirs = await connect(companies, otherCompany);
  await disconnectConnection(client, company.companyId, CALENDAR, ours, USER);
  expect(await authOf(companies, ours)).toEqual({
    ok: false,
    reason: "reconnect"
  });
  expect(
    await resolvePieceAuth(client, otherCompany.companyId, CALENDAR, theirs)
  ).toMatchObject({ ok: true });
});

test("a piece whose OAuth app this server lacks is the server's failure, not the account's", async ({
  client,
  companies,
  company
}) => {
  const ours = await connect(companies, company);
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
  try {
    expect(await authOf(companies, ours)).toMatchObject({
      ok: false,
      reason: "misconfigured"
    });
  } finally {
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "client-secret");
  }
});
