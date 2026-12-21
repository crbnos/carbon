// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// A turn of the in-app assistant saves the caller's question to their own
// thread and answers from the thread that ends with it. A question that
// cannot be saved is refused before anything is answered.

import { type Company, unwrap } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  createAgentThread,
  startAgentTurn
} from "~/modules/agent/agent.server";

const QUESTION = "Which jobs are late this week?";

const questionsOf = async (company: Company, threadId: string) =>
  (
    await company.db
      .selectFrom("agentMessage")
      .innerJoin("agentMessagePart", (join) =>
        join
          .onRef("agentMessagePart.messageId", "=", "agentMessage.id")
          .onRef("agentMessagePart.companyId", "=", "agentMessage.companyId")
      )
      .select(["agentMessage.role", "agentMessagePart.textContent"])
      .where("agentMessage.threadId", "=", threadId)
      .where("agentMessage.companyId", "=", company.companyId)
      .execute()
  ).map((row) => ({ role: row.role, text: row.textContent }));

test("saves a new question and returns the thread ending with it", async ({
  as,
  company
}) => {
  const ctx = as.system();
  const { threadId } = unwrap(await createAgentThread(ctx, {}));

  const result = await startAgentTurn(ctx, { threadId, text: QUESTION });

  expect(result).toBeOk({
    history: [
      {
        id: expect.any(String),
        role: "user",
        parts: [{ type: "text", text: QUESTION }]
      }
    ],
    isNewQuestion: true
  });
  expect(await questionsOf(company, threadId)).toEqual([
    { role: "user", text: QUESTION }
  ]);
});

test("is refused, and answers nothing, when the question cannot be saved", async ({
  as,
  company
}) => {
  const ctx = as.system();
  const { threadId } = unwrap(await createAgentThread(ctx, {}));

  const result = await withRefusedWrites(
    company.db,
    "agentMessage",
    sql`"threadId" = ${sql.lit(threadId)}`,
    () => startAgentTurn(ctx, { threadId, text: QUESTION })
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to save your message"
  });
  expect(await questionsOf(company, threadId)).toEqual([]);
});
