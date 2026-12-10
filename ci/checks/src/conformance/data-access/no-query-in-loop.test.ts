// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { noQueryInLoop } from "./no-query-in-loop";

const lines = (contents: string) =>
  noQueryInLoop.scan("a.service.ts", contents).map(({ line }) => line);

describe("no-query-in-loop", () => {
  it("no-query-in-loop flags a supabase-js query in a for…of body", () => {
    expect(
      lines(`for (const id of ids) {
  await client.from("item").update({ active: false }).eq("id", id);
}`)
    ).toEqual([2]);
  });

  it("flags a Kysely write in a while body and an rpc in a for body", () => {
    expect(
      lines(`while (next) {
  await trx.updateTable("job").set({ status }).where("id", "=", next).execute();
}
for (let i = 0; i < rows.length; i++) {
  await client.rpc("post", { id: rows[i].id });
}`)
    ).toEqual([2, 5]);
  });

  it("flags a query in a per-item array callback", () => {
    expect(
      lines(`await Promise.all(
  updates.map(({ id, sortOrder }) =>
    client.from("step").update({ sortOrder }).eq("id", id)
  )
);`)
    ).toEqual([3]);
  });

  it("passes one query over all the ids", () => {
    expect(
      lines(`const { data, error } = await client.from("item").select("*").in("id", ids);
await trx.updateTable("job").set({ status }).where("id", "in", ids).execute();`)
    ).toEqual([]);
  });

  it("passes a query per batch of ids, per level of a graph walk, or per fixed table", () => {
    expect(
      lines(`for (const batch of chunk(ids, 50)) {
  await db.selectFrom("item").selectAll().where("id", "in", batch).execute();
}
await Promise.all(chunk(ids, 50).map((part) => client.from("item").select("*").in("id", part)));
for (let i = 0; i < rows.length; i += 500) {
  await trx.insertInto("line").values(rows.slice(i, i + 500)).execute();
}
while (frontier.length > 0) {
  const children = await client.from("ledger").select("id").in("parentId", frontier);
  frontier = children.data.map(({ id }) => id);
}
const tables = ["customer", "supplier"] as const;
for (const table of tables) {
  await trx.updateTable(table).set(restamp).execute();
}`)
    ).toEqual([]);
  });

  it("flags a loop over ids gathered from data, or over a list named batch", () => {
    expect(
      lines(`const ids = [...new Set(lines.map((l) => l.itemId))];
for (const id of ids) {
  await client.from("item").select("*").eq("id", id);
}
for (const op of batchOperations) {
  await client.from("jobOperation").update({ status }).eq("id", op.id);
}
for (const id of [...pending]) {
  await client.rpc("close_line", { id });
}`)
    ).toEqual([3, 6, 9]);
  });

  it("passes a .from that is not a table query", () => {
    expect(
      lines(`for (const line of lines) {
  line.status = orderStatus.from("Posted");
}`)
    ).toEqual([]);
  });

  it("passes a list the code chunked before the loop", () => {
    expect(
      lines(`const groups = chunk(ids, 50);
for (const group of groups) {
  await client.from("item").select("*").in("id", group);
}
const parts = await chunkFilterValues(values, options);
for (const part of parts) {
  await client.from("item").select("*").eq("code", part[0]);
}`)
    ).toEqual([]);
  });

  it("passes Array.from, storage writes and a function only declared in a loop", () => {
    expect(
      lines(`for (const file of files) {
  const parts = Array.from(file.name);
  await client.storage.from("private").upload(key(file), file);
  const later = () => client.from("item").select("*");
  handlers.push(later);
}`)
    ).toEqual([]);
  });

  it("passes a query in the loop's own head", () => {
    expect(
      lines(`for (const row of (await client.from("item").select("*")).data ?? []) {
  total += row.quantity;
}`)
    ).toEqual([]);
  });
});
