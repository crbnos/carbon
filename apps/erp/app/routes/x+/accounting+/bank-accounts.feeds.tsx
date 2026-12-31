// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import {
  connectBankFeedAccount,
  createBankLink,
  disconnectBank,
  finishBankLink,
  getBankFeeds,
  listBankFeedAccounts,
  previewBankFeedAccount,
  requestBankFeedSync,
  resolveBankFeedReview,
  unlinkBankFeed
} from "@carbon/ee/banking.server";
import { getAppUrl } from "@carbon/env";
import { isServiceError } from "@carbon/errors";
import { validationError, validator } from "@carbon/form";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  bankFeedAction,
  bankFeedGate
} from "~/modules/accounting/accounting.models";
import { serviceContext } from "~/modules/service-context.server";
import { moduleMeta } from "~/utils/meta";

export { RouteErrorBoundary as ErrorBoundary } from "@carbon/react/ErrorBoundary";
export { default } from "~/modules/accounting/ui/BankAccounts/BankFeeds.ee";

export const meta = moduleMeta("Bank Feeds");
const logger = getLogger("erp", "accounting", "bank-feeds");

async function authorizeFeed(
  request: Request,
  intent: Parameters<typeof bankFeedGate>[0]
) {
  const auth = await authorize(request, bankFeedGate(intent));
  if (auth.caller !== "session" || auth.role !== "employee") {
    throw new Response("An employee session is required.", { status: 403 });
  }
  return {
    companyId: auth.companyId,
    userId: auth.userId,
    db: serviceContext(auth).asSystem.pg
  };
}

export async function loader({ request }: LoaderFunctionArgs) {
  const ctx = await authorizeFeed(request, "view");
  return getBankFeeds(ctx);
}

async function queueSync(
  companyId: string,
  feedId: string,
  connected: boolean
) {
  try {
    await trigger("bank-feed-sync", { companyId, feedId });
    return {
      intent: "sync" as const,
      success: true,
      connected,
      message: connected ? "Feed connected. Sync queued." : "Sync queued."
    };
  } catch (error) {
    logger.error("Could not queue a bank feed sync", {
      companyId,
      feedId,
      error
    });
    return {
      intent: "sync" as const,
      success: false,
      connected,
      message: connected
        ? "Feed connected. Select Sync now to start the first sync."
        : "Could not queue the sync. Try again."
    };
  }
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(bankFeedAction).request(args);
  // Never echo a submitted Plaid token in a validation error.
  if ("invalid" in input) return validationError(input.invalid.data);
  const command = input.data;
  const ctx = await authorizeFeed(args.request, command.intent);
  try {
    switch (command.intent) {
      case "link": {
        const token = await createBankLink(ctx, {
          origin: getAppUrl(),
          connectionId: command.connectionId
        });
        return data(
          {
            intent: "link" as const,
            token,
            connectionId: command.connectionId
          },
          { headers: { "Cache-Control": "private, no-store" } }
        );
      }
      case "exchange":
      case "repair": {
        const connectionId = await finishBankLink(ctx, command);
        return { intent: command.intent, connectionId } as const;
      }
      case "accounts":
        return {
          intent: "accounts" as const,
          accounts: await listBankFeedAccounts(ctx, command.connectionId),
          connectionId: command.connectionId
        };
      case "preview":
        return {
          intent: "preview" as const,
          preview: await previewBankFeedAccount(ctx, command),
          mapping: command
        };
      case "connect": {
        const id = await connectBankFeedAccount(ctx, command);
        return await queueSync(ctx.companyId, id, true);
      }
      case "sync":
        await requestBankFeedSync(ctx, command.feedId);
        return await queueSync(ctx.companyId, command.feedId, false);
      case "unlink":
        await unlinkBankFeed(ctx, command.feedId);
        return {
          intent: command.intent,
          success: true,
          message: "Feed unlinked."
        } as const;
      case "disconnect":
        await disconnectBank(ctx, command.connectionId);
        return {
          intent: command.intent,
          success: true,
          message: "Bank disconnected."
        } as const;
      case "resolve":
        await resolveBankFeedReview(ctx, command);
        return {
          intent: command.intent,
          success: true,
          message: "Review recorded."
        } as const;
    }
  } catch (error) {
    const refusal = isServiceError(error) && error.category !== "internal";
    // The SDK and provider can include credentials in errors. Log only the operation.
    logger.error("Bank feed request failed", {
      companyId: ctx.companyId,
      intent: command.intent,
      category: refusal ? error.category : "internal"
    });
    return {
      intent: "error" as const,
      success: false,
      message: refusal
        ? error.message
        : "Could not complete the bank feed request."
    };
  }
}
