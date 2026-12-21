// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The `user-admin` job's two halves: sending an invite again, as Inngest runs
// and retries its steps, and whether a deactivation Revoke Invite queued still
// applies. Each is called as the job calls it, with the service role.

import {
  type ResentInvite,
  resendInvite,
  revocationStands
} from "@packages/jobs/src/invite-refresh";
import { type Company, USER } from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";

const REVOKED_EARLIER = "2026-11-20T08:00:00+00:00";
const REVOKED_NOW = "2026-11-24T11:00:00+00:00";
const ACCEPTED_NOW = "2026-11-24T10:00:00+00:00";

type InviteChange = {
  code?: string;
  acceptedAt?: string | null;
  revokedAt?: string | null;
};

/** Pat, whom `f` invited and who has no account in it, revoked at
 *  `REVOKED_EARLIER` unless `change` says otherwise. */
async function invited(f: Company, change: InviteChange = {}) {
  const userId = `${f.prefix}-pat`;
  const email = `${userId}@example.com`;
  const inviteId = `${f.prefix}-invite`;
  await withoutTriggers(f.db, async (trx) => {
    await trx
      .insertInto("user")
      .values({ id: userId, email, firstName: "Pat", lastName: "Doe" })
      .execute();
    await trx
      .insertInto("invite")
      .values({
        id: inviteId,
        code: `${f.prefix}-code-sent`,
        email,
        role: "employee",
        companyId: f.companyId,
        createdBy: USER,
        revokedAt: REVOKED_EARLIER,
        ...change
      })
      .execute();
  });

  /** What another request commits to the invite. */
  const commit = (next: InviteChange) =>
    withoutTriggers(f.db, (trx) =>
      trx.updateTable("invite").set(next).where("id", "=", inviteId).execute()
    );
  const stateOf = () =>
    f.db
      .selectFrom("invite")
      .select(["code", "acceptedAt", "revokedAt"])
      .where("id", "=", inviteId)
      .executeTakeFirstOrThrow();
  const joins = (companyId: string) =>
    withoutTriggers(f.db, (trx) =>
      trx
        .insertInto("userToCompany")
        .values({ userId, companyId, role: "employee" })
        .execute()
    );
  return {
    userId,
    email,
    code: `${f.prefix}-code-sent`,
    commit,
    stateOf,
    joins
  };
}

/**
 * Inngest's memo of a run's steps: a finished step's output is kept as JSON
 * and returned on the run's retry; a step that threw runs again.
 */
function inngestSteps() {
  const done = new Map<string, unknown>();
  return {
    run: async (id: string, fn: () => unknown) => {
      if (done.has(id)) return done.get(id);
      const output = JSON.parse(JSON.stringify(await fn()));
      done.set(id, output);
      return output;
    }
  };
}

test("a retried delivery sends the refreshed code, and the revocation the resend was asked to clear stays cleared", async ({
  company,
  client
}) => {
  const pat = await invited(company);
  const steps = inngestSteps();
  const attempts: ResentInvite[] = [];
  const deliver = async (invite: ResentInvite) => {
    attempts.push(invite);
    if (attempts.length === 1) throw new Error("The mail server timed out");
  };
  const run = () =>
    resendInvite(
      client,
      steps,
      {
        userId: pat.userId,
        companyId: company.companyId,
        revokedAt: REVOKED_EARLIER
      },
      deliver
    );

  await expect(run()).rejects.toThrow("The mail server timed out");
  expect(await run()).toEqual({
    outcome: "done",
    message: `Successfully resent invite for ${pat.userId}`
  });

  const state = await pat.stateOf();
  expect(state.code).not.toBe(pat.code);
  expect(state.revokedAt).toBeNull();
  const sent = {
    email: pat.email,
    name: "Pat Doe",
    code: state.code,
    createdBy: USER
  };
  expect(attempts).toEqual([sent, sent]);
});

test.for<[string, (pat: Awaited<ReturnType<typeof invited>>) => InviteChange]>([
  ["revoked", () => ({ revokedAt: REVOKED_NOW })],
  ["sent again", (pat) => ({ code: `${pat.code}-later` })],
  ["accepted", () => ({ acceptedAt: ACCEPTED_NOW })]
])(
  "a retried delivery sends nothing when the invite was %s before the retry",
  async ([, change], { company, client }) => {
    const pat = await invited(company);
    const steps = inngestSteps();
    let attempts = 0;
    const run = () =>
      resendInvite(
        client,
        steps,
        {
          userId: pat.userId,
          companyId: company.companyId,
          revokedAt: REVOKED_EARLIER
        },
        async () => {
          attempts += 1;
          if (attempts === 1) throw new Error("The mail server timed out");
        }
      );

    await expect(run()).rejects.toThrow("The mail server timed out");
    await pat.commit(change(pat));

    expect(await run()).toMatchObject({ outcome: "skipped" });
    expect(attempts).toBe(1);
  }
);

test("a resend of an invite revoked since the request refreshes nothing and sends nothing", async ({
  company,
  client
}) => {
  const pat = await invited(company, { revokedAt: REVOKED_NOW });
  const delivered: ResentInvite[] = [];

  const result = await resendInvite(
    client,
    inngestSteps(),
    {
      userId: pat.userId,
      companyId: company.companyId,
      revokedAt: REVOKED_EARLIER
    },
    async (invite) => {
      delivered.push(invite);
    }
  );

  expect(result).toMatchObject({ outcome: "skipped" });
  expect(delivered).toEqual([]);
  expect(await pat.stateOf()).toEqual({
    code: pat.code,
    acceptedAt: null,
    revokedAt: new Date(REVOKED_NOW)
  });
});

test.for<[string, InviteChange]>([
  ["a resend cleared the revocation", { revokedAt: null }],
  ["a later revoke replaced it", { revokedAt: REVOKED_NOW }],
  ["the invite was accepted", { acceptedAt: ACCEPTED_NOW }]
])(
  "a revoke's deactivation lapses once %s",
  async ([, change], { company, client }) => {
    const pat = await invited(company, change);

    expect(
      await revocationStands(client, {
        userId: pat.userId,
        companyId: company.companyId,
        revokedAt: REVOKED_EARLIER
      })
    ).toBe(false);
  }
);

test("a revoke's deactivation stands while the person has no account in the company, whatever another company holds", async ({
  company,
  otherCompany,
  client
}) => {
  const pat = await invited(company);
  await pat.joins(otherCompany.companyId);

  expect(
    await revocationStands(client, {
      userId: pat.userId,
      companyId: company.companyId,
      revokedAt: REVOKED_EARLIER
    })
  ).toBe(true);
  expect(
    await revocationStands(client, {
      userId: pat.userId,
      companyId: otherCompany.companyId,
      revokedAt: REVOKED_EARLIER
    })
  ).toBe(false);
});

test("a revoke's deactivation lapses once the person has an account in the company", async ({
  company,
  client
}) => {
  const pat = await invited(company);
  await pat.joins(company.companyId);

  expect(
    await revocationStands(client, {
      userId: pat.userId,
      companyId: company.companyId,
      revokedAt: REVOKED_EARLIER
    })
  ).toBe(false);
});
