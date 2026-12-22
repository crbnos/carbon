// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { holdsGate, Permissions } from "@carbon/database/access";
import { fetchAll } from "@carbon/database/fetch-all";
import { EPSILON } from "@carbon/database/precision";
import { getLogger } from "@carbon/logger";
import { chunkArray } from "@carbon/utils/arrays";
import { datetime } from "@carbon/utils/datetime";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData, useParams } from "react-router";
import { usePermissions, useRouteData } from "~/hooks";
import {
  buildProjectCostFigures,
  contractLinesBillingProject,
  summarizeMilestones
} from "~/modules/projects/projects.models";
import {
  getProjectContractRevenue,
  getProjectContracts,
  getProjectJobs
} from "~/modules/projects/projects.service";
import { sumInBase } from "~/modules/projects/projects.utils";
import type { Project } from "~/modules/projects/types";
import ProjectMembers from "~/modules/projects/ui/Project/ProjectMembers";
import ProjectOverview from "~/modules/projects/ui/Project/ProjectOverview";
import {
  CONTRACT_READ_GATE,
  currentContractLines,
  projectContractFunded
} from "~/modules/sales/sales.models";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { path } from "~/utils/path";

const logger = getLogger("erp", "project-overview");

/** The rows the Coming up and Recent activity cards show. */
const COMING_UP_LIMIT = 6;
const ACTIVITY_LIMIT = 6;

/** Ids per `.in()` request, so the URL stays short. */
const INVOICE_ID_BATCH_SIZE = 100;

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api, client, companyId, permissions } = await authorize(
    request,
    Permissions.Projects.Projects.View
  );

  const { projectId } = params;
  if (!projectId) throw new Error("Could not find projectId");

  // The project contract (the Contract card and its Needs attention rows) is
  // sales data; billing review also needs Edit on Approvals.
  const canViewSales = holdsGate(permissions, CONTRACT_READ_GATE, companyId);
  const canReviewBilling =
    canViewSales &&
    holdsGate(permissions, Permissions.Projects.Approvals.Edit, companyId);

  const [
    elements,
    costSummary,
    milestones,
    openEntries,
    timeZone,
    members,
    comments,
    costs,
    projectContracts,
    billingReview,
    projectJobs
  ] = await Promise.all([
    api.projects.getProjectElements({ projectId }),
    api.projects.getProjectCostSummary({ projectId }),
    api.projects.getProjectMilestones({ projectId }),
    api.projects.getProjectOpenTimesheetEntries({ projectId }),
    getCompanyTimeZone(client, companyId),
    api.projects.getProjectMembers({ projectId }),
    // Recent activity: the latest comments and posted costs of the project.
    client
      .from("projectElementComment")
      .select(
        "id, createdAt, createdBy, element:projectElement!projectElementComment_element_fkey!inner(id, name, projectId)"
      )
      .eq("element.projectId", projectId)
      .eq("companyId", companyId)
      .order("createdAt", { ascending: false })
      .limit(ACTIVITY_LIMIT),
    client
      .from("projectLedger")
      .select(
        "id, createdAt, createdBy, costType, quantity, unitOfMeasureCode, amount, employeeId, itemId, reversalOfId, element:projectElement!projectLedger_element_fkey(id, name)"
      )
      .eq("projectId", projectId)
      .eq("companyId", companyId)
      .order("createdAt", { ascending: false })
      .limit(ACTIVITY_LIMIT),
    // The project contracts that bill the project, by header or by line,
    // with their lines.
    canViewSales ? getProjectContracts(client, { companyId, projectId }) : null,
    // The project's contract billable items that wait for review.
    canReviewBilling
      ? client
          .from("projectBillableItem")
          .select("id", { count: "exact", head: true })
          .eq("companyId", companyId)
          .eq("projectId", projectId)
          .not("customerContractLineId", "is", null)
          .in("status", ["Unbilled", "On Hold"])
      : null,
    // The jobs the tasks' plan lines made: the job rows of Needs attention.
    getProjectJobs(client, projectId, companyId)
  ]);

  for (const [what, result] of [
    ["elements", elements],
    ["cost summary", costSummary],
    ["milestones", milestones],
    ["open time", openEntries],
    ["members", members],
    ["comments", comments],
    ["costs", costs],
    ["project contracts", projectContracts],
    ["billable items to review", billingReview],
    ["jobs", projectJobs]
  ] as const) {
    if (result?.error) {
      logger.error("Failed to load a part of the project overview", {
        what,
        companyId,
        projectId,
        error: result.error
      });
    }
  }

  const today = datetime.today(timeZone).toString();
  const elementRows = elements.data ?? [];

  // The Contract card: every confirmed project contract (Active or Ended)
  // together, counting only the lines that bill this project. Billing lines
  // (T&M, Cost Plus) give the cost, billed and unbilled amounts; a Fixed
  // Price line is billed by its invoiced billing events. Three reads,
  // whatever the number of lines.
  const contracts = projectContracts?.data ?? [];
  const confirmed = contracts.filter((contract) => contract.status !== "Draft");
  const confirmedLines = confirmed.flatMap((contract) =>
    contractLinesBillingProject(contract, projectId)
  );
  // The card is in the base currency. A contract with billing lines is in
  // base already; a Fixed Price contract may not be, so its amounts are
  // converted before they are added: funded at the contract's rate, billed at
  // each invoice's own rate, and revenue as the ledger booked it.
  const rateOfLine = new Map(
    confirmed.flatMap((contract) =>
      contract.lines.map((line) => [line.id, contract.exchangeRate] as const)
    )
  );
  // Funded counts each line once at its current terms: an amendment's copy
  // replaces the line it amends, on whichever project the copy now bills.
  const funded = sumInBase(
    confirmed.map((contract) => ({
      amount: projectContractFunded(
        contractLinesBillingProject(
          { ...contract, lines: currentContractLines(contract.lines) },
          projectId
        )
      ),
      exchangeRate: contract.exchangeRate
    }))
  );
  const confirmedLineIds = confirmedLines.map((line) => line.id);
  // The card is gated on the contracts (`canViewSales` above), but what the
  // ledger posted is Accounting's and an invoice's rate is Invoicing's, so the
  // reader's own client would leave both out. Only totals leave the server.
  const trusted = getCarbonServiceRole();
  const billingLineIds = confirmedLines
    .filter((line) => line.billingMethod !== "Fixed")
    .map((line) => line.id);
  const fixedLineIds = confirmedLines
    .filter((line) => line.billingMethod === "Fixed")
    .map((line) => line.id);
  const [funding, revenue, fixedBilled, postedRevenue] =
    confirmed.length > 0
      ? await Promise.all([
          api.sales.getContractLineFunding({
            lineIds: billingLineIds,
            asOf: today
          }),
          getProjectContractRevenue(client, {
            companyId,
            lineIds: confirmedLineIds
          }),
          fixedLineIds.length > 0
            ? client
                .from("customerContractInvoiceLine")
                .select(
                  "amount, customerContractLineId, invoice:customerContractInvoice!customerContractInvoiceLine_invoice_fkey!inner(status, salesInvoiceId)"
                )
                .eq("companyId", companyId)
                .in("customerContractLineId", fixedLineIds)
                .in("invoice.status", ["Invoiced", "Billed Externally"])
            : null,
          // What the recognition runs posted, already in base at the rates
          // they booked (the period end's, or the deferral's carried rate).
          fetchAll<{ amount: number }>(() =>
            trusted
              .from("revenueRecognitionSchedule")
              .select("amount")
              .eq("companyId", companyId)
              .in("customerContractLineId", confirmedLineIds)
              .in("type", ["Deferral", "Accrual"])
              .eq("status", "Posted")
              .not("customerContractRevenueId", "is", null)
              .order("id")
          )
        ])
      : [null, null, null, null];
  // A Draft invoice's rate can change before it posts, so billed amounts
  // convert at their invoice's rate; one billed externally has no invoice.
  const salesInvoiceIds = [
    ...new Set(
      (fixedBilled?.data ?? []).flatMap((row) =>
        row.invoice.salesInvoiceId ? [row.invoice.salesInvoiceId] : []
      )
    )
  ];
  const invoiceRates = await Promise.all(
    chunkArray(salesInvoiceIds, INVOICE_ID_BATCH_SIZE).map((ids) =>
      trusted
        .from("salesInvoice")
        .select("id, exchangeRate")
        .eq("companyId", companyId)
        .in("id", ids)
    )
  );
  const invoiceRatesError =
    invoiceRates.find((result) => result.error)?.error ?? null;
  for (const [what, result] of [
    ["contract funding", funding],
    ["contract revenue", revenue],
    ["fixed price billing", fixedBilled],
    ["posted contract revenue", postedRevenue],
    ["contract invoice rates", { error: invoiceRatesError }]
  ] as const) {
    if (result?.error) {
      logger.error("Failed to load a part of the project overview", {
        what,
        companyId,
        projectId,
        error: result.error
      });
    }
  }
  const rateOfInvoice = new Map(
    invoiceRates.flatMap((result) =>
      (result.data ?? []).map((row) => [row.id, row.exchangeRate] as const)
    )
  );
  const fixedBilledInBase = sumInBase(
    (fixedBilled?.data ?? []).map((row) => ({
      amount: Number(row.amount),
      exchangeRate:
        (row.invoice.salesInvoiceId
          ? rateOfInvoice.get(row.invoice.salesInvoiceId)
          : rateOfLine.get(row.customerContractLineId)) ?? null
    }))
  );
  const externalRevenue = sumInBase(
    Object.entries(revenue?.data ?? {}).map(([lineId, line]) => ({
      amount: line.recognizedExternallyToDate,
      exchangeRate: rateOfLine.get(lineId) ?? null
    }))
  );
  const unusableRates =
    funded.unusableRates +
    fixedBilledInBase.unusableRates +
    externalRevenue.unusableRates;
  if (unusableRates > 0) {
    logger.warning("Project contract amounts with no usable exchange rate", {
      companyId,
      projectId,
      unusableRates
    });
  }
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const fundingRows = funding?.data ?? [];
  const contract =
    confirmed.length > 0
      ? {
          // The card links the first Active contract, else the first one.
          id: (
            confirmed.find((row) => row.status === "Active") ?? confirmed[0]!
          ).id,
          funded: funded.total,
          incurred: sum(fundingRows.map((row) => Number(row.incurred))),
          // A total missing one of its reads would read as a smaller amount.
          billed:
            funding?.error || fixedBilled?.error || invoiceRatesError
              ? null
              : sum(fundingRows.map((row) => Number(row.billed))) +
                fixedBilledInBase.total,
          unbilled: sum(fundingRows.map((row) => Number(row.unbilled))),
          revenue:
            postedRevenue?.error || revenue?.error
              ? null
              : sum(
                  (postedRevenue?.data ?? []).map((row) => Number(row.amount))
                ) + externalRevenue.total
        }
      : null;
  const draftContract = contracts.find(
    (contract) => contract.status === "Draft"
  );

  // The project total, as the Costs page's "Project total" row shows it.
  const { project: figures } = buildProjectCostFigures(
    elementRows.map((element) => ({
      id: element.id,
      parentId: element.parentId,
      budget: element.budget,
      estimateAtCompletion: null
    })),
    costSummary.data ?? []
  );

  const milestoneSummaries = summarizeMilestones({
    milestones: milestones.data ?? [],
    elements: elementRows,
    costSummary: costSummary.data ?? [],
    today
  });

  // Progress counts the work: every element with no children of its own,
  // so a System that groups five Tasks counts five, not six. A Parameter is
  // no work, and does not make its parent a group.
  const trackable = elementRows.filter(
    (element) => element.type !== "Parameter"
  );
  const parentIds = new Set(trackable.map((element) => element.parentId));
  const work = trackable.filter((element) => !parentIds.has(element.id));
  const stateCounts: Record<string, number> = {};
  for (const element of work) {
    stateCounts[element.stateId] = (stateCounts[element.stateId] ?? 0) + 1;
  }
  const isOpen = (group: string | undefined) =>
    group === "Backlog" || group === "Unstarted" || group === "Started";
  const open = work.filter((element) => isOpen(element.state?.group));
  // Coming up lists every open element with a target date, groups included.
  const comingUp = trackable
    .filter((element) => isOpen(element.state?.group))
    .filter((element) => element.targetDate)
    .sort((a, b) => (a.targetDate ?? "").localeCompare(b.targetDate ?? ""))
    .slice(0, COMING_UP_LIMIT)
    .map((element) => ({
      id: element.id,
      name: element.name,
      stateGroup: element.state!.group,
      stateColor: element.state!.color,
      priority: element.priority,
      targetDate: element.targetDate!,
      ownerId: element.ownerId
    }));

  const activity = [
    ...(comments.data ?? []).map((comment) => ({
      id: comment.id,
      kind: "comment" as const,
      at: comment.createdAt,
      userId: comment.createdBy,
      element: { id: comment.element.id, name: comment.element.name },
      costType: null,
      quantity: null,
      unitOfMeasureCode: null,
      amount: null,
      itemId: null,
      isReversal: false
    })),
    ...(costs.data ?? []).map((cost) => ({
      id: cost.id,
      kind: "cost" as const,
      at: cost.createdAt,
      userId: cost.employeeId ?? cost.createdBy,
      element: cost.element
        ? { id: cost.element.id, name: cost.element.name }
        : null,
      costType: cost.costType,
      quantity: cost.quantity === null ? null : Number(cost.quantity),
      unitOfMeasureCode: cost.unitOfMeasureCode,
      amount: Number(cost.amount),
      itemId: cost.itemId,
      isReversal: Boolean(cost.reversalOfId)
    }))
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, ACTIVITY_LIMIT);

  // Needs attention reads the jobs the tasks' plan lines made, once per
  // task; a Cancelled job counts for nothing. A job's finish is the
  // scheduler's forecast, as a day in the company's time zone, else its due
  // date.
  const isJobDone = (status: string) =>
    status === "Completed" || status === "Closed";
  const jobRows = (projectJobs.data ?? []).filter(
    (row) => row.job.status !== "Cancelled"
  );
  type ProjectJob = (typeof jobRows)[number]["job"];
  const jobsByTask = new Map<string, ProjectJob[]>();
  const jobsByClin = new Map<string, ProjectJob[]>();
  for (const { projectElementId, job } of jobRows) {
    const taskJobs = jobsByTask.get(projectElementId) ?? [];
    if (!taskJobs.some((row) => row.id === job.id)) taskJobs.push(job);
    jobsByTask.set(projectElementId, taskJobs);
    if (!job.customerContractLineId) continue;
    const clinJobs = jobsByClin.get(job.customerContractLineId) ?? [];
    if (!clinJobs.some((row) => row.id === job.id)) clinJobs.push(job);
    jobsByClin.set(job.customerContractLineId, clinJobs);
  }

  const elementById = new Map(
    elementRows.map((element) => [element.id, element])
  );
  const lateJobs: { id: string; jobId: string; elementName: string }[] = [];
  const completeTasks: {
    id: string;
    name: string;
    jobId: string;
    jobCount: number;
  }[] = [];
  for (const [elementId, taskJobs] of jobsByTask) {
    const element = elementById.get(elementId);
    if (!element || !isOpen(element.state?.group)) continue;
    // A complete job does not complete its task: test or inspection work
    // can remain, so the user decides.
    if (taskJobs.every((job) => isJobDone(job.status))) {
      completeTasks.push({
        id: element.id,
        name: element.name,
        jobId: taskJobs[0]!.jobId,
        jobCount: taskJobs.length
      });
      continue;
    }
    const targetDate = element.targetDate;
    if (!targetDate) continue;
    for (const job of taskJobs) {
      if (isJobDone(job.status)) continue;
      const finish = job.projectedCompletionAt
        ? datetime.businessDay(job.projectedCompletionAt, timeZone).toString()
        : job.dueDate;
      if (finish && finish > targetDate) {
        lateJobs.push({
          id: job.id,
          jobId: job.jobId,
          elementName: element.name
        });
      }
    }
  }

  // A part CLIN with a complete job and units not delivered: its jobs'
  // quantity complete, at most the line's quantity, less the Posted
  // Customer Contract shipments of the line. One read for every CLIN.
  const doneClinIds = [...jobsByClin.entries()]
    .filter(([, clinJobs]) => clinJobs.some((job) => isJobDone(job.status)))
    .map(([lineId]) => lineId);
  const deliveries =
    canViewSales && doneClinIds.length > 0
      ? await client
          .from("shipmentLine")
          .select(
            "lineId, shippedQuantity, shipment:shipment!shipmentLine_shipmentId_fkey!inner(status, sourceDocument)"
          )
          .eq("companyId", companyId)
          .in("lineId", doneClinIds)
          .eq("shipment.status", "Posted")
          .eq("shipment.sourceDocument", "Customer Contract")
      : null;
  if (deliveries?.error) {
    logger.error("Failed to load a part of the project overview", {
      what: "contract deliveries",
      companyId,
      projectId,
      error: deliveries.error
    });
  }
  const delivered = new Map<string, number>();
  for (const line of deliveries?.data ?? []) {
    if (!line.lineId) continue;
    delivered.set(
      line.lineId,
      (delivered.get(line.lineId) ?? 0) + Number(line.shippedQuantity)
    );
  }
  const lineQuantity = new Map(
    contracts.flatMap((contract) =>
      contract.lines.map((line) => [line.id, Number(line.quantity)] as const)
    )
  );
  const undeliveredJobs = doneClinIds.flatMap((lineId) => {
    const clinJobs = jobsByClin.get(lineId) ?? [];
    const complete = sum(clinJobs.map((job) => Number(job.quantityComplete)));
    const cap = lineQuantity.get(lineId);
    const deliverable = cap === undefined ? complete : Math.min(complete, cap);
    const remaining = deliverable - (delivered.get(lineId) ?? 0);
    const job = clinJobs.find((row) => isJobDone(row.status));
    if (!job || remaining <= EPSILON) return [];
    return [{ id: job.id, jobId: job.jobId, remaining }];
  });

  return {
    today,
    figures: {
      budget: figures.budget,
      committed: figures.committed,
      actual: figures.actual
    },
    progress: {
      stateCounts,
      total: work.length,
      done: work.filter((e) => e.state?.group === "Completed").length,
      cancelled: work.filter((e) => e.state?.group === "Cancelled").length,
      overdue: open.filter((e) => e.targetDate && e.targetDate < today).length
    },
    comingUp,
    milestones: milestoneSummaries.map((milestone) => ({
      id: milestone.id,
      name: milestone.name,
      endDate: milestone.endDate,
      completedAt: milestone.completedAt
    })),
    activity,
    openTimeCount: openEntries.data?.length ?? 0,
    members: members.data ?? [],
    contract,
    // Null when the user cannot view sales: no contract row shows then.
    contractAttention: canViewSales
      ? {
          hasProjectContract: contracts.length > 0,
          draftContract: draftContract
            ? {
                id: draftContract.id,
                customerContractId: draftContract.customerContractId
              }
            : null,
          billingReviewCount: billingReview?.count ?? 0,
          undeliveredJobs
        }
      : null,
    jobAttention: { lateJobs, completeTasks }
  };
}

/**
 * The project's Overview: a dashboard of quiet cards. The left column is the
 * work (About, Progress, Coming up, Budget, Needs attention); the right is
 * the project (Details, each field saved as it changes, Milestones, Members,
 * Recent activity). There is no Settings page.
 */
export default function ProjectOverviewRoute() {
  const { projectId } = useParams();
  if (!projectId) throw new Error("projectId not found");
  const data = useLoaderData<typeof loader>();
  const routeData = useRouteData<{ project: Project }>(
    path.to.project(projectId)
  );
  const permissions = usePermissions();
  const project = routeData?.project;
  const isDisabled =
    !permissions.has(Permissions.Projects.Projects.Edit) ||
    project?.status === "Closed";

  return (
    <ProjectOverview
      {...data}
      members={
        project?.restrictCharging ? (
          <ProjectMembers
            projectId={projectId}
            members={data.members}
            action={path.to.projectSettings(projectId)}
            isDisabled={isDisabled}
          />
        ) : null
      }
    />
  );
}
