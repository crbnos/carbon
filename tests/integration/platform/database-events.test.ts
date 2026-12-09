// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The contract of util.send_inngest_event, which every database trigger and
// sweeper uses to reach Inngest. It holds for both transports, pg_net and the
// outbox: the tests see only what arrives at the event API.

import {
  MAX_ATTEMPTS,
  pruneEventOutbox,
  reportEventOutboxFailures
} from "@carbon/jobs/event-outbox";
import { createJob, USER } from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import {
  type DatabaseEvent,
  startDatabaseEventSink,
  type Transport
} from "@tests/helpers/database-events";
import { localDatabaseUrl } from "@tests/helpers/database-url";
import { expect, test } from "@tests/helpers/test";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe } from "vitest";

const SETTLE_MS = 3_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const send = (pg: Client, name: string, data: unknown) =>
  pg.query("SELECT util.send_inngest_event($1, $2::jsonb)", [
    name,
    data === null ? null : JSON.stringify(data)
  ]);

const name = (label: string) => `test/database-events.${label}.${testId()}`;

describe.each<Transport>(["pg_net", "outbox"])(
  "util.send_inngest_event over %s",
  (transport) => {
    let control: Client;
    let sink: Awaited<ReturnType<typeof startDatabaseEventSink>>;

    beforeAll(async () => {
      control = new Client({ connectionString: localDatabaseUrl() });
      await control.connect();
      sink = await startDatabaseEventSink(control, transport);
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
  }
);

// What the outbox adds: pg_net sent once and lost what failed.
describe("the outbox relay", () => {
  let control: Client;
  beforeAll(async () => {
    control = new Client({ connectionString: localDatabaseUrl() });
    await control.connect();
  });
  afterAll(() => control.end());

  test("sends a refused event again once the event API accepts it", async ({
    pg
  }) => {
    const sink = await startDatabaseEventSink(control, "outbox");
    try {
      const event = name("retried");
      sink.respondWith(500);
      await send(pg, event, { n: 1 });
      while (sink.refusals() === 0) await sleep(50);
      expect(sink.named(event)).toEqual([]);
      sink.respondWith(200);
      // The first retry comes 2 s after the refusal.
      expect((await sink.next(event, 15_000)).data).toEqual({ n: 1 });
      const { rows } = await pg.query(
        `SELECT 1 FROM util."eventOutbox" WHERE name = $1`,
        [event]
      );
      expect(rows).toEqual([]);
    } finally {
      await sink.close();
    }
  });

  test("two relays on one table send each event once", async ({ pg }) => {
    const sink = await startDatabaseEventSink(control, "outbox");
    const second = sink.startAnotherRelay();
    try {
      const events = Array.from({ length: 300 }, (_, i) => name(`pair-${i}`));
      await pg.query("BEGIN");
      for (const event of events) await send(pg, event, {});
      await pg.query("COMMIT");
      await Promise.all(events.map((event) => sink.next(event, 20_000)));
      await sleep(SETTLE_MS);
      expect(events.filter((event) => sink.named(event).length !== 1)).toEqual(
        []
      );
    } finally {
      await second.stop();
      await sink.close();
    }
  });

  test("an event the event API refuses does not hold back the rest of its batch", async ({
    pg
  }) => {
    const poison = name("poison");
    const sink = await startDatabaseEventSink(control, "outbox", {
      wrapSend: (send) => async (events) => {
        if (events.some((e) => e.name === poison)) throw new Error("400");
        await send(events);
      }
    });
    try {
      const good = Array.from({ length: 5 }, (_, i) => name(`beside-${i}`));
      await pg.query("BEGIN");
      await send(pg, good[0], {});
      await send(pg, poison, {});
      for (const event of good.slice(1)) await send(pg, event, {});
      await pg.query("COMMIT");
      await Promise.all(good.map((event) => sink.next(event, 10_000)));
      const { rows } = await pg.query(
        `SELECT name, "lastError" FROM util."eventOutbox" WHERE name LIKE 'test/database-events.%'`
      );
      expect(rows).toEqual([{ name: poison, lastError: "Error: 400" }]);
    } finally {
      await sink.close();
    }
  });

  test("large events go in more than one request", async ({ pg }) => {
    const sizes: number[] = [];
    const sink = await startDatabaseEventSink(control, "outbox", {
      wrapSend: (send) => async (events) => {
        sizes.push(Buffer.byteLength(JSON.stringify(events)));
        await send(events);
      }
    });
    try {
      const events = Array.from({ length: 4 }, (_, i) => name(`large-${i}`));
      const blob = "x".repeat(100 * 1024);
      await pg.query("BEGIN");
      for (const event of events) await send(pg, event, { blob });
      await pg.query("COMMIT");
      await Promise.all(events.map((event) => sink.next(event, 10_000)));
      expect(sizes.length).toBeGreaterThan(1);
      expect(Math.max(...sizes)).toBeLessThan(256 * 1024);
    } finally {
      await sink.close();
    }
  });

  test("an event sent but not recorded as sent goes again with the same id", async ({
    pg
  }) => {
    // The relay dies between Inngest's answer and the DELETE. Inngest drops
    // the second send by its id; this receiver keeps both to show the id.
    let failAfterSend = true;
    const sink = await startDatabaseEventSink(control, "outbox", {
      wrapSend: (send) => async (events) => {
        await send(events);
        if (failAfterSend) {
          failAfterSend = false;
          throw new Error("lost the connection after sending");
        }
      }
    });
    try {
      const event = name("resent");
      await send(pg, event, {});
      const deadline = Date.now() + 15_000;
      while (sink.named(event).length < 2 && Date.now() < deadline) {
        await sleep(50);
      }
      const [first, again] = sink.named(event);
      expect(first?.id).toEqual(expect.any(String));
      expect(again?.id).toBe(first?.id);
    } finally {
      await sink.close();
    }
  });
});

describe("dead-lettered events", () => {
  let control: Client;
  let db: Kysely<any>;
  beforeAll(async () => {
    control = new Client({ connectionString: localDatabaseUrl() });
    await control.connect();
    db = new Kysely({
      dialect: new PostgresDialect({
        pool: new Pool({ connectionString: localDatabaseUrl(), max: 2 })
      })
    });
  });
  afterAll(async () => {
    await control.query(
      `DELETE FROM util."eventOutbox" WHERE name LIKE 'test/database-events.%'`
    );
    await db.destroy();
    await control.end();
  });

  /** Writes a row straight to the outbox, with the given columns set. */
  const insert = async (event: string, columns: Record<string, unknown>) => {
    const keys = Object.keys(columns);
    const { rows } = await control.query<{ id: string }>(
      `INSERT INTO util."eventOutbox" (name, data${keys.map((k) => `, "${k}"`).join("")})
       VALUES ($1, '{}'${keys.map((_, i) => `, $${i + 2}`).join("")}) RETURNING id`,
      [event, ...Object.values(columns)]
    );
    return rows[0]!.id;
  };
  const row = async (id: string) =>
    (
      await control.query(
        `SELECT attempts, "failedAt", "alertedAt", "lastError" FROM util."eventOutbox" WHERE id = $1`,
        [id]
      )
    ).rows[0];

  test("an event refused for the last time is dead-lettered and not sent again", async () => {
    const event = name("dead");
    const sink = await startDatabaseEventSink(control, "outbox", {
      wrapSend: (send) => async (events) => {
        if (events.some((e) => e.name === event)) throw new Error("refused");
        await send(events);
      }
    });
    try {
      const id = await insert(event, { attempts: MAX_ATTEMPTS - 1 });
      const deadline = Date.now() + 10_000;
      while (!(await row(id))?.failedAt && Date.now() < deadline) {
        await sleep(100);
      }
      // Due again, as if its backoff had run out: only failedAt keeps the
      // relay (polling every 500 ms) from claiming it.
      await control.query(
        `UPDATE util."eventOutbox" SET "availableAt" = now() WHERE id = $1`,
        [id]
      );
      await sleep(2_000);
      expect(await row(id)).toMatchObject({
        attempts: MAX_ATTEMPTS,
        failedAt: expect.any(Date),
        lastError: "Error: refused"
      });
    } finally {
      await sink.close();
    }
  });

  test("a dead-lettered event is reported once", async () => {
    const id = await insert(name("reported"), {
      attempts: MAX_ATTEMPTS,
      failedAt: new Date()
    });
    const first = await reportEventOutboxFailures(db);
    expect(first.dead.map((e) => e.id)).toContain(id);
    expect((await row(id)).alertedAt).toEqual(expect.any(Date));
    const again = await reportEventOutboxFailures(db);
    expect(again.dead.map((e) => e.id)).not.toContain(id);
  });

  test("an event nothing has claimed for ten minutes is reported as stalled", async () => {
    const id = await insert(name("stalled"), {
      availableAt: new Date(Date.now() - 11 * 60_000)
    });
    try {
      expect((await reportEventOutboxFailures(db)).stalledSince).not.toBeNull();
    } finally {
      await control.query(`DELETE FROM util."eventOutbox" WHERE id = $1`, [id]);
    }
    expect((await reportEventOutboxFailures(db)).stalledSince).toBeNull();
  });

  test("dead-lettered events are deleted after 30 days, and not before", async () => {
    const day = 24 * 60 * 60_000;
    const old = await insert(name("old"), {
      failedAt: new Date(Date.now() - 31 * day),
      alertedAt: new Date()
    });
    const failedAt = new Date(Date.now() - day);
    const recent = await insert(name("recent"), {
      failedAt,
      alertedAt: new Date()
    });
    await pruneEventOutbox(db);
    expect(await row(old)).toBeUndefined();
    expect((await row(recent))?.failedAt).toEqual(failedAt);
  });
});
