// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// A quality document's approval request, decided by the approver its rule
// names. The author who asked is told after the decision commits.

import { NotificationEvent } from "@packages/notifications/src";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import * as quality from "~/modules/quality/quality.server";

const DOCUMENTS = { "quality.qualityDocuments": "all" } as const;

/** A Draft document its author asked `USER`, the rule's approver, to approve. */
async function waitingDocument(company: Company) {
  const id = `${company.prefix}-qd`;
  const author = `${company.prefix}-author`;
  const requestId = `${company.prefix}-request`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("user")
      .values({
        id: author,
        email: `${author}@acme.com`,
        firstName: "Ada",
        lastName: "Author"
      })
      .execute();
    await trx
      .insertInto("approvalRule")
      .values({
        documentType: "qualityDocument",
        approverGroupIds: [USER],
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("qualityDocument")
      .values({
        id,
        name: "Torque procedure",
        version: 1,
        status: "Draft",
        companyId: company.companyId,
        createdBy: author
      })
      .execute();
    await trx
      .insertInto("approvalRequest")
      .values({
        id: requestId,
        documentType: "qualityDocument",
        documentId: id,
        requestedBy: author,
        companyId: company.companyId,
        createdBy: author
      })
      .execute();
  });
  return {
    id,
    author,
    requestId,
    state: async () => ({
      document: (
        await company.db
          .selectFrom("qualityDocument")
          .select("status")
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).status,
      request: (
        await company.db
          .selectFrom("approvalRequest")
          .select("status")
          .where("id", "=", requestId)
          .executeTakeFirstOrThrow()
      ).status
    })
  };
}

test("a rejection leaves the document a Draft and tells its author", async ({
  as,
  company
}) => {
  const { id, author, requestId, state } = await waitingDocument(company);

  const result = await quality.decideQualityDocumentApproval(
    as.employee(DOCUMENTS),
    {
      qualityDocumentId: id,
      approvalRequestId: requestId,
      decision: "Rejected"
    }
  );

  expect(result).toBeOk({ qualityDocumentId: id, decision: "Rejected" });
  expect(await state()).toEqual({ document: "Draft", request: "Rejected" });
  expect(
    receivedEvents({ companyId: company.companyId, documentId: id })
  ).toContainEqual({
    name: "carbon/notify",
    data: expect.objectContaining({
      event: NotificationEvent.ApprovalRejected,
      recipient: { type: "user", userId: author }
    })
  });
});

test("an approval makes the document Active even when its author cannot be told", async ({
  as,
  company
}) => {
  const { id, requestId, state } = await waitingDocument(company);

  const result = await refusingEvents({ companyId: company.companyId }, () =>
    quality.decideQualityDocumentApproval(as.employee(DOCUMENTS), {
      qualityDocumentId: id,
      approvalRequestId: requestId,
      decision: "Approved"
    })
  );

  expect(result).toBeOk({ qualityDocumentId: id, decision: "Approved" });
  expect(await state()).toEqual({ document: "Active", request: "Approved" });
});
