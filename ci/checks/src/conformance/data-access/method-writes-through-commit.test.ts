// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { methodWritesThroughCommit } from "./method-writes-through-commit";

const SERVICE = "apps/erp/app/modules/production/production.service.ts";
const scan = (ts: string, file = SERVICE) =>
  methodWritesThroughCommit.scan(file, ts).map((v) => [v.line, v.snippet]);

describe("methodWritesThroughCommit", () => {
  // 42f8fc73fd29: a job tool deleted by id, with no revision and no history.
  it("flags the per-row delete that 42f8fc73fd29 routed through the engine", () => {
    const ts = [
      "export async function deleteJobOperationTool(",
      "  client: SupabaseClient<Database>,",
      "  id: string",
      ") {",
      "  return requireAffected(",
      '    client.from("jobOperationTool").delete().eq("id", id).select("id")',
      "  );",
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([[6, "deleteJobOperationTool: jobOperationTool"]]);
  });

  it("flags Kysely and raw SQL writes to a method table", () => {
    const ts = [
      "export async function rename(db: Db) {",
      '  await db.updateTable("methodOperationStep").set({ name }).execute();',
      '  await sql`DELETE FROM "quoteMaterialStep" WHERE id = ${id}`.execute(db);',
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([
      [2, "rename: methodOperationStep"],
      [3, "rename: quoteMaterialStep"]
    ]);
  });

  // A correction's header and triggers once wrote around history (correction.$id.tsx).
  it("flags a write to an item method's corrections or their triggers", () => {
    const ts = [
      "export async function deleteMethodCorrection(client: Client, id: string) {",
      '  await client.from("methodCorrection").delete().eq("id", id);',
      '  await client.from("methodCorrectionTrigger").insert(trigger);',
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([
      [2, "deleteMethodCorrection: methodCorrection"],
      [3, "deleteMethodCorrection: methodCorrectionTrigger"]
    ]);
  });

  it("flags a Kysely write through a table alias", () => {
    const ts = [
      "export async function rename(db: Db) {",
      '  await db.updateTable("jobOperation as o").set({ name }).execute();',
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([[2, "rename: jobOperation"]]);
  });

  it("flags raw SQL in lower case, with a schema or with ONLY", () => {
    const ts = [
      "export async function raw(db: Db) {",
      '  await sql`update "jobOperation" set name = ${name}`.execute(db);',
      '  await sql`insert into "jobOperation" (id) values (${id})`.execute(db);',
      '  await sql`delete from "jobOperation" where id = ${id}`.execute(db);',
      '  await sql`UPDATE public."jobOperation" SET name = ${name}`.execute(db);',
      '  await sql`UPDATE ONLY "jobOperation" SET name = ${name}`.execute(db);',
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual(
      [2, 3, 4, 5, 6].map((l) => [l, "raw: jobOperation"])
    );
  });

  it("flags a write whose table is a variable the function types as a method table", () => {
    const ts = [
      "export async function rename(",
      "  db: Db,",
      '  t: "jobOperation" | "methodOperation"',
      ") {",
      "  await db.updateTable(t).set({ name }).execute();",
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([[5, "rename: t (jobOperation)"]]);
  });

  it("flags a client write through a cast to a method table", () => {
    const ts = [
      "export async function setInstruction(client: Client, table: string) {",
      "  await client",
      '    .from(table as "jobOperation")',
      "    .update({ workInstruction })",
      '    .eq("id", id);',
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([
      [3, 'setInstruction: table as "jobOperation" (jobOperation)']
    ]);
  });

  it("ignores a variable table in a function that names no method table", () => {
    const ts = [
      'export async function rename(db: Db, t: "job" | "item") {',
      "  await db.updateTable(t).set({ name }).execute();",
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([]);
  });

  it("does not take a stamp named in a comment for a stamp", () => {
    const ts = [
      "export async function rename(db: Db) {",
      "  // later: stampMethodRevision(db)",
      "  /* or applyMethodWrites(db, rows) */",
      '  await sql`UPDATE "jobOperation" SET name = ${name}`.execute(db);',
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([[4, "rename: jobOperation"]]);
  });

  it("allows a copy that stamps the method's revision in the same function", () => {
    const ts = [
      "export async function copy(db: Db) {",
      '  await db.insertInto("jobOperation").values(rows).execute();',
      '  await stampMethodRevision(db, { root, source: "Copy" });',
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([]);
  });

  it("allows a copy that stamps through a wrapper of the file", () => {
    const ts = [
      "function stampCopy(db: Db) {",
      '  return stampMethodRevision(db, { root, source: "Copy" });',
      "}",
      "export async function copy(db: Db) {",
      '  await db.insertInto("jobOperation").values(rows).execute();',
      "  await stampCopy(db);",
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([]);
  });

  it("allows a helper only stamping functions call, and flags one called without a stamp", () => {
    const ts = [
      "async function insertSteps(db: Db) {",
      '  await db.insertInto("jobOperationStep").values(rows).execute();',
      "}",
      "async function insertTools(db: Db) {",
      '  await db.insertInto("jobOperationTool").values(rows).execute();',
      "}",
      "export async function copy(db: Db) {",
      "  await insertSteps(db);",
      "  await insertTools(db);",
      "  await stampMethodRevision(db, { root });",
      "}",
      "export async function patch(db: Db) {",
      "  await insertTools(db);",
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([[5, "insertTools: jobOperationTool"]]);
  });

  it("allows a floor write marked as execution state", () => {
    const ts = [
      "export async function complete(client: Client) {",
      "  // execution-state write",
      "  await client",
      '    .from("jobOperation")',
      '    .update({ status: "Done" })',
      '    .eq("id", id);',
      "  // execution-state write",
      "  await sql`",
      '    UPDATE "jobMaterial" SET "quantityIssued" = 1`.execute(db);',
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([]);
  });

  it("allows the rows of a method deleted in the same transaction", () => {
    const ts = [
      "async function discard(trx: Tx) {",
      "  // deleted with its method",
      "  await trx",
      '    .deleteFrom("methodMaterial")',
      '    .where("makeMethodId", "in", ids)',
      "    .execute();",
      '  await trx.deleteFrom("makeMethod").where("id", "in", ids).execute();',
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([]);
  });

  it("flags a component that writes a method row with the client", () => {
    const tsx = [
      "export function InspectorStep() {",
      '  const save = () => carbon.from("methodOperationStep").update({ name });',
      "}"
    ].join("\n");
    expect(
      scan(tsx, "apps/erp/app/modules/items/ui/MethodEditor/InspectorStep.tsx")
    ).toEqual([[2, "InspectorStep: methodOperationStep"]]);
  });

  it("ignores tables that are not a method's and reads of method tables", () => {
    const ts = [
      "export async function other(db: Db) {",
      '  await db.updateTable("job").set({ status }).execute();',
      '  await client.from("jobOperation").select("id");',
      "}"
    ].join("\n");
    expect(scan(ts)).toEqual([]);
  });
});
