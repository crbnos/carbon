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
      "export function BillOfProcess() {",
      '  const save = () => carbon.from("methodOperationStep").update({ name });',
      "}"
    ].join("\n");
    expect(
      scan(tsx, "apps/erp/app/modules/items/ui/Item/BillOfProcess.tsx")
    ).toEqual([[2, "BillOfProcess: methodOperationStep"]]);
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
