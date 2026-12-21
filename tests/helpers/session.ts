// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createHmac } from "node:crypto";
import { setAuthSession, setConsoleDevice } from "@carbon/auth/session.server";
import type { KyselyDatabase } from "@carbon/database/client";
import { type Insertable, type Kysely, sql } from "kysely";
import { testId } from "./database";
import { localEnv, getTestUserClient } from "./supabase";

/** An access token of the user, as GoTrue signs it for the local stack. */
function accessToken(userId: string): string {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "HS256", typ: "JWT" })}.${part({
    sub: userId,
    role: "authenticated",
    aud: "authenticated",
    exp: 4102444800
  })}`;
  const signature = createHmac("sha256", localEnv()!.SUPABASE_JWT_SECRET!)
    .update(unsigned)
    .digest("base64url");
  return `${unsigned}.${signature}`;
}

/**
 * The header of a signed-in employee of the company who holds `grants` and
 * nothing else, so a test can call a route through the real `authorize`, and
 * the client under their row-level security. A route's own such client reaches
 * nothing (the vitest config stubs SUPABASE_ANON_KEY, and the gateway checks
 * it): call routes for what they refuse and for what they read as the service
 * role. A route that runs operations (`api`) needs
 * `import "~/modules/carbon.server"`, which registers them.
 *
 * `consoleTerminal` signs in on a browser that is a console terminal of the
 * company, so the session starts in console mode with nobody pinned in.
 */
export async function employeeSession(
  f: { db: Kysely<KyselyDatabase>; companyId: string; groupId: string },
  grants: Pick<
    Insertable<KyselyDatabase["permission"]>,
    "module" | "page" | "level"
  >[],
  { consoleTerminal = false }: { consoleTerminal?: boolean } = {}
) {
  const userId = crypto.randomUUID();
  const email = `${testId()}@example.com`;
  const { companyId } = f;
  await f.db.transaction().execute(async (trx) => {
    // Without the interceptors that keep the groups of a company made by
    // onboarding, which a test's is not.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx.insertInto("user").values({ id: userId, email }).execute();
    await trx
      .insertInto("employeeType")
      .values({ id: userId, name: userId, companyId })
      .execute();
    await trx
      .insertInto("employee")
      .values({ id: userId, employeeTypeId: userId, companyId, active: true })
      .execute();
    await trx
      .insertInto("userToCompany")
      .values({ userId, companyId, role: "employee" })
      .execute();
    await trx
      .insertInto("permission")
      .values(
        grants.map((grant) => ({
          ...grant,
          companyId,
          employeeTypeId: userId,
          createdBy: "system"
        }))
      )
      .execute();
  });
  const token = accessToken(userId);
  const device = consoleTerminal
    ? (await setConsoleDevice(companyId)).split(";")[0]!
    : null;
  const cookie = await setAuthSession(
    new Request("http://localhost", {
      headers: device ? { Cookie: device } : {}
    }),
    {
      authSession: {
        accessToken: token,
        refreshToken: "test",
        userId,
        companyId,
        companyGroupId: f.groupId,
        email,
        expiresIn: 3600,
        expiresAt: Number.MAX_SAFE_INTEGER,
        mfaVerified: true
      }
    }
  );
  return {
    userId,
    headers: { Cookie: cookie.split(";")[0]! },
    client: getTestUserClient(token)
  };
}
