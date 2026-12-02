// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { async } from "@carbon/utils/async";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { captureWorkEvent, trackWorkEvent, workEventRequest } from "./capture";
import type { WorkEventName, WorkEvents } from "./events";

// Read once, at import.
vi.hoisted(() => {
  vi.stubEnv("POSTHOG_API_HOST", "https://us.i.posthog.com");
  vi.stubEnv("POSTHOG_PROJECT_PUBLIC_KEY", "phc_test");
  vi.stubEnv("CONTROLLED_ENVIRONMENT", "");
});

afterAll(() => vi.unstubAllEnvs());

const env = {
  POSTHOG_API_HOST: "https://us.i.posthog.com",
  POSTHOG_PROJECT_PUBLIC_KEY: "phc_test",
  CONTROLLED_ENVIRONMENT: false
};

const released = {
  companyId: "co_1",
  userId: "user_1",
  jobId: "job_1",
  priorStatus: "Draft",
  source: "erp" as const
};

const releasedWith = (overrides: Partial<typeof env>) =>
  workEventRequest("job_released", released, undefined, {
    ...env,
    ...overrides
  });

function requestOf<E extends WorkEventName>(
  event: E,
  payload: WorkEvents[E],
  discriminator?: string
) {
  const request = workEventRequest(event, payload, { discriminator }, env);
  if ("sent" in request) throw new Error("expected a request");
  return request;
}

describe("workEventRequest", () => {
  it("sends the work, keyed on its actor and grouped by its company and module", () => {
    expect(requestOf("job_released", released)).toEqual({
      // The path posthog-js ingests through.
      url: "https://us.i.posthog.com/e/",
      body: {
        api_key: "phc_test",
        event: "job_released",
        distinct_id: "user_1",
        uuid: "ed5d35b5-14a4-5a25-aca2-1226c8b4faaf",
        timestamp: expect.any(String),
        // userId is carried by distinct_id, not duplicated here.
        properties: {
          jobId: "job_1",
          priorStatus: "Draft",
          source: "erp",
          companyId: "co_1",
          module: "production",
          work_event: true,
          $groups: { company: "co_1" }
        }
      }
    });
  });

  // PostHog's guidance for events with no actor: a company-scoped id with
  // person processing off.
  it("sends work with no actor as the company's, with person processing off", () => {
    const { body } = requestOf("quote_accepted", {
      companyId: "co_1",
      userId: null,
      quoteId: "quote_1",
      salesOrderId: "so_1",
      acceptedBy: "portal"
    });
    expect(body.distinct_id).toBe("company:co_1");
    expect(body.properties).toMatchObject({ $process_person_profile: false });
  });

  // new URL("/e/", "https://proxy/ingest") would drop "/ingest" and send every
  // event to a 404 that capture can never report.
  it.each([
    ["https://proxy.example.com/ingest", "https://proxy.example.com/ingest/e/"],
    ["https://us.i.posthog.com/", "https://us.i.posthog.com/e/"]
  ])("posts to %s as %s", (POSTHOG_API_HOST, url) => {
    expect(releasedWith({ POSTHOG_API_HOST })).toMatchObject({ url });
  });

  it.each([
    ["no api host", { POSTHOG_API_HOST: "" }, "disabled"],
    ["no project key", { POSTHOG_PROJECT_PUBLIC_KEY: "" }, "disabled"],
    [
      "a controlled (ITAR) environment",
      { CONTROLLED_ENVIRONMENT: true },
      "controlled_environment"
    ]
  ])("sends nothing with %s", (_, overrides, reason) => {
    expect(releasedWith(overrides)).toEqual({ sent: false, reason });
  });

  it("gives a different id to a different job, and the same id to a repeat", () => {
    const id = (jobId: string) =>
      requestOf("job_released", { ...released, jobId }).body.uuid;
    expect(id("job_1")).toBe(id("job_1"));
    expect(id("job_1")).not.toBe(id("job_2"));
  });

  it("gives each stage of one record its own id, by the discriminator", () => {
    const id = (stage: "gated" | "committed") =>
      requestOf(
        "purchase_order_finalized",
        { companyId: "co_1", userId: "user_1", purchaseOrderId: "po_1", stage },
        stage
      ).body.uuid;
    expect(id("gated")).not.toBe(id("committed"));
  });

  it("separates two postings against the same operation", () => {
    const id = (productionQuantityId: string) =>
      requestOf("production_quantity_reported", {
        companyId: "co_1",
        userId: "user_1",
        jobOperationId: "op_1",
        quantity: 5,
        source: "mes",
        productionQuantityId
      }).body.uuid;
    expect(id("pq_1")).not.toBe(id("pq_2"));
  });
});

describe("captureWorkEvent", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("posts the request and answers its id", async () => {
    const posted: unknown[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      posted.push([url, init.method, JSON.parse(String(init.body)).event]);
      return new Response("ok");
    });
    expect(await captureWorkEvent("job_released", released)).toEqual({
      sent: true,
      eventId: "ed5d35b5-14a4-5a25-aca2-1226c8b4faaf"
    });
    expect(posted).toEqual([
      ["https://us.i.posthog.com/e/", "POST", "job_released"]
    ]);
  });

  it("resolves rather than throwing when PostHog rejects the event", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 400 }))
    );
    await expect(captureWorkEvent("job_released", released)).resolves.toEqual({
      sent: false,
      reason: "failed"
    });
  });

  it("resolves rather than throwing when the network fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      })
    );
    await expect(captureWorkEvent("job_released", released)).resolves.toEqual({
      sent: false,
      reason: "failed"
    });
  });

  it("does not leave an unhandled rejection when fired and forgotten", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      })
    );
    expect(() => trackWorkEvent("job_released", released)).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
  });

  // On a host that freezes the process after the response, the capture must
  // be handed to the host to wait for.
  it("is handed to the host's lifetime hook, and done when that settles", async () => {
    const kept: Promise<unknown>[] = [];
    async.onBackground((work) => kept.push(work));
    let sent = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        sent = true;
        return new Response("ok", { status: 200 });
      })
    );
    trackWorkEvent("job_released", released);
    expect(sent).toBe(false);
    expect(kept).toHaveLength(1);
    await kept[0];
    expect(sent).toBe(true);
    async.onBackground(undefined);
  });
});
