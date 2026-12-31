// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getAi } from "@carbon/ee/ai.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { chatRequest } from "~/modules/agent/agent.models";
import { startAgentTurn } from "~/modules/agent/agent.server";
import { streamChat } from "~/modules/agent/agent.service";
import { serviceContext } from "~/modules/service-context.server";
import { getDatabaseClient } from "~/services/database.server";

/**
 * A refusal is a status with a plain-text reason the panel shows; the answer
 * streams back as server-sent AG-UI events.
 */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(chatRequest).request(args);
  if ("invalid" in input) {
    throw new Response("Invalid request", { status: 400 });
  }
  const auth = await authorize(args.request);

  // The plan and the company's AI settings decide here, before the question is saved.
  const ai = await getAi(getCarbonServiceRole(), auth.companyId);
  const model = ai.model("agentChat", input.data.threadId);
  if (model.kind === "off") {
    throw new Response(model.reason, { status: 409 });
  }

  const turn = await startAgentTurn(serviceContext(auth), input.data);
  if (turn.isErr()) {
    throw new Response(turn.error.message, { status: turn.error.status });
  }

  return streamChat(auth.client, getDatabaseClient(), {
    ai,
    model,
    companyId: auth.companyId,
    userId: auth.userId,
    threadId: input.data.threadId,
    runId: input.data.runId,
    history: turn.value.history,
    context: input.data.context,
    isNewQuestion: turn.value.isNewQuestion,
    abortSignal: args.request.signal
  });
}
