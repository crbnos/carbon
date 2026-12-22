// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  type MountNcConfig,
  type MountNcDispositionAction,
  type MountNcLink,
  readMountNcConfig
} from "@carbon/ee/mount";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Count,
  cn,
  DrawerBody,
  IconButton,
  PrefetchLink,
  Spinner,
  Status,
  Subheading,
  Switch,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Tr,
  toast
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestSingleResponse } from "@supabase/supabase-js";
import type { ReactNode } from "react";
import { useState } from "react";
import {
  LuCircleCheck,
  LuCircleX,
  LuRefreshCw,
  LuSettings2,
  LuTriangleAlert
} from "react-icons/lu";
import { useDateFormatter, usePermissions } from "~/hooks";
import type { loader as overviewLoader } from "~/routes/api+/integrations.mount.nc-overview";
import type { action as setupAction } from "~/routes/api+/integrations.mount.nc-setup";
import type { action as syncAction } from "~/routes/api+/integrations.mount.nc-sync";
import { path } from "~/utils/path";
import { IntegrationActionCard } from "./IntegrationForm";

type OverviewRow = {
  ncId: string;
  readableId: string;
  name: string;
  link: MountNcLink;
};

/**
 * Why an NC is listed: it needs a person, a send failed, it waits to
 * complete, or Mount rejected, reopened, deleted or re-dispositioned it.
 */
type NcGroup = "ready" | "problem" | "waiting" | "changed";

type NcRow = OverviewRow & { group: NcGroup };

const GROUPS: NcGroup[] = ["ready", "problem", "changed", "waiting"];

const GROUP_COLORS: Record<NcGroup, "orange" | "red" | "blue" | "yellow"> = {
  ready: "orange",
  problem: "red",
  changed: "yellow",
  waiting: "blue"
};

const REFRESH_MS = 30_000;

/** The NC lists and loop times, polled: the sync job changes them after the request that started it. */
function useMountNcOverview(config: MountNcConfig | null) {
  return useLoaderQuery<typeof overviewLoader>(
    config ? path.to.api.mountNcOverview : null,
    { refetchInterval: REFRESH_MS }
  );
}

/**
 * The Mount integration's Non-conformances tab: whether NCs are sent, the NCs
 * that need a person or failed to send, and Set up NCs with what it matched in
 * Mount's NC template. Set up's outcome, its error included, shows in the tab.
 */
export function MountNonConformances({
  tabs,
  metadata
}: {
  tabs: ReactNode;
  metadata: Record<string, unknown>;
}) {
  const { enabled, config } = readMountNcConfig(metadata);
  const permissions = usePermissions();
  const canEdit = permissions.has(Permissions.Settings.Integrations.Edit);
  const query = useMountNcOverview(config);
  const overview = query.data;

  return (
    <DrawerBody className="gap-6">
      {tabs}
      {config ? (
        <>
          <SendStatus
            enabled={enabled}
            sendingSince={overview?.sendingSince ?? null}
            readAt={overview?.readAt ?? null}
          />
          {enabled && overview?.runError && (
            <RunErrorAlert runError={overview.runError} />
          )}
          <NcActivity
            overview={overview}
            hasError={query.error !== null}
            isFetching={query.isFetching}
            onRefresh={() => query.refetch()}
          />
          <TemplateSection config={config} canEdit={canEdit} />
        </>
      ) : (
        <TemplateNotSetUp canEdit={canEdit} />
      )}
    </DrawerBody>
  );
}

/**
 * Send and read NCs now, on the Mount integration's Actions tab: a run of the
 * NC loop now, with when Mount was last read and the run's outcome below it.
 */
export function MountNcSyncAction({
  metadata
}: {
  metadata: Record<string, unknown>;
}) {
  const { enabled, config } = readMountNcConfig(metadata);
  const permissions = usePermissions();
  const canEdit = permissions.has(Permissions.Settings.Integrations.Edit);
  const { formatRelativeTime } = useDateFormatter();
  const overview = useMountNcOverview(config).data;
  const readAt = overview?.readAt;
  const lastRead = readAt ? formatRelativeTime(readAt) : null;
  const runError = overview?.runError?.message;
  const sync = useAction<typeof syncAction>();
  const answer = sync.isPending ? undefined : sync.data;

  return (
    <IntegrationActionCard
      label={<Trans>Send and read NCs now</Trans>}
      description={
        <Trans>
          Sends waiting NCs and reads Mount now, instead of at the next run.
          Also sends again the NCs Mount refused.
        </Trans>
      }
      controls={
        <>
          <MountNcSyncSwitch
            enabled={enabled}
            isSetUp={config !== null}
            variant="small"
          />
          <Button
            variant="secondary"
            size="sm"
            isLoading={sync.isPending}
            isDisabled={!enabled || !canEdit || sync.isPending}
            onClick={() =>
              sync.submit(null, {
                method: "post",
                action: path.to.api.mountNcSync
              })
            }
          >
            <Trans>Run</Trans>
          </Button>
        </>
      }
      detail={
        <div className="flex flex-col items-start gap-1 text-xs">
          {!config ? (
            <p className="text-muted-foreground">
              <Trans>Run Set up NCs on the Non-conformances tab first.</Trans>
            </p>
          ) : !enabled ? (
            <p className="text-muted-foreground">
              <Trans>Send NCs to Mount is off.</Trans>
            </p>
          ) : (
            <>
              <p className="text-muted-foreground">
                {lastRead ? (
                  <Trans>Last read {lastRead}</Trans>
                ) : (
                  <Trans>Not read yet</Trans>
                )}
              </p>
              {runError && (
                <p className="text-destructive">
                  <Trans>Last run failed: {runError}</Trans>
                </p>
              )}
            </>
          )}
          {answer &&
            ("error" in answer ? (
              <p className="text-destructive">{answer.error}</p>
            ) : (
              <p className="text-foreground">
                <Trans>
                  Started. Waiting NCs go to Mount and Mount is read within a
                  minute.
                </Trans>
              </p>
            ))}
        </div>
      }
    />
  );
}

/**
 * The Send NCs to Mount switch. Like an accounting integration's Sync switch,
 * it saves as soon as it is flipped. It cannot turn on before Set up NCs; the
 * server refuses that too.
 */
function MountNcSyncSwitch({
  enabled,
  isSetUp,
  variant
}: {
  enabled: boolean;
  isSetUp: boolean;
  variant?: "small";
}) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useAction<PostgrestSingleResponse<{ ncSync: boolean }>>({
    onSuccess: ({ data }) => {
      if (!data) return;
      toast.success(
        data.ncSync
          ? t`Turned on Send NCs to Mount`
          : t`Turned off Send NCs to Mount`
      );
    }
  });
  const checked = fetcher.formData
    ? fetcher.formData.get("ncSync") === "true"
    : enabled;

  return (
    <Switch
      variant={variant}
      label={variant === "small" ? t`Send NCs` : undefined}
      aria-label={t`Send NCs to Mount`}
      checked={checked}
      disabled={
        !permissions.has(Permissions.Settings.Integrations.Edit) ||
        fetcher.state !== "idle" ||
        (!checked && !isSetUp)
      }
      onCheckedChange={(next) =>
        fetcher.submit(
          { intent: "update-mount-nc-sync", ncSync: String(next) },
          { method: "post" }
        )
      }
    />
  );
}

/** A status card in the style of an accounting integration's Sync switch. */
function StatusCard({
  title,
  badge,
  children,
  action
}: {
  title: ReactNode;
  badge: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex w-full items-start justify-between gap-4 rounded-md border border-border bg-muted/40 px-3 py-2.5">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{title}</span>
          {badge}
        </div>
        {children}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

function SendStatus({
  enabled,
  sendingSince,
  readAt
}: {
  enabled: boolean;
  sendingSince: string | null;
  readAt: string | null;
}) {
  const { formatDateTime, formatRelativeTime } = useDateFormatter();
  const since = sendingSince ? formatDateTime(sendingSince) : null;
  const lastRead = readAt ? formatRelativeTime(readAt) : null;

  return (
    <StatusCard
      title={<Trans>Send NCs to Mount</Trans>}
      badge={
        enabled ? (
          <Badge variant="green">
            <Trans>On</Trans>
          </Badge>
        ) : (
          <Badge variant="secondary">
            <Trans>Off</Trans>
          </Badge>
        )
      }
      action={<MountNcSyncSwitch enabled={enabled} isSetUp />}
    >
      {enabled ? (
        <p className="text-xs text-muted-foreground">
          {since && (
            <>
              <Trans>Sends NCs raised since {since}</Trans>
              {" · "}
            </>
          )}
          {lastRead ? (
            <Trans>Last read {lastRead}</Trans>
          ) : (
            <Trans>Not read yet</Trans>
          )}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          <Trans>Nothing is sent to or read from Mount.</Trans>
        </p>
      )}
    </StatusCard>
  );
}

/**
 * A run that failed after its retries. The message is Mount's answer or the
 * reason the run stopped; it stays until a run goes through.
 */
function RunErrorAlert({
  runError
}: {
  runError: { message: string; at: string };
}) {
  const { formatRelativeTime } = useDateFormatter();
  const failedAt = formatRelativeTime(runError.at);
  return (
    <Alert variant="destructive">
      <LuCircleX />
      <AlertTitle>
        <Trans>Last run failed {failedAt}</Trans>
      </AlertTitle>
      <AlertDescription>
        <p className="break-words">{runError.message}</p>
      </AlertDescription>
    </Alert>
  );
}

function useGroupLabels(): Record<NcGroup, string> {
  const { t } = useLingui();
  return {
    ready: t`Ready to complete`,
    problem: t`Send failed`,
    changed: t`Changed in Mount`,
    waiting: t`Completing`
  };
}

function NcActivity({
  overview,
  hasError,
  isFetching,
  onRefresh
}: {
  overview:
    | {
        sent: number;
        closedWithoutDisposition: number;
        ready: OverviewRow[];
        waiting: OverviewRow[];
        problems: OverviewRow[];
        changed: OverviewRow[];
        counts: Record<"ready" | "waiting" | "problems" | "changed", number>;
        listLimit: number;
      }
    | undefined;
  hasError: boolean;
  isFetching: boolean;
  onRefresh: () => void;
}) {
  const { t } = useLingui();
  const { formatRelativeTime } = useDateFormatter();
  const labels = useGroupLabels();
  // Which group the person filtered to; null shows every group.
  const [filter, setFilter] = useState<NcGroup | null>(null);

  const byGroup: Record<NcGroup, OverviewRow[]> = {
    ready: overview?.ready ?? [],
    problem: overview?.problems ?? [],
    changed: overview?.changed ?? [],
    waiting: overview?.waiting ?? []
  };
  const totals: Record<NcGroup, number> = {
    ready: overview?.counts.ready ?? 0,
    problem: overview?.counts.problems ?? 0,
    changed: overview?.counts.changed ?? 0,
    waiting: overview?.counts.waiting ?? 0
  };
  const shown = filter ? [filter] : GROUPS;
  const rows: NcRow[] = shown.flatMap((group) =>
    byGroup[group].map((row) => ({ ...row, group }))
  );
  const listLimit = overview?.listLimit ?? 0;
  const isCut = shown.some((group) => totals[group] > listLimit);

  return (
    <section className="flex w-full flex-col gap-2">
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="sm"
            variant={filter === null ? "active" : "ghost"}
            aria-pressed={filter === null}
            onClick={() => setFilter(null)}
          >
            <Trans>All</Trans>
          </Button>
          {GROUPS.map((group) => (
            <Button
              key={group}
              size="sm"
              variant={filter === group ? "active" : "ghost"}
              aria-pressed={filter === group}
              onClick={() => setFilter(group)}
            >
              <span className="flex items-center gap-1.5">
                {labels[group]}
                {totals[group] > 0 && <Count count={totals[group]} />}
              </span>
            </Button>
          ))}
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <IconButton
              aria-label={t`Refresh`}
              icon={
                <LuRefreshCw className={cn(isFetching && "animate-spin")} />
              }
              variant="secondary"
              size="sm"
              isDisabled={isFetching}
              onClick={onRefresh}
            />
          </TooltipTrigger>
          <TooltipContent>
            <Trans>Refresh</Trans>
          </TooltipContent>
        </Tooltip>
      </div>

      {hasError && (
        <Alert variant="destructive">
          <LuCircleX />
          <AlertTitle>
            <Trans>Could not load the NCs sent to Mount</Trans>
          </AlertTitle>
        </Alert>
      )}

      <div className="w-full rounded-lg border border-border">
        {!overview ? (
          <div className="flex w-full items-center justify-center py-12">
            {!hasError && <Spinner size={20} />}
          </div>
        ) : rows.length === 0 ? (
          <div className="flex w-full items-center justify-center py-12 text-sm text-muted-foreground">
            {filter ? (
              <Trans>No NCs in this list</Trans>
            ) : (
              <Trans>No NCs need attention</Trans>
            )}
          </div>
        ) : (
          <Table>
            <Thead>
              <Tr>
                <Th className="px-4">
                  <Trans>Status</Trans>
                </Th>
                <Th className="px-4">
                  <Trans>Issue</Trans>
                </Th>
                <Th className="px-4 w-full">
                  <Trans>Detail</Trans>
                </Th>
                <Th className="px-4">
                  <Trans>Updated</Trans>
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              {rows.map((row) => {
                const at =
                  row.group === "problem"
                    ? row.link.problem?.at
                    : row.group === "changed"
                      ? row.link.flag?.at
                      : row.link.completion?.at;
                return (
                  <Tr key={`${row.group}:${row.ncId}`}>
                    <Td className="px-4">
                      <Status
                        color={GROUP_COLORS[row.group]}
                        tooltip={
                          row.group === "problem"
                            ? t`Send and read NCs now on the Actions tab sends it again`
                            : undefined
                        }
                      >
                        {labels[row.group]}
                      </Status>
                    </Td>
                    <Td className="px-4">
                      <div className="flex flex-col py-1">
                        <PrefetchLink
                          to={path.to.issue(row.ncId)}
                          className="whitespace-nowrap text-sm font-medium hover:underline"
                        >
                          {row.readableId}
                        </PrefetchLink>
                        <span
                          className="block max-w-[160px] truncate text-xs text-muted-foreground"
                          title={row.name}
                        >
                          {row.name}
                        </span>
                      </div>
                    </Td>
                    <Td className="min-w-[200px] px-4 py-2 text-xs text-muted-foreground">
                      {row.group === "ready" ? (
                        <ReadyReason link={row.link} />
                      ) : row.group === "waiting" ? (
                        <DueAt link={row.link} />
                      ) : row.group === "changed" ? (
                        <FlagReason link={row.link} />
                      ) : (
                        row.link.problem?.reason
                      )}
                    </Td>
                    <Td className="px-4 whitespace-nowrap text-xs text-muted-foreground">
                      {at ? formatRelativeTime(at) : "–"}
                    </Td>
                  </Tr>
                );
              })}
            </Tbody>
          </Table>
        )}
      </div>

      {isCut && (
        <p className="text-xs text-muted-foreground">
          <Trans>Each list shows its newest {listLimit} NCs.</Trans>
        </p>
      )}

      {overview && (
        <SentCounts
          sent={overview.sent}
          closedWithoutDisposition={overview.closedWithoutDisposition}
        />
      )}
    </section>
  );
}

function SentCounts({
  sent,
  closedWithoutDisposition
}: {
  sent: number;
  closedWithoutDisposition: number;
}) {
  return (
    <p className="text-right text-xs text-muted-foreground tabular-nums">
      <Plural
        value={sent}
        one="# NC sent to Mount"
        other="# NCs sent to Mount"
      />
      {closedWithoutDisposition > 0 && (
        <>
          {" · "}
          <Plural
            value={closedWithoutDisposition}
            one="# closed in Mount without a closure disposition"
            other="# closed in Mount without a closure disposition"
          />
        </>
      )}
    </p>
  );
}

function ReadyReason({ link }: { link: MountNcLink }) {
  const { t } = useLingui();
  const cause = link.completion?.cause;
  const disposition = link.mount?.dispositionTitle ?? t`without a title`;
  const reason = link.completion?.reason ?? "";
  if (cause === "noDisposition") {
    return <Trans>Closed in Mount without a closure disposition</Trans>;
  }
  if (cause === "unmatchedDisposition") {
    return <Trans>Closure disposition {disposition} is not matched</Trans>;
  }
  if (cause === "person") {
    return <Trans>Closure disposition {disposition} needs a person</Trans>;
  }
  return <>{reason}</>;
}

function FlagReason({ link }: { link: MountNcLink }) {
  const flag = link.flag;
  if (!flag) return null;
  if (flag.kind === "rejected") {
    const status = link.mount?.statusTitle;
    return status ? (
      <Trans>Rejected in Mount: {status}</Trans>
    ) : (
      <Trans>Rejected in Mount</Trans>
    );
  }
  if (flag.kind === "reopenedAfterComplete") {
    return <Trans>Reopened in Mount after it was completed in Carbon</Trans>;
  }
  if (flag.kind === "dispositionChanged") {
    const now = flag.detail;
    return now ? (
      <Trans>
        Closure disposition changed in Mount to {now} after Carbon completed it
      </Trans>
    ) : (
      <Trans>
        The closure disposition changed in Mount after Carbon completed it
      </Trans>
    );
  }
  return <Trans>Deleted in Mount. Carbon no longer sends it.</Trans>;
}

function DueAt({ link }: { link: MountNcLink }) {
  const { t } = useLingui();
  const { formatDateTime } = useDateFormatter();
  const disposition =
    link.mount?.dispositionTitle ?? t`Closure disposition without a title`;
  if (!link.completion?.dueAt) return <>{disposition}</>;
  const dueAt = formatDateTime(link.completion.dueAt);
  return (
    <Trans>
      {disposition}, completes at {dueAt}
    </Trans>
  );
}

/** Runs Set up NCs and holds the answer of the last run from this page. */
function useSetupRun() {
  const setup = useAction<typeof setupAction>();
  // The page reloads the integration before the answer counts as settled, so
  // the summary shown with it is already the one this run stored.
  const answer = setup.isPending ? undefined : setup.data;
  const run = () =>
    setup.submit(null, { method: "post", action: path.to.api.mountNcSetup });
  return { answer, isPending: setup.isPending, run };
}

function SetupButton({
  canEdit,
  isPending,
  onRun
}: {
  canEdit: boolean;
  isPending: boolean;
  onRun: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="secondary"
          size="sm"
          leftIcon={<LuSettings2 />}
          isLoading={isPending}
          isDisabled={!canEdit || isPending}
          onClick={onRun}
        >
          <Trans>Set up NCs</Trans>
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        <Trans>Run it again after the NC template changes in Mount</Trans>
      </TooltipContent>
    </Tooltip>
  );
}

function SetupAnswer({
  answer
}: {
  answer: ReturnType<typeof useSetupRun>["answer"];
}) {
  if (!answer) return null;
  if ("error" in answer) {
    return (
      <Alert variant="destructive">
        <LuCircleX />
        <AlertTitle>
          <Trans>Set up failed</Trans>
        </AlertTitle>
        <AlertDescription>{answer.error}</AlertDescription>
      </Alert>
    );
  }
  const added = answer.created.join(", ");
  return (
    <Alert variant="success">
      <LuCircleCheck />
      <AlertTitle>
        <Trans>Set up finished</Trans>
      </AlertTitle>
      {answer.created.length > 0 && (
        <AlertDescription>
          <Trans>Added to the template: {added}</Trans>
        </AlertDescription>
      )}
    </Alert>
  );
}

function TemplateNotSetUp({ canEdit }: { canEdit: boolean }) {
  const setup = useSetupRun();
  return (
    <div className="flex w-full flex-col gap-3">
      <StatusCard
        title={<Trans>NC template</Trans>}
        badge={
          <Badge variant="secondary">
            <Trans>Not set up</Trans>
          </Badge>
        }
        action={
          <SetupButton
            canEdit={canEdit}
            isPending={setup.isPending}
            onRun={setup.run}
          />
        }
      >
        <p className="text-xs text-muted-foreground">
          <Trans>
            Set up NCs reads Mount's NC template and adds the fields Carbon
            needs. Run it before you turn on Send NCs to Mount.
          </Trans>
        </p>
      </StatusCard>
      <SetupAnswer answer={setup.answer} />
    </div>
  );
}

function TemplateSection({
  config,
  canEdit
}: {
  config: MountNcConfig;
  canEdit: boolean;
}) {
  const { t } = useLingui();
  const { formatDateTime } = useDateFormatter();
  const setup = useSetupRun();
  const configuredAt = formatDateTime(config.configuredAt);
  const template = config.definitionTitle ?? t`NC template`;
  const count = config.warnings.length;

  const actionLabel: Record<MountNcDispositionAction, string> = {
    useAsIs: t`Use As Is on every part`,
    rework: t`Rework on every part`,
    scrapSerial: t`Scrap of serial units`,
    person: t`A person completes it`
  };
  const matchLabel = {
    open: t`Open`,
    closed: t`Closed`,
    rejected: t`Rejected`
  } as const;

  // A missing customer or supplier field is a setup warning already (one
  // company field per template), so only the one the template has is listed.
  const fields: Array<{ label: string; found: boolean; missing?: string }> = [
    { label: t`Severity`, found: Boolean(config.fields.severity) },
    { label: t`Parts`, found: Boolean(config.fields.parts) },
    ...(config.fields.customer ? [{ label: t`Customer`, found: true }] : []),
    ...(config.fields.supplier ? [{ label: t`Supplier`, found: true }] : []),
    { label: t`Quantity`, found: Boolean(config.fields.quantity) },
    {
      label: t`Serial and batch numbers`,
      found: Boolean(config.fields.serials)
    },
    {
      label: t`Closure disposition`,
      found: Boolean(config.fields.closureDisposition)
    },
    {
      label: t`Closing comment`,
      found: Boolean(config.fields.closingComment)
    },
    {
      label: t`Production order`,
      found: config.productionOrder !== null,
      missing: t`NCs are sent without their job`
    }
  ];

  return (
    <section className="flex w-full flex-col gap-4 border-t border-border pt-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Subheading variant="light">
            <Trans>NC template</Trans>
          </Subheading>
          <p className="text-xs text-muted-foreground">
            <Trans>
              {template}, set up {configuredAt}
            </Trans>
          </p>
        </div>
        <SetupButton
          canEdit={canEdit}
          isPending={setup.isPending}
          onRun={setup.run}
        />
      </div>

      <SetupAnswer answer={setup.answer} />

      {count > 0 && (
        <Alert variant="warning">
          <LuTriangleAlert />
          <AlertTitle>
            <Plural value={count} one="# warning" other="# warnings" />
          </AlertTitle>
          <AlertDescription>
            <ul className="flex list-disc flex-col gap-1 pl-4">
              {config.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <MatchList title={<Trans>Fields</Trans>}>
        {fields.map((field) => (
          <MatchRow key={field.label} label={field.label}>
            {field.found ? (
              <Status color="green">
                <Trans>Matched</Trans>
              </Status>
            ) : (
              <Status color="orange" tooltip={field.missing}>
                <Trans>Not found</Trans>
              </Status>
            )}
          </MatchRow>
        ))}
      </MatchList>

      <MatchList title={<Trans>Statuses</Trans>}>
        {config.statuses.map((status) => (
          <MatchRow key={status.id} label={status.title}>
            <Badge variant="secondary">{matchLabel[status.match]}</Badge>
          </MatchRow>
        ))}
      </MatchList>

      <MatchList title={<Trans>Closure dispositions</Trans>}>
        {config.dispositions.map((disposition) => (
          <MatchRow key={disposition.id} label={disposition.title}>
            <Badge variant="secondary">{actionLabel[disposition.action]}</Badge>
          </MatchRow>
        ))}
      </MatchList>
    </section>
  );
}

function MatchList({
  title,
  children
}: {
  title: ReactNode;
  children: ReactNode[];
}) {
  if (children.length === 0) return null;
  return (
    <div className="flex w-full flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{title}</span>
      <div className="flex w-full flex-col divide-y divide-border rounded-lg border border-border">
        {children}
      </div>
    </div>
  );
}

function MatchRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
      {children}
    </div>
  );
}
