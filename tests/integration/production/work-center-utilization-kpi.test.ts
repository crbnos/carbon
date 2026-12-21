// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"TZ":"America/Los_Angeles"}

// The Work Center Utilization card on the production dashboard adds up every
// timer of the period. PostgREST answers a read with at most 1,000 rows, so a
// read that is not paged drops the oldest timers of a busy period without an
// error, and the card shows less time than was worked. The file runs west of
// UTC: a period's end read without its zone moves by the server's offset.

import {
  createJob,
  createWorkCenter,
  seed,
  USER
} from "@tests/helpers/company";
import { employeeSession } from "@tests/helpers/session";
import { localEnv } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterAll, beforeAll, vi } from "vitest";
import { loader } from "~/routes/api+/production.kpi.$key";

// The gateway knows the local stack's anonymous key, not the stub the app holds.
beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const headers = new Headers(init?.headers);
    if (headers.get("apikey") === "test") {
      headers.set("apikey", localEnv().SUPABASE_ANON_KEY!);
    }
    return network(input, { ...init, headers });
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const HOUR = 60 * 60 * 1000;

test("a period with more than a thousand timers counts the time of every one", async ({
  company
}) => {
  const { operationId } = await createJob(company, "kpi");
  const workCenterId = await createWorkCenter(company);
  // 1,200 half-hour timers back to back from January 1: 600 hours.
  await seed(company, (trx) =>
    sql`
      INSERT INTO "productionEvent"
        ("jobOperationId", "type", "startTime", "endTime", "workCenterId",
         "employeeId", "companyId", "createdBy")
      SELECT ${operationId}, 'Labor',
        '2026-01-01T00:00:00Z'::timestamptz + i * interval '30 minutes',
        '2026-01-01T00:00:00Z'::timestamptz + (i + 1) * interval '30 minutes',
        ${workCenterId}, ${USER}, ${company.companyId}, ${USER}
      FROM generate_series(0, 1199) AS i
    `.execute(trx)
  );
  const { headers } = await employeeSession(company, [
    { module: "Production", page: "production.jobs", level: "View" }
  ]);

  const kpi = await loadJanuary(headers);

  expect(kpi).toEqual({
    data: [{ key: `${company.prefix} bench`, value: 600 * HOUR }],
    previousPeriodData: []
  });
});

test("a timer still running counts up to the end of a period that is over", async ({
  company
}) => {
  const { operationId } = await createJob(company, "kpi-running");
  const workCenterId = await createWorkCenter(company);
  // Started on the last day of January and never stopped: 24 hours of it
  // fall inside January.
  await seed(company, (trx) =>
    trx
      .insertInto("productionEvent")
      .values({
        jobOperationId: operationId,
        type: "Labor",
        startTime: "2026-01-31T00:00:00Z",
        endTime: null,
        workCenterId,
        employeeId: USER,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const { headers } = await employeeSession(company, [
    { module: "Production", page: "production.jobs", level: "View" }
  ]);

  expect(await loadJanuary(headers)).toEqual({
    data: [{ key: `${company.prefix} bench`, value: 24 * HOUR }],
    previousPeriodData: []
  });
});

test("a timer across the start of the period counts its part in each period", async ({
  company
}) => {
  const { operationId } = await createJob(company, "kpi-across");
  const workCenterId = await createWorkCenter(company);
  // Noon on Dec 31 to noon on Jan 1: 12 hours in December, the previous
  // period, and 12 in January.
  await seed(company, (trx) =>
    trx
      .insertInto("productionEvent")
      .values({
        jobOperationId: operationId,
        type: "Labor",
        startTime: "2025-12-31T12:00:00Z",
        endTime: "2026-01-01T12:00:00Z",
        workCenterId,
        employeeId: USER,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const { headers } = await employeeSession(company, [
    { module: "Production", page: "production.jobs", level: "View" }
  ]);

  expect(await loadJanuary(headers)).toEqual({
    data: [{ key: `${company.prefix} bench`, value: 12 * HOUR }],
    previousPeriodData: [{ key: `${company.prefix} bench`, value: 12 * HOUR }]
  });
});

/** The card for January 2026, as the dashboard asks for it. */
function loadJanuary(headers: HeadersInit) {
  return loader({
    request: new Request(
      "http://localhost/api/production/kpi/utilization?start=2026-01-01T00:00:00&end=2026-02-01T00:00:00&interval=month",
      { headers }
    ),
    params: { key: "utilization" },
    context: {}
  } as never);
}
