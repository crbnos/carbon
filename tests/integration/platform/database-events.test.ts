// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The contract of util.send_inngest_event, which every database trigger and
// sweeper uses to reach Inngest. It holds for any transport (pg_net today, the
// outbox next): the tests see only what arrives at the event API.

import { createJob, USER } from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import {
  type DatabaseEvent,
  startDatabaseEventSink
} from "@tests/helpers/database-events";
import { localDatabaseUrl } from "@tests/helpers/database-url";
import { expect, test } from "@tests/helpers/test";
import { Client } from "pg";
import { afterAll, beforeAll, describe } from "vitest";

const SETTLE_MS = 3_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const send = (pg: Client, name: string, data: unknown) =>
  pg.query("SELECT util.send_inngest_event($1, $2::jsonb)", [
    name,
    data === null ? null : JSON.stringify(data)
  ]);

describe("util.send_inngest_event", () => {
  let control: Client;
  let sink: Awaited<ReturnType<typeof startDatabaseEventSink>>;
  const name = (label: string) => `test/database-events.${label}.${testId()}`;

  beforeAll(async () => {
    control = new Client({ connectionString: localDatabaseUrl() });
    await control.connect();
    sink = await startDatabaseEventSink(control);
  });
  afterAll(async () => {
    await sink.close();
    await control.end();
  });

  test("a committed event reaches the event API as its name and data", async ({
    pg
  }) => {
    const event = name("committed");
    await send(pg, event, { a: 1, nested: { b: [true, "x"] } });
    const got = await sink.next(event);
    expect({ name: got.name, data: got.data }).toEqual({
      name: event,
      data: { a: 1, nested: { b: [true, "x"] } }
    });
  });

  test("null data arrives as an empty object", async ({ pg }) => {
    const event = name("null-data");
    await send(pg, event, null);
    expect((await sink.next(event)).data).toEqual({});
  });

  test("is sent after the commit, not before", async ({ pg }) => {
    const event = name("after-commit");
    await pg.query("BEGIN");
    await send(pg, event, {});
    await sleep(SETTLE_MS);
    expect(sink.named(event)).toEqual([]);
    const committedAt = Date.now();
    await pg.query("COMMIT");
    expect((await sink.next(event)).receivedAt).toBeGreaterThanOrEqual(
      committedAt
    );
  });

  test("a rolled-back event is never sent", async ({ pg }) => {
    const event = name("rolled-back");
    const sentinel = name("rolled-back-sentinel");
    await pg.query("BEGIN");
    await send(pg, event, {});
    await pg.query("ROLLBACK");
    // An event committed after it arrives; the rolled-back one never does.
    await send(pg, sentinel, {});
    await sink.next(sentinel);
    await sleep(SETTLE_MS);
    expect(sink.named(event)).toEqual([]);
  });

  test("arrives within a few seconds of the commit", async ({ pg }) => {
    // The event queue's doorbell depends on this: a wake that waits for a
    // minute-long sweep delays every webhook and workflow behind it.
    const event = name("latency");
    const committedAt = Date.now();
    await send(pg, event, {});
    const got: DatabaseEvent = await sink.next(event);
    expect(got.receivedAt - committedAt).toBeLessThan(5_000);
  });

  test("the caller's write commits when the event API refuses the event", async ({
    pg
  }) => {
    const event = name("refused");
    sink.respondWith(500);
    try {
      await pg.query("BEGIN");
      await send(pg, event, {});
      const { rows } = await pg.query<{ ok: number }>("SELECT 1 AS ok");
      await pg.query("COMMIT");
      expect(rows).toEqual([{ ok: 1 }]);
      await sleep(SETTLE_MS);
    } finally {
      sink.respondWith(200);
    }
  });

  test("the caller's write commits with no event API configured", async ({
    pg
  }) => {
    // Whether such an event is dropped or sent once one is configured is up
    // to the transport: pg_net drops it, the outbox keeps it.
    await sink.unconfigure();
    try {
      await pg.query("BEGIN");
      await send(pg, name("unconfigured"), {});
      await pg.query("COMMIT");
    } finally {
      await sink.reconfigure();
    }
  });

  test("completing a job with an assignee notifies through the event API", async ({
    company,
    db
  }) => {
    // A real caller: the job table's event trigger, not a direct call.
    const { jobId } = await createJob(company, "notify");
    await db
      .updateTable("job")
      .set({ assignee: USER })
      .where("id", "=", jobId)
      .execute();
    await db
      .updateTable("job")
      .set({ status: "Completed" })
      .where("id", "=", jobId)
      .execute();
    const deadline = Date.now() + 10_000;
    let got: DatabaseEvent | undefined;
    while (!got && Date.now() < deadline) {
      got = sink
        .named("carbon/notify")
        .find((e) => e.data.documentId === jobId);
      if (!got) await sleep(50);
    }
    expect(got?.data).toMatchObject({
      companyId: company.companyId,
      documentId: jobId,
      event: "job-completed",
      from: "system"
    });
  });
});
