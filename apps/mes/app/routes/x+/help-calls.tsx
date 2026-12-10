// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import {
  getActiveHelpCalls,
  getClosedHelpCalls
} from "@carbon/database/help-call";
import { helpCallStatus } from "@carbon/database/lifecycle";
import { getLogger } from "@carbon/logger";
import { useAction, useRevalidator } from "@carbon/query";
import {
  Badge,
  Button,
  cn,
  helpCallColor,
  helpCallIcon,
  Tabs,
  TabsList,
  TabsTrigger,
  toast
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { LuCheck, LuMapPin, LuRefreshCw, LuUserCheck } from "react-icons/lu";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData, useSearchParams } from "react-router";
import { DateTime } from "#/components";
import Avatar from "#/components/Avatar";
import { WaitTime } from "#/components/HelpCall/WaitTime";
import { MesAppBar, MesQueueHeader } from "#/components/MesAppBar";
import { MesEmptyState } from "#/components/MesEmptyState";
import { userContext } from "#/context";
import type { Handle } from "#/utils/handle";
import { pageMeta } from "#/utils/meta";
import { path } from "#/utils/path";

const logger = getLogger("mes", "help-calls");

export const handle: Handle = {
  realtime: ["helpCall"]
};

export const meta: MetaFunction = () => pageMeta("Help calls");

/** The tabs: the active board, then the two closed histories. */
const TABS = ["Active", "Resolved", "Cancelled"] as const;
type Tab = (typeof TABS)[number];

function tabOf(request: Request): Tab {
  const asked = new URL(request.url).searchParams.get("status");
  return TABS.find((s) => s === asked) ?? "Active";
}

// Neither a failed read nor a missing location is an empty board: the screen
// says which.
const noCalls = {
  calls: [] as BoardCall[],
  loadFailed: false,
  noLocation: false
};

/** What a card shows; a closed call adds who closed it and when. */
type BoardCall = Omit<
  NonNullable<Awaited<ReturnType<typeof getActiveHelpCalls>>["data"]>[number],
  "acknowledgedAt"
> & {
  updatedAt?: string | null;
  resolver?: { fullName: string | null } | null;
};

export async function loader({ context, request }: LoaderFunctionArgs) {
  // Every employee may see the board, but not from a console: the operator's
  // screen calls for help, a supervisor's answers. A notify group member
  // responds without a page grant; the move routes hold the responder rule.
  const { client, companyId } = await authorize(request, {});
  const ctx = context.get(userContext);
  if (ctx?.consoleMode) {
    // A full page load: entering console mode on this page reloads the shell
    // and this loader together, and a client redirect would drop the shell's
    // new console state.
    throw redirect(path.to.authenticatedRoot, {
      headers: { "X-Remix-Reload-Document": "true" }
    });
  }
  const tab = tabOf(request);
  const locationId = ctx?.locationId;
  if (!locationId) return { ...noCalls, tab, noLocation: true };

  const result =
    tab === "Active"
      ? await getActiveHelpCalls(client, { companyId, locationId })
      : await getClosedHelpCalls(client, {
          companyId,
          locationId,
          status: tab
        });
  if (result.error) {
    logger.error("Failed to load help calls", {
      companyId,
      locationId,
      tab,
      error: result.error
    });
    return { ...noCalls, tab, loadFailed: true };
  }
  const calls: BoardCall[] = result.data;
  return { ...noCalls, tab, calls };
}

export default function HelpCallsRoute() {
  const { tab, calls, loadFailed, noLocation } = useLoaderData<typeof loader>();
  const [, setSearchParams] = useSearchParams();
  const revalidator = useRevalidator();
  const { t } = useLingui();
  const title = <Trans>Help calls</Trans>;
  // An acknowledged call has a responder on the way: only Open calls still wait.
  const waiting =
    tab === "Active" ? calls.filter((c) => c.status === "Open").length : 0;
  const tabs: Record<Tab, string> = {
    Active: t`Active`,
    Resolved: t`Resolved`,
    Cancelled: t`Cancelled`
  };
  const empty: Record<Tab, ReactNode> = {
    Active: <Trans>Nobody needs help right now</Trans>,
    Resolved: <Trans>No resolved help calls</Trans>,
    Cancelled: <Trans>No cancelled help calls</Trans>
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <MesAppBar title={title} />
      <MesQueueHeader
        title={title}
        actions={
          waiting > 0 && (
            <Badge variant="red" className="tabular-nums">
              <Trans>{waiting} waiting</Trans>
            </Badge>
          )
        }
      />
      <div className="flex-1 min-h-0 w-full overflow-y-auto scrollbar-thin scrollbar-thumb-accent scrollbar-track-transparent">
        <Tabs
          value={tab}
          onValueChange={(next) =>
            setSearchParams(next === "Active" ? {} : { status: next })
          }
          className="px-4 pt-4"
        >
          <TabsList aria-label={t`Status`}>
            {TABS.map((value) => (
              <TabsTrigger key={value} value={value}>
                {tabs[value]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {calls.length > 0 ? (
          // The floating Help button sits over the bottom right corner: the bottom
          // padding keeps the last card's buttons clear of it.
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-4 p-4 pb-32">
            {calls.map((call) => (
              <HelpCallCard key={call.id} call={call} />
            ))}
          </ul>
        ) : (
          <MesEmptyState
            className="flex-1 w-full h-[calc(100%-var(--header-height)-3.5rem)]"
            icon={loadFailed || noLocation ? "alert" : "inbox"}
            title={
              loadFailed ? (
                <Trans>Failed to load help calls</Trans>
              ) : noLocation ? (
                <Trans>Select a location to see its help calls</Trans>
              ) : (
                empty[tab]
              )
            }
            action={
              loadFailed && (
                <Button
                  size="lg"
                  variant="secondary"
                  leftIcon={<LuRefreshCw />}
                  onClick={() => revalidator.revalidate()}
                >
                  <Trans>Try again</Trans>
                </Button>
              )
            }
          />
        )}
      </div>
    </div>
  );
}

function HelpCallCard({ call }: { call: BoardCall }) {
  const { helpCallReason: reason, caller, acknowledger, resolver } = call;
  const Icon = helpCallIcon(reason?.icon ?? null, "Call");
  const active = helpCallStatus.is("active", call.status);

  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex items-center gap-3">
        <span
          className={cn(
            "flex size-12 shrink-0 items-center justify-center rounded-lg",
            helpCallColor(reason?.color ?? null)
          )}
        >
          <Icon aria-hidden className="size-6" />
        </span>
        <span className="min-w-0 flex-1 truncate text-lg font-semibold">
          {reason?.name}
        </span>
        {active ? (
          <WaitTime since={call.createdAt} className="text-lg font-semibold" />
        ) : (
          <span className="shrink-0 text-sm text-muted-foreground">
            <DateTime
              value={call.updatedAt ?? call.createdAt}
              variant="relative"
            />
          </span>
        )}
      </div>
      <div className="flex items-center gap-3">
        <Avatar
          size="sm"
          name={caller?.fullName ?? undefined}
          path={caller?.avatarUrl}
        />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {caller?.fullName ?? <Trans>Unknown caller</Trans>}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <LuMapPin
          aria-hidden
          className="size-5 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 truncate font-medium">
          {call.workCenter?.name ?? <Trans>No station</Trans>}
        </span>
        {call.jobOperation?.job?.jobId && (
          <span className="ml-auto shrink-0 text-sm text-muted-foreground">
            {call.jobOperation.job.jobId}
          </span>
        )}
      </div>
      {call.note && (
        <p className="whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-sm">
          {call.note}
        </p>
      )}
      {acknowledger?.fullName && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <LuUserCheck aria-hidden className="size-4" />
          {call.status === "Acknowledged" ? (
            <Trans>{acknowledger.fullName} is on the way</Trans>
          ) : (
            <Trans>Acknowledged by {acknowledger.fullName}</Trans>
          )}
        </p>
      )}
      {resolver?.fullName && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <LuCheck aria-hidden className="size-4" />
          <Trans>Resolved by {resolver.fullName}</Trans>
        </p>
      )}
      {active && (
        <div className="mt-auto flex gap-2">
          {helpCallStatus
            .next(call.status)
            // Only the caller cancels, from the help sheet.
            .filter(
              (to): to is BoardMove => to !== "Cancelled" && to !== "Open"
            )
            .map((to) => (
              <MoveButton key={to} helpCallId={call.id} to={to} />
            ))}
        </div>
      )}
    </li>
  );
}

type BoardMove = "Acknowledged" | "Resolved";

type MoveResult = { success: boolean; message: string };

/** One move of a card. The server holds the rule and says why it refuses. */
function MoveButton({ helpCallId, to }: { helpCallId: string; to: BoardMove }) {
  const fetcher = useAction<MoveResult>({
    onSuccess: (data) => toast.success(data.message),
    onError: (data) => toast.error(data.message)
  });
  const busy = fetcher.isPending;
  const action =
    to === "Acknowledged"
      ? path.to.helpCallAcknowledge(helpCallId)
      : path.to.helpCallResolve(helpCallId);

  return (
    <fetcher.Form method="post" action={action} className="flex-1">
      <Button
        type="submit"
        size="lg"
        variant={to === "Resolved" ? "primary" : "secondary"}
        leftIcon={to === "Resolved" ? <LuCheck /> : <LuUserCheck />}
        isLoading={busy}
        isDisabled={busy}
        className="w-full"
      >
        {to === "Resolved" ? (
          <Trans>Resolve</Trans>
        ) : (
          <Trans>Acknowledge</Trans>
        )}
      </Button>
    </fetcher.Form>
  );
}
