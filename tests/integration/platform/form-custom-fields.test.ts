// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { USER } from "@tests/helpers/company";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { setCustomFields } from "~/utils/form";

// A new customFields column must consume form patches even without a settings entry.
test("every custom fields column accepts form patches on insert and update", async ({
  db
}) => {
  const missing = await sql<{ table: string }>`
    SELECT c.table_name AS "table"
    FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      AND c.column_name = 'customFields'
      AND NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgrelid = format('public.%I', c.table_name)::regclass
          AND tgfoid = 'util.apply_custom_field_patch()'::regprocedure
          AND tgenabled IN ('O', 'A') AND (tgtype & 20) = 20
      )
  `.execute(db);
  expect(missing.rows).toEqual([]);
});

// gaugeType still stores json. Most other tables, including methodOperation, store jsonb.
test("a waiting form save keeps another edit, and a direct replacement still removes keys", async ({
  db,
  connect,
  company,
  client
}) => {
  const { companyId } = company;
  const form = new FormData();
  form.append("custom-active", "");
  form.append("custom-active", "on");
  const inserted = await client
    .from("gaugeType")
    .insert({
      companyId,
      name: "Caliper",
      createdBy: USER,
      customFields: setCustomFields(form)
    })
    .select("id,customFields")
    .single();
  expect(inserted.error).toBeNull();
  expect(inserted.data!.customFields).toEqual({ active: "on" });
  const { id } = inserted.data!;
  const writer = await connect();
  const pid = await backendPid(writer);
  form.set("custom-active", "");
  const update = (fields: object) =>
    writer
      .updateTable("gaugeType")
      .set({ customFields: JSON.stringify(fields) })
      .where("companyId", "=", companyId)
      .where("id", "=", id)
      .returning("customFields")
      .executeTakeFirstOrThrow();
  const pending = await db.transaction().execute(async (tx) => {
    await tx
      .updateTable("gaugeType")
      .set({ customFields: JSON.stringify({ active: "on", size: "large" }) })
      .where("companyId", "=", companyId)
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
    const save = update(setCustomFields(form));
    await waitUntilBlocked(tx, await backendPid(tx), pid);
    return { save };
  });
  expect(await pending.save).toEqual({
    customFields: { active: "", size: "large" }
  });
  expect(await update({})).toEqual({ customFields: {} });
});
