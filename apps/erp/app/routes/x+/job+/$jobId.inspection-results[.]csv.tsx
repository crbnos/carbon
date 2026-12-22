// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A job's inspection results as CSV: one line per attempt, a column per
// metric of the job's steps, and the full metric snapshot as JSON. Streams
// page by page, so the file is never held in memory.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { encodeCsvTable } from "@carbon/files/csv";
import { parseInspectionSpec } from "@carbon/utils/inspection-spec";
import type { LoaderFunctionArgs } from "react-router";

const PAGE = 500;
const MAX_ROWS = 100_000;

const FIXED = [
  "Occurred At",
  "Job",
  "Serial Number",
  "Step",
  "Step Key",
  "Position",
  "Attempt",
  "Verdict",
  "Verdict Source",
  "Failure Reason",
  "Source"
];

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Production.Jobs.View
  );
  const { jobId } = params;
  if (!jobId) throw new Response("Not found", { status: 404 });
  const stepKey = new URL(request.url).searchParams.get("stepKey") || undefined;

  // The metric columns: every metric the job's result steps record, or the
  // one step's when the export names its key.
  let stepQuery = client
    .from("jobOperationStep")
    .select("inspectionSpec, jobOperation!inner(jobId)")
    .eq("companyId", companyId)
    .eq("jobOperation.jobId", jobId)
    .not("inspectionSpec", "is", null);
  if (stepKey) stepQuery = stepQuery.eq("key", stepKey);
  const steps = await stepQuery;
  if (steps.error)
    throw new Response("Failed to read the job", { status: 500 });
  const metricKeys = [
    ...new Set(
      steps.data.flatMap(
        (s) =>
          parseInspectionSpec(s.inspectionSpec)?.metrics.map((m) => m.key) ?? []
      )
    )
  ];

  const first = await api.production.getInspectionResults({
    jobId,
    stepKey,
    limit: PAGE,
    includeFiles: true
  });
  if (first.error) throw new Response(first.error.message, { status: 400 });

  const header = [...FIXED, ...metricKeys, "Metrics", "Data", "Files"];
  const encoder = new TextEncoder();
  // Each page is written and the next one read only when the reader asks for
  // more (`pull`): a slow download never holds more than one page.
  let page = first.data;
  let written = 0;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      // With no rows the encoder still ends the header with a line break;
      // each page starts with its own.
      controller.enqueue(
        encoder.encode(encodeCsvTable(header, []).replace(/\r?\n$/, ""))
      );
    },
    async pull(controller) {
      // Loops only past a page with no rows, so every pull enqueues or ends.
      while (true) {
        const rows = page.data.slice(0, MAX_ROWS - written).map((r) => {
          const metrics = r.metrics ?? {};
          return [
            r.occurredAt,
            r.jobReadableId,
            r.serialNumber,
            r.stepName,
            r.stepKey,
            r.position,
            r.attempt,
            r.verdict,
            r.verdictSource,
            r.failureReason,
            r.source,
            ...metricKeys.map((key) => metrics[key]?.value ?? null),
            JSON.stringify(metrics),
            r.data ? JSON.stringify(r.data) : null,
            (r.files ?? []).map((f) => f.path).join("; ")
          ];
        });
        written += rows.length;
        if (rows.length > 0) {
          // Each page's lines without their header line.
          const lines = encodeCsvTable(header, rows);
          controller.enqueue(
            encoder.encode(lines.slice(lines.indexOf("\r\n")))
          );
        }
        if (!page.nextCursor || written >= MAX_ROWS) {
          controller.close();
          return;
        }
        const next = await api.production.getInspectionResults({
          jobId,
          stepKey,
          limit: PAGE,
          cursor: page.nextCursor,
          includeFiles: true
        });
        if (next.error) {
          controller.error(new Error(next.error.message));
          return;
        }
        page = next.data;
        if (rows.length > 0) return;
      }
    }
  });

  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="inspection-results-${jobId}.csv"`
    }
  });
}
