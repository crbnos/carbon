// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type MountNcConfig,
  type MountNcDispositionAction,
  type MountNcLink,
  readMountNcConfig
} from "@carbon/ee/mount";
import { useLoaderQuery } from "@carbon/query";
import { DrawerBody } from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import { Link } from "react-router";
import { useDateFormatter } from "~/hooks";
import type { loader as overviewLoader } from "~/routes/api+/integrations.mount.nc-overview";
import { path } from "~/utils/path";

type OverviewRow = {
  ncId: string;
  readableId: string;
  name: string;
  link: MountNcLink;
};

const REFRESH_MS = 30_000;

/**
 * The Mount integration's Non-conformances tab: what "Set up NCs" matched in
 * Mount's NC template, and the NCs that need a person.
 */
export function MountNonConformances({
  tabs,
  metadata
}: {
  tabs: ReactNode;
  metadata: Record<string, unknown>;
}) {
  const { enabled, config } = readMountNcConfig(metadata);
  // The sync job changes these lists after the request that started it, so poll.
  const query = useLoaderQuery<typeof overviewLoader>(
    config ? path.to.api.mountNcOverview : null,
    { refetchInterval: REFRESH_MS }
  );
  const overview = query.data;

  return (
    <DrawerBody className="gap-6">
      {tabs}
      {!config ? (
        <p className="text-sm text-muted-foreground">
          <Trans>
            Run Set up NCs on the Settings tab. It matches Mount's NC template
            and adds the fields Carbon needs.
          </Trans>
        </p>
      ) : (
        <>
          {!enabled && (
            <p className="text-sm text-muted-foreground">
              <Trans>
                Send NCs to Mount is off. Nothing is sent or read until it is
                turned on.
              </Trans>
            </p>
          )}
          {query.error ? (
            <Warning>
              <Trans>Could not load the NCs sent to Mount.</Trans>
            </Warning>
          ) : overview ? (
            <>
              <Counts
                sent={overview.sent}
                closedWithoutDisposition={overview.closedWithoutDisposition}
              />
              <NcSection
                title={<Trans>Ready to complete</Trans>}
                rows={overview.ready}
                detail={(row) => <ReadyReason link={row.link} />}
              />
              <NcSection
                title={<Trans>Completing from Mount</Trans>}
                rows={overview.waiting}
                detail={(row) => <DueAt link={row.link} />}
              />
              <NcSection
                title={<Trans>Not sent or not updated</Trans>}
                rows={overview.problems}
                detail={(row) => row.link.problem?.reason ?? ""}
                footer={
                  <Trans>
                    Send and read NCs now on the Settings tab sends them again.
                  </Trans>
                }
              />
            </>
          ) : null}
          <SetupSummary config={config} />
        </>
      )}
    </DrawerBody>
  );
}

function Counts({
  sent,
  closedWithoutDisposition
}: {
  sent: number;
  closedWithoutDisposition: number;
}) {
  return (
    <p className="text-sm">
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

function NcSection({
  title,
  rows,
  detail,
  footer
}: {
  title: ReactNode;
  rows: OverviewRow[];
  detail: (row: OverviewRow) => ReactNode;
  footer?: ReactNode;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="flex flex-col divide-y rounded-lg border">
        {rows.map((row) => (
          <li key={row.ncId} className="flex flex-col gap-0.5 p-3 text-sm">
            <Link
              to={path.to.issue(row.ncId)}
              className="font-medium hover:underline"
            >
              {row.readableId} · {row.name}
            </Link>
            <span className="text-muted-foreground">{detail(row)}</span>
          </li>
        ))}
      </ul>
      {footer && <p className="text-xs text-muted-foreground">{footer}</p>}
    </section>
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

function SetupSummary({ config }: { config: MountNcConfig }) {
  const { t } = useLingui();
  const { formatDateTime } = useDateFormatter();
  const configuredAt = formatDateTime(config.configuredAt);
  const template = config.definitionTitle ?? t`NC template`;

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
  const fieldLabels: Array<[keyof MountNcConfig["fields"], string]> = [
    ["severity", t`Severity`],
    ["parts", t`Parts`],
    // A missing supplier field is a setup warning already: one company field per template.
    ["customer", t`Customer`],
    ["quantity", t`Quantity`],
    ["serials", t`Serial and batch numbers`],
    ["closureDisposition", t`Closure disposition`],
    ["closingComment", t`Closing comment`]
  ];
  const missing = fieldLabels
    .filter(([key]) => !config.fields[key])
    .map(([, label]) => label);
  const missingFields = missing.join(", ");

  return (
    <section className="flex flex-col gap-3 text-sm">
      <h3 className="font-medium">
        <Trans>
          {template}, set up {configuredAt}
        </Trans>
      </h3>
      {config.warnings.map((warning) => (
        <Warning key={warning}>{warning}</Warning>
      ))}
      {missing.length > 0 && (
        <Warning>
          <Trans>Not found in the template: {missingFields}</Trans>
        </Warning>
      )}
      {!config.productionOrder && (
        <Warning>
          <Trans>
            No production order link in Mount: NCs are sent without their job.
          </Trans>
        </Warning>
      )}
      <SummaryList
        title={<Trans>Statuses</Trans>}
        rows={config.statuses.map((status) => [
          status.title,
          matchLabel[status.match]
        ])}
      />
      <SummaryList
        title={<Trans>Closure dispositions</Trans>}
        rows={config.dispositions.map((disposition) => [
          disposition.title,
          actionLabel[disposition.action]
        ])}
      />
    </section>
  );
}

function SummaryList({
  title,
  rows
}: {
  title: ReactNode;
  rows: Array<[string, string]>;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{title}</span>
      <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-1">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="truncate">{label}</dt>
            <dd className="text-muted-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-sm">
      <LuTriangleAlert className="mt-0.5 size-4 shrink-0 text-orange-500" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}
