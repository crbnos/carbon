// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { USER } from "@tests/helpers/company";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { customFieldsPlugin } from "~/services/custom-fields.server";
import { setCustomFields } from "~/utils/form";

// A new customFields column must consume form patches even without a settings entry.
test("every custom fields column reports an enabled row trigger for updates only", async ({
  db
}) => {
  const missing = await sql<{ table: string }>`
    SELECT c.table_name AS "table"
    FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      AND c.column_name = 'customFields'
      AND (NOT public.supports_custom_field_merge(c.table_name) OR NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgrelid = format('public.%I', c.table_name)::regclass
          AND tgfoid = 'util.apply_custom_field_patch()'::regprocedure
          AND tgenabled IN ('O', 'A') AND tgtype = 19
      ))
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
      customFields: setCustomFields(form, { isCreate: true })
    })
    .select("id,customFields")
    .single();
  expect(inserted.error).toBeNull();
  expect(inserted.data!.customFields).toEqual({ active: "on" });
  const { id } = inserted.data!;
  const direct = await connect();
  const pid = await backendPid(direct);
  form.set("original-custom-active", "on");
  form.set("custom-active", "");
  const request = new Request("http://localhost/x/gauge-types", {
    method: "POST",
    body: form
  });
  const editor = direct.withPlugin(customFieldsPlugin(() => request));
  const update = (writer: typeof direct, fields: object) =>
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
    const save = update(editor, setCustomFields(form));
    await waitUntilBlocked(tx, await backendPid(tx), pid);
    return { save };
  });
  expect(await pending.save).toEqual({
    customFields: { active: "", size: "large" }
  });
  expect(await update(direct, {})).toEqual({ customFields: {} });
});

test("direct API replacements keep literal marker keys and can clear the entire map", async ({
  company,
  client
}) => {
  const replace = (customFields: Record<string, string>) =>
    client
      .from("customer")
      .update({ customFields })
      .eq("companyId", company.companyId)
      .eq("id", company.customerId)
      .select("customFields")
      .single();
  const literal = { "$carbon:customFields": "patch-v1", color: "green" };
  const set = await replace(literal);
  expect(set.error).toBeNull();
  expect(set.data?.customFields).toEqual(literal);
  const clear = await replace({});
  expect(clear.error).toBeNull();
  expect(clear.data?.customFields).toEqual({});
});

test("a nonempty form patch refuses a legacy array and leaves it untouched", async ({
  company,
  client
}) => {
  const { companyId, customerId } = company;
  const original = ["legacy"];
  const seed = await client
    .from("customer")
    .update({ customFields: original })
    .eq("companyId", companyId)
    .eq("id", customerId);
  expect(seed.error).toBeNull();
  const edit = await client
    .from("customer")
    .update({ customFields: { color: "green" } })
    .setHeader("x-carbon-custom-fields", "merge")
    .eq("companyId", companyId)
    .eq("id", customerId);
  expect(edit.error?.code).toBe("22023");
  const after = await client
    .from("customer")
    .select("customFields")
    .eq("companyId", companyId)
    .eq("id", customerId)
    .single();
  expect(after.error).toBeNull();
  expect(after.data?.customFields).toEqual(original);
});
