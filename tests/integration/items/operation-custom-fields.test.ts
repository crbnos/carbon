// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { requestFetch } from "@carbon/auth/client.server";
import { USER } from "@tests/helpers/company";
import { createMethodImport } from "@tests/helpers/method-import";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { setCustomFields } from "~/utils/form";

// A form that edits an operation sends only the custom fields it changed: the
// row keeps the rest. The method editor writes through commits, so this saves
// the row as a form request does.
test("editing an operation preserves custom fields absent from its form", async ({
  db
}) => {
  const request = new Request(
    "http://localhost/x/items/methods/operation.data",
    { method: "POST", body: new FormData() }
  );
  const client = getTestServiceRoleClient(requestFetch(request));
  const f = await createMethodImport(db);
  const operation = {
    makeMethodId: await f.methodOf("ASSY"),
    order: 1,
    operationOrder: "After Previous",
    operationType: "Process",
    processId: f.processId("machining"),
    workCenterId: f.workCenterId,
    description: "Drill",
    setupUnit: "Total Minutes",
    laborUnit: "Minutes/Piece",
    machineUnit: "Minutes/Piece"
  } as const;
  const fields = { color: "red", count: 0, inspected: false };
  const insert = await client
    .from("methodOperation")
    .insert({
      ...operation,
      companyId: f.companyId,
      createdBy: USER,
      customFields: fields
    })
    .select("id")
    .single();
  expect(insert.error).toBeNull();
  const id = insert.data!.id;
  async function save(form: FormData) {
    const result = await client
      .from("methodOperation")
      .update({
        description: "Drill and deburr",
        updatedBy: USER,
        customFields: setCustomFields(form)
      })
      .eq("id", id)
      .eq("companyId", f.companyId)
      .select("id")
      .single();
    expect(result.error).toBeNull();
    return db
      .selectFrom("methodOperation")
      .select(["description", "customFields"])
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
  }
  const form = new FormData();
  form.set("description", "Drill and deburr");
  expect(await save(form)).toEqual({
    description: "Drill and deburr",
    customFields: fields
  });
  form.set("custom-color", "blue");
  expect(await save(form)).toEqual({
    description: "Drill and deburr",
    customFields: { color: "blue", count: 0, inspected: false }
  });
});
