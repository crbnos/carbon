// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { fetchAllRecords } from "@carbon/database";
import { anyOf, holdsGate, pagesOf } from "@carbon/database/access";
import { quoteFilterValue } from "@carbon/utils/supabase";
import {
  now,
  parseDateTime,
  toCalendarDateTime,
  toZoned
} from "@internationalized/date";
import type { LoaderFunctionArgs } from "react-router";
import { KPIs } from "~/modules/production/production.models";
import { getWorkCenterUtilization } from "~/modules/production/production.utils";
import { makeDurations } from "~/utils/duration";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, permissions } = await authorize(
    request,
    anyOf(pagesOf("production"), "View")
  );
  const url = new URL(request.url);
  const searchParams = new URLSearchParams(url.search);

  const start = String(searchParams.get("start"));
  const end = String(searchParams.get("end"));

  const startDate = toCalendarDateTime(parseDateTime(start));
  const endDate = toCalendarDateTime(parseDateTime(end));

  const daysBetween = endDate.compare(startDate);

  // Calculate previous period dates
  const previousEnd = startDate;
  const previousStart = startDate.add({ days: -daysBetween });

  const interval = searchParams.get("interval");

  const { key } = params;

  if (
    !key ||
    !start ||
    !end ||
    !interval ||
    daysBetween < 1 ||
    daysBetween > 500
  )
    return {
      data: [],
      previousPeriodData: []
    };

  const kpi = KPIs.find((k) => k.key === key);
  if (!kpi || !holdsGate(permissions, kpi.gate, companyId))
    return {
      data: [],
      previousPeriodData: []
    };

  switch (kpi.key) {
    case "utilization": {
      // Instants, as the events' times are: a time without its zone would be
      // read in the database's or the server's zone. The read and the cut in
      // getWorkCenterUtilization take the same instants.
      const [current, previous] = [
        { start: startDate, end: endDate },
        { start: previousStart, end: previousEnd }
      ].map((period) => ({
        start: toZoned(period.start, "UTC").toAbsoluteString(),
        end: toZoned(period.end, "UTC").toAbsoluteString()
      }));

      const [workCenters, productionEvents, previousProductionEvents] =
        await Promise.all([
          // Active or not: time logged before a deactivation stays in range.
          client
            .from("workCenter")
            .select("id, name")
            .eq("companyId", companyId),
          // Paged: one read stops at PostgREST's 1,000 rows, and a busy
          // period has more timers than that. Every timer that overlaps the
          // period, also one that started before it or ended after it.
          fetchAllRecords(() =>
            client
              .from("productionEvent")
              .select("startTime, endTime, workCenterId")
              .eq("companyId", companyId)
              .lt("startTime", current.end)
              .or(
                `endTime.gt.${quoteFilterValue(current.start)},endTime.is.null`
              )
              .order("id")
          ),
          fetchAllRecords(() =>
            client
              .from("productionEvent")
              .select("startTime, endTime, workCenterId")
              .eq("companyId", companyId)
              .lt("startTime", previous.end)
              .or(
                `endTime.gt.${quoteFilterValue(previous.start)},endTime.is.null`
              )
              .order("id")
          )
        ]);

      const [data, previousPeriodData] = [
        { events: productionEvents.data ?? [], period: current },
        { events: previousProductionEvents.data ?? [], period: previous }
      ].map(({ events, period }) =>
        getWorkCenterUtilization(events, workCenters.data ?? [], {
          ...period,
          now: now("UTC").toAbsoluteString()
        })
      );

      return {
        data,
        previousPeriodData
      };
    }
    case "estimatesVsActuals": {
      const jobs = await client
        .from("job")
        .select(
          "id, jobId, customerId, estimatedTime, actualTime, completedDate"
        )
        .eq("companyId", companyId)
        .gte("completedDate", start)
        .lte("completedDate", end)
        .not("completedDate", "is", null);

      if (jobs.error || !jobs.data || jobs.data.length === 0) {
        return {
          data: [],
          previousPeriodData: []
        };
      }

      const [jobOperations, productionEvents] = await Promise.all([
        client
          .from("jobOperation")
          .select("*")
          .in("jobId", jobs.data?.map((job) => job.id) ?? []),
        client
          .from("productionEvent")
          .select("*, ...jobOperation(jobId)")
          .eq("companyId", companyId)
          .in("jobOperation.jobId", jobs.data?.map((job) => job.id) ?? [])
      ]);

      const jobOperationsByJobId = jobOperations.data?.reduce(
        (acc, operation) => {
          if (!acc[operation.jobId]) {
            acc[operation.jobId] = [];
          }
          acc[operation.jobId].push(operation);
          return acc;
        },
        {} as Record<string, typeof jobOperations.data>
      );

      const productionEventsByJobId = productionEvents.data?.reduce(
        (acc, event) => {
          if (!acc[event.jobId]) {
            acc[event.jobId] = [];
          }
          acc[event.jobId].push(event);
          return acc;
        },
        {} as Record<string, typeof productionEvents.data>
      );

      const data: {
        key: string;
        actual: number;
        estimate: number;
        difference: number;
      }[] = [];

      // Calculate totals for each job
      for (const job of jobs.data) {
        const jobId = job.id;

        // Calculate estimated time from job operations
        const operations = jobOperationsByJobId?.[jobId] || [];
        const estimatedTime = operations.reduce((total, operation) => {
          const withDurations = makeDurations(operation);
          return total + withDurations.duration;
        }, 0);

        // Calculate actual time from production events
        const events = productionEventsByJobId?.[jobId] || [];
        const actualTime = events.reduce((total, event) => {
          const startTime = new Date(event.startTime).getTime();
          const endTime = event.endTime
            ? new Date(event.endTime).getTime()
            : new Date().getTime();
          return total + (endTime - startTime);
        }, 0);

        data.push({
          key: job.jobId,
          actual: actualTime,
          estimate: estimatedTime,
          difference:
            estimatedTime === 0
              ? 0
              : (actualTime - estimatedTime) / estimatedTime
        });
      }

      return {
        data: data.sort((a, b) => a.difference - b.difference),
        previousPeriodData: []
      };
    }

    case "completionTime": {
      const [jobs, previousJobs] = await Promise.all([
        client
          .from("job")
          .select("id, jobId, secondsToComplete")
          .eq("companyId", companyId)
          .gte("completedDate", start)
          .lte("completedDate", end)
          .not("completedDate", "is", null)
          .not("releasedDate", "is", null),
        client
          .from("job")
          .select("id, jobId, secondsToComplete")
          .eq("companyId", companyId)
          .gte("completedDate", previousStart.toString())
          .lte("completedDate", previousEnd.toString())
          .not("completedDate", "is", null)
          .not("releasedDate", "is", null)
      ]);

      const [data, previousPeriodData] = [
        jobs.data ?? [],
        previousJobs.data ?? []
      ].map((jobs) =>
        jobs
          .map((job) => ({
            key: job.jobId,
            value: (job.secondsToComplete ?? 0) * 1000
          }))
          .sort((a, b) => b.value - a.value)
      );

      return {
        data,
        previousPeriodData
      };
    }
    default:
      throw new Error(`Invalid KPI key: ${key}`);
  }
}
