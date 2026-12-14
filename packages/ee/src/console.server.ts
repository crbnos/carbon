// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { randomInt } from "node:crypto";
import type { Database } from "@carbon/database";
import { readGrants } from "@carbon/database/access-write";
import {
  type Kysely,
  type KyselyDatabase,
  withTransaction
} from "@carbon/database/client";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sql } from "kysely";
import { CONSOLE_OPERATOR_GRANTS, consoleOperatorWork } from "./console-grants";
import { nextConsolePin } from "./console-pin";
import { SUBJECT_RULES } from "./permission-grants";
import {
  type AccessWriteError,
  subjectEntitlement,
  writeAccessGrants
} from "./permissions.server";
import { companyHasFeature } from "./plan.server";

const logger = getLogger("ee", "console");

/**
 * RUNTIME gate for console (kiosk) mode — the DEGRADE counterpart of the
 * entitlement lock (`subjectEntitlement`) in `updateConsoleSetting`. Console
 * mode is on for a company only when BOTH its `companySettings.consoleEnabled`
 * flag is set AND the company is entitled to role authoring's feature
 * (`SUBJECT_RULES.role.feature`, the one the lock reads).
 *
 * The flag alone is not enough: it outlives the entitlement (a plan downgrade
 * leaves it set), and it predates the trigger that now keeps API roles from
 * writing it. Every MES path that enters or honours console mode must ask this
 * instead of reading the flag.
 *
 * `true` / `false` are definite answers. `null` means the settings row could
 * not be read: a caller that would ENTER console mode treats it as false
 * (`!result`), but one that would tear a live console session down must not —
 * a transient read error is not the company switching console mode off.
 *
 * Pass `consoleEnabled` when the caller already read the flag, to skip the read.
 */
export async function isConsoleModeEnabledForCompany(
  client: SupabaseClient<Database>,
  companyId: string,
  options: { consoleEnabled?: boolean } = {}
): Promise<boolean | null> {
  let consoleEnabled = options.consoleEnabled;
  if (consoleEnabled === undefined) {
    const settings = await client
      .from("companySettings")
      .select("consoleEnabled")
      .eq("id", companyId)
      .maybeSingle();

    if (settings.error) {
      logger.error("Failed to read console mode setting", {
        companyId,
        error: settings.error
      });
      return null;
    }
    consoleEnabled = settings.data?.consoleEnabled ?? false;
  }

  if (!consoleEnabled) return false;
  return companyHasFeature(client, companyId, {
    feature: SUBJECT_RULES.role.feature
  });
}

/** The refusal of a PIN another active person of the company already has. It
 *  never says who: the PIN signs in as that person. */
export const CONSOLE_PIN_TAKEN = "Someone else already has this PIN";

/** A PIN is 4 digits and some are easy, so a company runs out of free PINs
 *  only past several thousand people; this bounds the draws before that. */
const MAX_PIN_DRAWS = 100;

/**
 * Whether another active employee of the company already has `pin`. A
 * deactivated person cannot pin in, so their PIN does not count. It compares
 * against every hash of the company, one bcrypt each.
 *
 * @param employeeId - The person the PIN is for, who may keep their own PIN.
 *   Leave it out before the person exists.
 */
export async function isConsolePinTaken(
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    employeeId,
    pin
  }: { companyId: string; employeeId?: string; pin: string }
): Promise<boolean> {
  const result = await sql<{ taken: boolean }>`
    SELECT EXISTS (
      SELECT 1
      FROM "employeePin" ep
      JOIN "employee" e
        ON e."id" = ep."employeeId" AND e."companyId" = ep."companyId"
      WHERE ep."companyId" = ${companyId}
        AND ep."employeeId" IS DISTINCT FROM ${employeeId ?? null}
        AND e."active" = true
        AND ep."pinHash" = extensions.crypt(${pin}, ep."pinHash")
    ) AS "taken"
  `.execute(db);
  return result.rows[0]?.taken === true;
}

/**
 * Gives a person a console PIN: `pin` when given, else a generated one. No two
 * active people of a company share a PIN: a given PIN someone else has answers
 * `{ taken: true }` and changes nothing, and a generated one skips theirs. PIN
 * writes of a company take turns, so two admins who choose the same PIN at once
 * cannot both get it.
 *
 * Console PINs live in `employeePin` as a bcrypt hash (migration
 * `20260926141957_employee-pin`). That table has RLS on with no policies and no
 * API-role privileges, so it is reachable only over the server's direct Kysely
 * connection — never through a Supabase client, which is why these take `db`.
 * The plaintext PIN exists only in the request that sets it, and the caller
 * shows it to the admin once.
 *
 * @param draw - A random whole number from 0 to 9999, for a generated PIN.
 * @throws When no free PIN turns up in `MAX_PIN_DRAWS` draws, or a write fails.
 */
export async function setEmployeePin(
  db: Kysely<KyselyDatabase>,
  {
    employeeId,
    companyId,
    pin,
    updatedBy,
    draw = () => randomInt(0, 10000)
  }: {
    employeeId: string;
    companyId: string;
    pin?: string;
    updatedBy: string;
    draw?: () => number;
  }
): Promise<{ pin: string } | { taken: true }> {
  return withTransaction(db, async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`employee-pin:${companyId}`}, 0))`.execute(
      trx
    );
    const free = async (candidate: string) =>
      !(await isConsolePinTaken(trx, {
        companyId,
        employeeId,
        pin: candidate
      }));

    let chosen = pin;
    if (chosen !== undefined && !(await free(chosen))) {
      return { taken: true as const };
    }
    for (let draws = 0; chosen === undefined; draws++) {
      if (draws === MAX_PIN_DRAWS) {
        throw new Error("No free console PIN was found");
      }
      const candidate = nextConsolePin(draw);
      // Each draw needs the answer for the one before it.
      if (await free(candidate)) chosen = candidate;
    }

    await sql`SELECT set_employee_pin(${employeeId}, ${companyId}, ${chosen}, ${updatedBy})`.execute(
      trx
    );
    return { pin: chosen };
  });
}

/**
 * `hasPin` is false when the employee has no PIN at all; `valid` is false for
 * a wrong PIN and for no PIN alike. Without a `pin` only `hasPin` is asked.
 */
export async function verifyEmployeePin(
  db: Kysely<KyselyDatabase>,
  {
    employeeId,
    companyId,
    pin
  }: { employeeId: string; companyId: string; pin?: string }
): Promise<{ hasPin: boolean; valid: boolean }> {
  const result = await sql<{ hasPin: boolean; valid: boolean }>`
    SELECT
      EXISTS (
        SELECT 1 FROM "employeePin"
        WHERE "employeeId" = ${employeeId} AND "companyId" = ${companyId}
      ) AS "hasPin",
      ${
        pin === undefined
          ? sql`false`
          : sql`verify_employee_pin(${employeeId}, ${companyId}, ${pin})`
      } AS "valid"
  `.execute(db);
  const row = result.rows[0];
  return { hasPin: row?.hasPin === true, valid: row?.valid === true };
}

/**
 * Commercial (Enterprise) console / kiosk mode. Enabling it provisions the
 * protected "Console Operator" employee type (MES-only permissions) and a PIN
 * for the enabling user — role provisioning, gated to the Business plan via the
 * role-authoring feature (`SUBJECT_RULES.role.feature`): a company without it gets an `entitlement` error
 * (`subjectEntitlement`), returned, not thrown.
 *
 * `companySettings.consoleEnabled` is written over `db` (the server's direct
 * connection): a DB trigger refuses changes to it from the API roles, so the
 * flag can only move through this function and its entitlement lock.
 *
 * `actorId` writes and audits the Console Operator grants. `pinUserId` is the
 * signed-in user who gets a PIN; a key caller passes none. Returns the PIN it
 * generated for `pinUserId` (only when that user had none) so the caller can
 * show it ONCE — it cannot be read back later. `pinError` is set when that PIN
 * could not be created; console mode is enabled regardless.
 */
export async function updateConsoleSetting(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    consoleEnabled,
    actorId,
    pinUserId: userId
  }: {
    companyId: string;
    consoleEnabled: boolean;
    actorId: string;
    pinUserId?: string;
  }
): Promise<{
  error: AccessWriteError | null;
  pin: string | null;
  pinError: string | null;
}> {
  const unentitled = await subjectEntitlement(client, companyId, "role");
  if (unentitled) return { error: unentitled, pin: null, pinError: null };

  if (consoleEnabled) {
    const provisioned = await provisionConsoleOperator(
      client,
      db,
      companyId,
      actorId
    );
    if (provisioned.error) {
      return { error: provisioned.error, pin: null, pinError: null };
    }
  }

  try {
    await db
      .updateTable("companySettings")
      .set({ consoleEnabled })
      .where("id", "=", companyId)
      .execute();
  } catch (err) {
    return {
      error: {
        code: "internal",
        message: "Failed to update console mode",
        cause: err
      },
      pin: null,
      pinError: null
    };
  }

  let generatedPin: string | null = null;
  let pinError: string | null = null;

  // A user with no employee row in this company fails the FK and gets no PIN.
  if (
    consoleEnabled &&
    userId &&
    !(await verifyEmployeePin(db, { employeeId: userId, companyId })).hasPin
  ) {
    try {
      const set = await setEmployeePin(db, {
        employeeId: userId,
        companyId,
        updatedBy: userId
      });
      // A generated PIN is never taken; only a chosen one can be.
      if ("pin" in set) generatedPin = set.pin;
    } catch (err) {
      logger.error("Failed to generate a console PIN for the enabling user", {
        companyId,
        userId,
        error: err
      });
      pinError = "A PIN could not be generated for you";
    }
  }

  return { error: null, pin: generatedPin, pinError };
}

/**
 * The protected "Console Operator" type and its grants (`CONSOLE_OPERATOR_GRANTS`),
 * in one transaction (`writeAccessGrants`): the type is created with its grants or
 * not at all. Users → Employee Types owns `employeeType`; this writes it over `db`
 * (the system), after the caller's people-settings permission and the entitlement,
 * for this company only.
 */
async function provisionConsoleOperator(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  companyId: string,
  actorId: string
): Promise<{ error: AccessWriteError | null }> {
  let existing: { id: string; grantCount: number } | undefined;
  try {
    const type = await db
      .selectFrom("employeeType")
      .select("id")
      .where("companyId", "=", companyId)
      .where("systemType", "=", "Console Operator")
      .executeTakeFirst();
    existing = type && {
      id: type.id,
      grantCount: (await readGrants(db, companyId, { employeeTypeId: type.id }))
        .length
    };
  } catch (err) {
    return {
      error: {
        code: "internal",
        message: "Failed to read the Console Operator type",
        cause: err
      }
    };
  }

  const work = consoleOperatorWork(existing);
  if (!work) return { error: null };
  const id = existing?.id ?? crypto.randomUUID();
  return writeAccessGrants(client, db, {
    companyId,
    subject: { employeeTypeId: id },
    change: { set: CONSOLE_OPERATOR_GRANTS },
    actorId,
    subjectRow:
      work === "create"
        ? (tx) =>
            tx
              .insertInto("employeeType")
              .values({
                id,
                name: "Console Operator",
                companyId,
                protected: true,
                systemType: "Console Operator"
              })
              .execute()
        : undefined
  });
}
