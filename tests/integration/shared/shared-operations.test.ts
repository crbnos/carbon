// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What the published shared operations write, and refuse, read back from the
// rows. No Slack, Stripe, Jira or Linear is reachable here: each operation is
// seen as it is without one.

import {
  type Company,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as shared from "~/modules/shared/shared.server";

describe("assigning a job", () => {
  const assigneeOf = async (company: Company, jobId: string) =>
    (
      await company.db
        .selectFrom("job")
        .select("assignee")
        .where("id", "=", jobId)
        .executeTakeFirstOrThrow()
    ).assignee;

  test("tells the new assignee", async ({ as, company }) => {
    const { jobId } = await createJob(company);

    const result = await shared.assignRecord(as.employee({}), {
      table: "job",
      id: jobId,
      assignee: USER
    });

    expect(result).toBeOk({ id: jobId });
    expect(await assigneeOf(company, jobId)).toBe(USER);
    expect(
      receivedEvents({ companyId: company.companyId, documentId: jobId })
    ).toContainEqual({
      name: "carbon/notify",
      data: expect.objectContaining({
        recipient: { type: "user", userId: USER }
      })
    });
  });

  test("keeps the assignment, and says so, when the assignee cannot be told", async ({
    as,
    company
  }) => {
    const { jobId } = await createJob(company);

    const result = await refusingEvents({ companyId: company.companyId }, () =>
      shared.assignRecord(as.employee({}), {
        table: "job",
        id: jobId,
        assignee: USER
      })
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to notify user"
    });
    expect(await assigneeOf(company, jobId)).toBe(USER);
  });
});

describe("an issue from Slack", () => {
  const form = {
    slackUserId: "U0123",
    title: "Burr on bracket",
    description: "Found at receiving",
    nonConformanceTypeId: "any-type",
    priority: "High" as const
  };
  const issuesOf = (company: Company) =>
    company.db
      .selectFrom("nonConformance")
      .select("id")
      .where("companyId", "=", company.companyId)
      .execute();

  test("is refused, opening nothing, for a company with no Slack connection", async ({
    as,
    company
  }) => {
    const result = await shared.createIssueFromSlack(as.system(), form);

    expect(result).toBeRefused({
      category: "notFound",
      message: "Slack integration not found for this workspace."
    });
    expect(await issuesOf(company)).toEqual([]);
  });

  test("is refused, opening nothing, when the Slack connection's token cannot be read", async ({
    as,
    company
  }) => {
    // An Active connection with no token in the vault.
    await seedBatch(company, (trx) =>
      trx
        .insertInto("integrationConnection")
        .values({
          id: `${company.prefix}-slack`,
          companyId: company.companyId,
          pieceName: "slack",
          name: "Acme workspace",
          metadata: JSON.stringify({ channel_id: "C0123" }),
          createdBy: USER
        })
        .execute()
    );

    const result = await shared.createIssueFromSlack(as.system(), form);

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to read the Slack connection"
    });
    expect(await issuesOf(company)).toEqual([]);
  });
});

describe("Stripe Connect onboarding", () => {
  test("is unavailable while the integration is switched off, and records no account", async ({
    as,
    company
  }) => {
    const result = await shared.startStripeConnectOnboarding(
      as.employee({ "settings.integrations": "all" }),
      { origin: "https://app.example.com" }
    );

    expect(result).toBeRefused({
      category: "unavailable",
      message: "Stripe Connect isn't available on this platform."
    });
    expect(
      await company.db
        .selectFrom("companyIntegration")
        .select("id")
        .where("id", "=", "stripe-connect")
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([]);
  });
});

describe("unlinking an issue's action task", () => {
  const ISSUES = { "quality.issues": "all" } as const;
  // One action id in both companies: the unlink must stay in its own.
  const taskOf = (company: Company) => `${company.prefix}-task`;
  const linkBoth = async (company: Company, actionId: string) => {
    await seedBatch(company, (trx) =>
      trx
        .insertInto("externalIntegrationMapping")
        .values(
          ["jira", "linear"].map((integration) => ({
            entityType: "nonConformanceActionTask",
            entityId: actionId,
            integration,
            externalId: `${company.prefix}-${integration}`,
            companyId: company.companyId,
            createdBy: USER
          }))
        )
        .execute()
    );
  };
  const linksOf = async (company: Company) =>
    (
      await company.db
        .selectFrom("externalIntegrationMapping")
        .select("integration")
        .where("companyId", "=", company.companyId)
        .orderBy("integration")
        .execute()
    ).map((row) => row.integration);
  const input = (actionId: string) => ({
    entityType: "nonConformanceActionTask" as const,
    actionId
  });

  test("from Jira drops its Jira link only, in its own company", async ({
    as,
    company,
    otherCompany
  }) => {
    const actionId = taskOf(company);
    await linkBoth(company, actionId);
    await linkBoth(otherCompany, actionId);

    const result = await shared.unlinkJiraIssue(
      as.employee(ISSUES),
      input(actionId)
    );

    expect(result).toBeOk({ actionId });
    expect(await linksOf(company)).toEqual(["linear"]);
    expect(await linksOf(otherCompany)).toEqual(["jira", "linear"]);
  });

  test("from Linear drops its Linear link only, in its own company", async ({
    as,
    company,
    otherCompany
  }) => {
    const actionId = taskOf(company);
    await linkBoth(company, actionId);
    await linkBoth(otherCompany, actionId);

    const result = await shared.unlinkLinearIssue(
      as.employee(ISSUES),
      input(actionId)
    );

    expect(result).toBeOk({ actionId });
    expect(await linksOf(company)).toEqual(["jira"]);
    expect(await linksOf(otherCompany)).toEqual(["jira", "linear"]);
  });
});
