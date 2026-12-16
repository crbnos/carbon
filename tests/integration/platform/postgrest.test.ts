// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What the app's PostgREST layer gives back from a real PostgREST: each kind
// of query's value, as the Result its await gives.
import { database } from "@carbon/database/postgrest";
import { USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

test("gives a list's rows, a single's row, and null from a maybeSingle with no row", async ({
  client,
  company
}) => {
  const db = database(client);
  const units = () =>
    db
      .from("unitOfMeasure")
      .select("code, name")
      .eq("companyId", company.companyId);

  const inserted = await db.from("unitOfMeasure").insert({
    code: "BOX",
    name: "Box",
    companyId: company.companyId,
    createdBy: USER
  });
  const list = await units().order("code");
  const one = await units().eq("code", "EA").single();
  const none = await units().eq("code", "NONE").maybeSingle();

  expect(inserted.isOk() && inserted.value).toBeNull();
  expect(list.isOk() && list.value).toEqual([
    { code: "BOX", name: "Box" },
    { code: "EA", name: "Each" }
  ]);
  expect(one.isOk() && one.value).toEqual({ code: "EA", name: "Each" });
  expect(none.isOk() && none.value).toBeNull();
});

test("applies a filter added without reassigning the query", async ({
  client,
  company
}) => {
  await database(client).from("unitOfMeasure").insert({
    code: "BOX",
    name: "Box",
    companyId: company.companyId,
    createdBy: USER
  });
  const query = database(client)
    .from("unitOfMeasure")
    .select("code")
    .eq("companyId", company.companyId);
  query.eq("code", "EA");

  const result = await query;

  expect(result.isOk() && result.value).toEqual([{ code: "EA" }]);
});

test("gives the rows with the total when a select counts, and the total alone for a head count", async ({
  client,
  company
}) => {
  const db = database(client);
  await db.from("unitOfMeasure").insert({
    code: "BOX",
    name: "Box",
    companyId: company.companyId,
    createdBy: USER
  });

  const page = await db
    .from("unitOfMeasure")
    .select("code", { count: "exact" })
    .eq("companyId", company.companyId)
    .order("code")
    .range(0, 0);
  const total = await db
    .from("unitOfMeasure")
    .select("id", { count: "exact", head: true })
    .eq("companyId", company.companyId);

  expect(page.isOk() && page.value).toEqual({
    rows: [{ code: "BOX" }],
    count: 2
  });
  expect(total.isOk() && total.value).toBe(2);
});

test("gives the changed row of a write read back with .single()", async ({
  client,
  company
}) => {
  const db = database(client);
  await db.from("unitOfMeasure").insert({
    code: "CASE",
    name: "Case",
    companyId: company.companyId,
    createdBy: USER
  });

  const result = await db
    .from("unitOfMeasure")
    .update({ name: "Case of six" })
    .eq("companyId", company.companyId)
    .eq("code", "CASE")
    .select("code, name")
    .single();

  expect(result).toBeOk({ code: "CASE", name: "Case of six" });
});

test("gives what a function returns", async ({ client }) => {
  const result = await database(client).rpc("get_timezone_names");

  expect(result.isOk() && result.value).toContainEqual(
    expect.objectContaining({ name: "UTC" })
  );
});
