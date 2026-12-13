// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A suggestion is saved, anonymous unless attributed, and the company's
// suggestion group is told. A notice that cannot be sent never loses the
// suggestion.

import { NotificationEvent } from "@packages/notifications/src";
import { type Company, seedBatch } from "@tests/helpers/company";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { createSuggestion } from "~/modules/resources/resources.server";

/** The company's suggestion group: who is told of a new suggestion. */
async function notifyGroup(company: Company) {
  const groupId = `${company.prefix}-suggestion-group`;
  await seedBatch(company, (trx) =>
    trx
      .updateTable("company")
      .set({ suggestionNotificationGroup: [groupId] })
      .where("id", "=", company.companyId)
      .execute()
  );
  return groupId;
}

const suggestion = {
  suggestion: "Show the due date on the job list",
  emoji: "💡",
  path: "/x/production/jobs",
  // Not under the company's suggestions/ folder: it is dropped.
  attachmentPath: "another-company/suggestions/screenshot.png",
  attributed: false,
  sendToCarbon: false
};

const suggestionsOf = (company: Company) =>
  company.db
    .selectFrom("suggestion")
    .select(["id", "suggestion", "path", "attachmentPath", "userId"])
    .where("companyId", "=", company.companyId)
    .execute();

const notices = (company: Company) =>
  receivedEvents({
    companyId: company.companyId,
    event: NotificationEvent.SuggestionResponse
  }).map(({ data }) => ({
    documentId: data.documentId,
    recipient: data.recipient
  }));

test("saves an anonymous suggestion and tells the company's suggestion group", async ({
  as,
  company
}) => {
  const groupId = await notifyGroup(company);

  const result = await createSuggestion(as.system(), suggestion);

  expect(result).toBeOk({ id: expect.any(String) });
  const { id } = result.unwrap();
  expect(await suggestionsOf(company)).toEqual([
    {
      id,
      suggestion: "Show the due date on the job list",
      path: "/x/production/jobs",
      attachmentPath: null,
      userId: null
    }
  ]);
  expect(notices(company)).toEqual([
    { documentId: id, recipient: { type: "group", groupIds: [groupId] } }
  ]);
});

test("keeps the suggestion when the group cannot be told", async ({
  as,
  company
}) => {
  await notifyGroup(company);

  const result = await refusingEvents({ companyId: company.companyId }, () =>
    createSuggestion(as.system(), suggestion)
  );

  expect(result).toBeOk({ id: expect.any(String) });
  expect(await suggestionsOf(company)).toMatchObject([
    { id: result.unwrap().id, suggestion: suggestion.suggestion }
  ]);
  expect(notices(company)).toEqual([]);
});
