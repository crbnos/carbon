// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A job's inspection results, oldest first: every attempt from the shop floor
// or a device, with its metric snapshot and files.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import {
  Badge,
  Button,
  cn,
  HStack,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  useMount,
  VStack
} from "@carbon/react";
import {
  type InspectionSpec,
  inLimits,
  type MetricReading,
  metricText,
  parseInspectionSpec
} from "@carbon/utils/inspection-spec";
import { Trans } from "@lingui/react/macro";
import { LuDownload } from "react-icons/lu";
import type { LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { DateTime } from "~/components";
import { usePanels } from "~/components/Layout";
import { getPrivateUrl, path } from "~/utils/path";

const PAGE = 100;

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api, client, companyId } = await authorize(
    request,
    Permissions.Production.Jobs.View
  );
  const { jobId } = params;
  if (!jobId) throw new Error("Could not find jobId");
  const cursor = new URL(request.url).searchParams.get("cursor") || undefined;

  const page = await api.production.getInspectionResults({
    jobId,
    cursor,
    limit: PAGE,
    includeFiles: true
  });
  if (page.error) throw new Response(page.error.message, { status: 400 });

  // The specs of the job's result steps: each metric's label, and which ones
  // the step shows. A row's own snapshot keeps the value, unit and limits.
  const steps = await client
    .from("jobOperationStep")
    .select("id, inspectionSpec, jobOperation!inner(jobId)")
    .eq("companyId", companyId)
    .eq("jobOperation.jobId", jobId)
    .not("inspectionSpec", "is", null);
  if (steps.error) throw new Response(steps.error.message, { status: 500 });
  const metricsByStep: Record<string, InspectionSpec["metrics"]> = {};
  for (const step of steps.data ?? []) {
    const spec = parseInspectionSpec(step.inspectionSpec);
    if (spec) metricsByStep[step.id] = spec.metrics;
  }

  return { jobId, cursor: cursor ?? null, metricsByStep, ...page.data };
}

export default function JobInspectionResultsRoute() {
  const { jobId, cursor, data, nextCursor, metricsByStep } =
    useLoaderData<typeof loader>();
  const { setIsExplorerCollapsed } = usePanels();
  useMount(() => {
    setIsExplorerCollapsed(true);
  });

  return (
    <VStack spacing={0} className="h-full w-full overflow-auto p-4">
      <HStack className="w-full justify-between pb-2">
        <h2 className="text-lg font-medium">
          <Trans>Inspection Results</Trans>
        </h2>
        <Button asChild variant="secondary" leftIcon={<LuDownload />}>
          <a href={path.to.jobInspectionResultsCsv(jobId)} download>
            <Trans>Export CSV</Trans>
          </a>
        </Button>
      </HStack>
      <div className="w-full overflow-x-auto">
        <Table className="whitespace-nowrap">
          <Thead>
            <Tr>
              <Th>
                <Trans>Occurred</Trans>
              </Th>
              <Th>
                <Trans>Serial</Trans>
              </Th>
              <Th>
                <Trans>Step</Trans>
              </Th>
              <Th>
                <Trans>Position</Trans>
              </Th>
              <Th>
                <Trans>Attempt</Trans>
              </Th>
              <Th>
                <Trans>Verdict</Trans>
              </Th>
              <Th>
                <Trans>Metrics</Trans>
              </Th>
              <Th>
                <Trans>Files</Trans>
              </Th>
              <Th>
                <Trans>Source</Trans>
              </Th>
            </Tr>
          </Thead>
          <Tbody>
            {data.length === 0 && (
              <Tr>
                <Td colSpan={9} className="text-center text-muted-foreground">
                  <Trans>No results yet</Trans>
                </Td>
              </Tr>
            )}
            {data.map((r) => (
              <Tr key={r.id}>
                <Td>
                  <DateTime value={r.occurredAt} variant="absolute" />
                </Td>
                <Td className="font-mono">{r.serialNumber}</Td>
                <Td>
                  {r.stepName}
                  {r.stepKey && (
                    <span className="ml-1 text-xs text-muted-foreground">
                      {r.stepKey}
                    </span>
                  )}
                </Td>
                <Td>{r.position}</Td>
                <Td className="tabular-nums">{r.attempt}</Td>
                <Td>
                  <Badge variant={r.verdict === "Pass" ? "green" : "red"}>
                    {r.verdict}
                  </Badge>
                  {r.failureReason && (
                    <p className="mt-1 max-w-xs whitespace-normal text-xs text-red-600 dark:text-red-400">
                      {r.failureReason}
                    </p>
                  )}
                </Td>
                <Td>
                  <MetricList
                    metrics={r.metrics ?? {}}
                    spec={metricsByStep[r.jobOperationStepId] ?? []}
                  />
                </Td>
                <Td>
                  <div className="flex flex-col gap-0.5">
                    {(r.files ?? []).map((f) => (
                      <a
                        key={f.id}
                        href={getPrivateUrl(f.path)}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sm underline"
                      >
                        {f.label}
                      </a>
                    ))}
                  </div>
                </Td>
                <Td className="text-muted-foreground">{r.source}</Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      </div>
      <HStack className="w-full justify-end gap-2 pt-2">
        {cursor && (
          <Button asChild variant="secondary">
            <Link to={path.to.jobInspectionResults(jobId)}>
              <Trans>First page</Trans>
            </Link>
          </Button>
        )}
        {nextCursor && (
          <Button asChild variant="secondary">
            <Link
              to={`${path.to.jobInspectionResults(jobId)}?cursor=${encodeURIComponent(nextCursor)}`}
            >
              <Trans>Next page</Trans>
            </Link>
          </Button>
        )}
      </HStack>
    </VStack>
  );
}

/**
 * The step's shown metrics by label, then the rest folded away: a device can
 * send dozens. A metric the step no longer lists keeps its key as its label.
 */
function MetricList({
  metrics,
  spec
}: {
  metrics: Record<string, MetricReading>;
  spec: InspectionSpec["metrics"];
}) {
  const byKey = new Map(spec.map((m) => [m.key, m]));
  // The spec's order; a metric the spec no longer names goes last.
  const order = new Map(spec.map((m, i) => [m.key, i]));
  const entries = Object.entries(metrics).toSorted(
    ([a], [b]) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity)
  );
  const shown: typeof entries = [];
  const folded: typeof entries = [];
  for (const entry of entries) {
    const [key, reading] = entry;
    (byKey.get(key)?.display !== false || !inLimits(reading)
      ? shown
      : folded
    ).push(entry);
  }
  const item = ([key, reading]: [string, MetricReading]) => (
    <li key={key} className="tabular-nums">
      <span className="text-muted-foreground">
        {byKey.get(key)?.label ?? key}
      </span>{" "}
      <span className={cn(!inLimits(reading) && "text-red-500")}>
        {metricText(reading.value)} {reading.unit}
      </span>
    </li>
  );
  return (
    <div className="text-sm">
      <ul>{shown.map(item)}</ul>
      {folded.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            <Trans>{folded.length} more</Trans>
          </summary>
          <ul>{folded.map(item)}</ul>
        </details>
      )}
    </div>
  );
}
