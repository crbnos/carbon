// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { Button, Loading, useHydrated, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ParentSize } from "@visx/responsive";
import { ReactFlowProvider, useReactFlow, useStore } from "@xyflow/react";
import XYFlowStyle from "@xyflow/react/dist/style.css?url";
import { useCallback, useMemo, useState } from "react";
import type { LinksFunction, LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData, useNavigation } from "react-router";
import { Empty } from "~/components";
import {
  enrichLineagePayload,
  fetchContainmentsForEntities,
  fetchJobScopedLineage,
  fetchLineageSubgraph,
  type LineagePayload
} from "~/modules/inventory/inventory.service";
import type { Activity, TrackedEntity } from "~/modules/inventory/types";
import { isClusterId } from "~/modules/inventory/ui/Traceability/cluster";
import { clampDepth } from "~/modules/inventory/ui/Traceability/constants";
import {
  getEntityJobId,
  withJobNode
} from "~/modules/inventory/ui/Traceability/jobNode";
import { useTraceabilityStore } from "~/modules/inventory/ui/Traceability/store";
import { TraceabilityGraph } from "~/modules/inventory/ui/Traceability/TraceabilityGraph";
import { TraceabilitySidebar } from "~/modules/inventory/ui/Traceability/TraceabilitySidebar";
import { stateEntityId } from "~/modules/inventory/ui/Traceability/utils";
import { requireCompanyRecord } from "~/modules/shared/shared.service";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: XYFlowStyle }
];

export const handle: Handle = {
  breadcrumb: msg`Traceability`,
  to: path.to.traceability
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Inventory.Traceability.View,
    { bypassRls: true }
  );

  const url = new URL(request.url);
  const trackedEntityId = url.searchParams.get("trackedEntityId");
  const trackedActivityId = url.searchParams.get("trackedActivityId");
  const jobId = url.searchParams.get("jobId");
  const depthParam = url.searchParams.get("depth");
  const depth = clampDepth(Number(depthParam) || 1);

  if (!trackedEntityId && !trackedActivityId && !jobId) {
    throw redirect(path.to.traceability);
  }

  // bypassRls makes `client` the service role and the lineage reads below are
  // not company-scoped, so every root id from the query string must be proven
  // to be this company's first.
  await Promise.all([
    trackedEntityId
      ? requireCompanyRecord(client, "trackedEntity", companyId, {
          id: trackedEntityId
        })
      : null,
    jobId
      ? requireCompanyRecord(client, "job", companyId, { id: jobId })
      : null,
    trackedActivityId
      ? requireCompanyRecord(client, "trackedActivity", companyId, {
          id: trackedActivityId
        })
      : null
  ]);

  if (trackedEntityId) {
    let payload = await fetchLineageSubgraph(
      client,
      trackedEntityId,
      companyId,
      depth,
      "both"
    );
    const rootEntity = payload.entities.find((e) => e.id === trackedEntityId);
    const associatedJobId = jobId ?? getEntityJobId(rootEntity);

    if (associatedJobId) {
      const jobPayload = await fetchJobScopedLineage(
        client,
        associatedJobId,
        companyId,
        depth
      );
      const jobReadableId = await getJobReadableId(
        client,
        associatedJobId,
        companyId
      );
      payload = mergeLineagePayloads(
        payload,
        withJobNode(jobPayload, associatedJobId, jobReadableId)
      );
    }

    const containments = await fetchContainmentsForEntities(
      client,
      payload.entities.map((e) => e.id),
      companyId
    );
    return {
      ...(await enrichLineagePayload(client, payload, companyId)),
      containments,
      rootId: trackedEntityId,
      rootType: "entity" as const,
      depth
    };
  }

  if (jobId) {
    const jobReadableId = await getJobReadableId(client, jobId, companyId);
    const payload = withJobNode(
      await fetchJobScopedLineage(client, jobId, companyId, depth),
      jobId,
      jobReadableId
    );
    return {
      ...(await enrichLineagePayload(client, payload, companyId)),
      rootId: jobId,
      rootType: "job" as const,
      depth
    };
  }

  // Legacy 1-hop activity-rooted view.
  const [activity, directInputs, directOutputs] = await Promise.all([
    client
      .from("trackedActivity")
      .select("*")
      .eq("id", trackedActivityId!)
      .eq("companyId", companyId),
    client
      .from("trackedActivityInput")
      .select("*")
      .eq("trackedActivityId", trackedActivityId!)
      .eq("companyId", companyId),
    client
      .from("trackedActivityOutput")
      .select("*")
      .eq("trackedActivityId", trackedActivityId!)
      .eq("companyId", companyId)
  ]);

  const directEntityIds = Array.from(
    new Set([
      ...(directInputs?.data?.map((input) => input.trackedEntityId) || []),
      ...(directOutputs?.data?.map((output) => output.trackedEntityId) || [])
    ])
  );

  const directEntities = await client
    .from("trackedEntity")
    .select("*")
    .in("id", directEntityIds)
    .eq("companyId", companyId);

  const [additionalInputs, additionalOutputs] = await Promise.all([
    client
      .from("trackedActivityInput")
      .select("*")
      .in("trackedEntityId", directEntityIds)
      .neq("trackedActivityId", trackedActivityId!)
      .eq("companyId", companyId),
    client
      .from("trackedActivityOutput")
      .select("*")
      .in("trackedEntityId", directEntityIds)
      .neq("trackedActivityId", trackedActivityId!)
      .eq("companyId", companyId)
  ]);

  const additionalActivityIds = Array.from(
    new Set([
      ...(additionalInputs?.data?.map((input) => input.trackedActivityId) ||
        []),
      ...(additionalOutputs?.data?.map((output) => output.trackedActivityId) ||
        [])
    ])
  );

  const additionalActivities = await client
    .from("trackedActivity")
    .select("*")
    .in("id", additionalActivityIds)
    .eq("companyId", companyId);

  const allEntities = (directEntities?.data ?? []) as TrackedEntity[];
  const allActivities = [
    ...((activity?.data || []) as unknown as Activity[]),
    ...((additionalActivities?.data || []) as unknown as Activity[])
  ];

  const containments = await fetchContainmentsForEntities(
    client,
    allEntities.map((e) => e.id),
    companyId
  );

  return {
    ...(await enrichLineagePayload(
      client,
      {
        entities: allEntities,
        inputs: [
          ...(directInputs?.data || []),
          ...(additionalInputs?.data || [])
        ],
        outputs: [
          ...(directOutputs?.data || []),
          ...(additionalOutputs?.data || [])
        ],
        activities: allActivities
      },
      companyId
    )),
    containments,
    rootId: trackedActivityId!,
    rootType: "activity" as const,
    depth: 1
  };
}

async function getJobReadableId(
  client: SupabaseClient<Database>,
  jobId: string,
  companyId: string
): Promise<string> {
  const job = await client
    .from("job")
    .select("jobId")
    .eq("id", jobId)
    .eq("companyId", companyId)
    .maybeSingle();
  return job.data?.jobId ?? jobId;
}

function mergeLineagePayloads(
  base: LineagePayload,
  incoming: LineagePayload
): LineagePayload {
  const entityIds = new Set(base.entities.map((e) => e.id));
  const activityIds = new Set(base.activities.map((a) => a.id));
  const inputKeys = new Set(
    base.inputs.map((i) => `${i.trackedActivityId}:${i.trackedEntityId}`)
  );
  const outputKeys = new Set(
    base.outputs.map((o) => `${o.trackedActivityId}:${o.trackedEntityId}`)
  );
  const baseContainments = base.containments ?? [];
  const incomingContainments = incoming.containments ?? [];
  const containmentKeys = new Set(
    baseContainments.map((c) => `${c.id}:${c.trackedEntityId}`)
  );

  return {
    entities: [
      ...base.entities,
      ...incoming.entities.filter((e) => !entityIds.has(e.id))
    ],
    activities: [
      ...base.activities,
      ...incoming.activities.filter((a) => !activityIds.has(a.id))
    ],
    inputs: [
      ...base.inputs,
      ...incoming.inputs.filter(
        (i) => !inputKeys.has(`${i.trackedActivityId}:${i.trackedEntityId}`)
      )
    ],
    outputs: [
      ...base.outputs,
      ...incoming.outputs.filter(
        (o) => !outputKeys.has(`${o.trackedActivityId}:${o.trackedEntityId}`)
      )
    ],
    stepRecords: base.stepRecords ?? incoming.stepRecords,
    containments:
      incomingContainments.length === 0 && baseContainments.length === 0
        ? undefined
        : [
            ...baseContainments,
            ...incomingContainments.filter(
              (c) => !containmentKeys.has(`${c.id}:${c.trackedEntityId}`)
            )
          ]
  };
}

export default function TraceabilityRoute() {
  return (
    <ReactFlowProvider>
      <TraceabilityRouteInner />
    </ReactFlowProvider>
  );
}

function TraceabilityRouteInner() {
  const {
    entities,
    inputs,
    outputs,
    activities,
    containments,
    rootId,
    rootType
  } = useLoaderData<typeof loader>();

  const isEmpty = useMemo(
    () => entities.length === 0 && activities.length === 0,
    [entities, activities]
  );

  const isHydrated = useHydrated();
  const navigation = useNavigation();

  // Selection lives in the React Flow store. Subscribe to the nodes ref
  // (stable until xyflow updates it) and derive ids via useMemo so the
  // returned array stays referentially stable across unrelated renders.
  const flowNodes = useStore((s) => s.nodes);
  const selectedIds = useMemo(() => {
    const ids: string[] = [];
    for (let i = 0; i < flowNodes.length; i++) {
      if (flowNodes[i].selected) ids.push(flowNodes[i].id);
    }
    return ids;
  }, [flowNodes]);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const safeIndex =
    selectedIds.length > 0 ? Math.min(focusedIndex, selectedIds.length - 1) : 0;
  const focusedSelectedId = selectedIds[safeIndex] ?? null;
  const rootHasNode =
    entities.some((e) => e?.id === rootId) ||
    activities.some((a) => a?.id === rootId);
  const fallbackSidebarId = rootHasNode
    ? rootId
    : (entities[0]?.id ?? activities[0]?.id ?? rootId);
  const sidebarId = focusedSelectedId ?? fallbackSidebarId;

  // Clustered serials have no node of their own — the graph writes the cluster
  // map into the store after each layout so the sidebar (a sibling here, not a
  // child of the graph) can resolve them.
  const clusters = useTraceabilityStore((s) => s.clusters);
  const memberToCluster = useTraceabilityStore((s) => s.memberToCluster);
  const highlightMemberId = useTraceabilityStore((s) => s.highlightMemberId);
  const setHighlightMember = useTraceabilityStore((s) => s.setHighlightMember);

  const { setNodes } = useReactFlow();
  const selectNode = useCallback(
    (id: string | null) => {
      const targetId = id === null ? null : (memberToCluster[id] ?? id);
      setHighlightMember(id !== null && targetId !== id ? id : null);
      setNodes((nodes) =>
        nodes.map((n) => {
          const wantsSelected = targetId !== null && n.id === targetId;
          if (n.selected === wantsSelected) return n;
          return { ...n, selected: wantsSelected };
        })
      );
    },
    [setNodes, memberToCluster, setHighlightMember]
  );

  // Lot-state nodes carry an `::sN` suffix — the sidebar always shows the
  // underlying entity, whichever of its states is selected.
  const sidebarEntityId = stateEntityId(sidebarId);
  const selectedCluster =
    (isClusterId(sidebarId)
      ? clusters.find((c) => c.id === sidebarId)
      : undefined) ?? null;
  const selectedEntity = selectedCluster
    ? null
    : ((entities.find((e) => e?.id === sidebarEntityId) as
        | TrackedEntity
        | undefined) ?? null);
  const selectedActivity = selectedCluster
    ? null
    : ((activities.find((a) => a?.id === sidebarId) as Activity | undefined) ??
      null);

  return (
    <div className="flex bg-card h-[calc(100dvh-var(--topbar-height)-var(--content-inset))] w-full overflow-hidden scrollbar-hide max-md:flex-col">
      <VStack className="flex-1 min-w-0 h-full" spacing={0}>
        <div className="flex flex-1 w-full h-full overflow-hidden">
          <div className="w-full h-full">
            {isEmpty ? (
              <Empty className="h-full w-full">
                <Button asChild>
                  <Link to={path.to.traceability}>
                    <Trans>Back to traceability</Trans>
                  </Link>
                </Button>
              </Empty>
            ) : (
              <ParentSize>
                {({ width, height }) => (
                  <Loading
                    isLoading={!isHydrated || navigation.state !== "idle"}
                  >
                    <TraceabilityGraph
                      key={`graph-${rootId}`}
                      entities={entities as TrackedEntity[]}
                      activities={activities as Activity[]}
                      inputs={inputs}
                      outputs={outputs}
                      containments={containments}
                      rootId={rootId}
                      rootType={rootType}
                      width={width}
                      height={height}
                    />
                  </Loading>
                )}
              </ParentSize>
            )}
          </div>
        </div>
      </VStack>
      {!isEmpty && (
        <TraceabilitySidebar
          key={`sidebar-${sidebarId}`}
          entity={selectedEntity}
          activity={selectedActivity}
          cluster={selectedCluster}
          clusters={clusters}
          highlightMemberId={highlightMemberId}
          payload={{
            entities: entities as TrackedEntity[],
            activities: activities as Activity[],
            inputs,
            outputs,
            containments
          }}
          onSelect={selectNode}
          focusedIndex={safeIndex}
          onFocusedIndexChange={setFocusedIndex}
          selectedIds={selectedIds}
        />
      )}
    </div>
  );
}
