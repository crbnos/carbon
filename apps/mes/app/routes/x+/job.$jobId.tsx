// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getLogger } from "@carbon/logger";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Heading,
  IconButton,
  SidebarTrigger,
  ToggleGroup,
  ToggleGroupItem,
  useLocalStorage,
  useViewport
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  LuArrowLeft,
  LuClipboardCheck,
  LuList,
  LuTriangleAlert,
  LuWorkflow
} from "react-icons/lu";
import {
  type LoaderFunctionArgs,
  type MetaFunction,
  Link,
  useLoaderData
} from "react-router";
import { JobDag } from "#/components/JobDag";
import { JobOperationsList } from "#/components/JobDag/JobOperationsList";
import { MesAppBar } from "#/components/MesAppBar";
import {
  getJobOperationDependencies,
  getJobOperations
} from "#/services/operations.service";
import { getFirstArticlePlansMissingForJob } from "#/services/quality.server";
import { getOpenFirstArticleInspectionsForJob } from "#/services/quality.service";
import type { Handle } from "#/utils/handle";
import { recordMeta } from "#/utils/meta";
import { path } from "#/utils/path";

export const handle: Handle = {
  erpLink: ({ params }) =>
    params.jobId ? path.to.jobDetail(params.jobId) : undefined,
  realtime: [
    { table: "job", column: "id", param: "jobId" },
    { table: "jobOperation", column: "jobId", param: "jobId" }
  ]
};

const logger = getLogger("mes", "job-dag");

export const meta: MetaFunction<typeof loader> = ({ data }) =>
  recordMeta(data?.readableId, "Job");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { companyId } = await authorize(request, {});
  const serviceRole = getCarbonServiceRole();

  const { jobId } = params;
  if (!jobId) throw new Error("Could not find jobId");

  // Service-role reads below are keyed on jobId alone, so the job must be
  // verified as this company's before any of them run.
  const job = await serviceRole
    .from("job")
    .select("jobId")
    .eq("id", jobId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (!job.data) {
    logger.warning("Job not found in company", {
      companyId,
      jobId,
      error: job.error
    });
    throw redirect(path.to.jobs);
  }

  const [operations, dependencies, firstArticles, firstArticlePlansMissing] =
    await Promise.all([
      getJobOperations(serviceRole, jobId),
      getJobOperationDependencies(serviceRole, jobId),
      getOpenFirstArticleInspectionsForJob(serviceRole, jobId, companyId),
      // Parts that need a first article but resolve no plan — the ERP release
      // blocker, which an MES auto-start skips. Warned about, never blocking.
      getFirstArticlePlansMissingForJob(serviceRole, { jobId, companyId })
    ]);

  return {
    readableId: job.data.jobId ?? jobId,
    operations: operations.data ?? [],
    dependencies: dependencies.data ?? [],
    firstArticles: (firstArticles.data ?? []).map((lot) => ({
      id: lot.id,
      inspectionId: lot.inspectionId,
      itemReadableId: lot.item?.readableId ?? lot.itemReadableId ?? null
    })),
    firstArticlePlansMissing
  };
}

type JobView = "list" | "chart";

// Per device: the operator's last choice for every job page.
const JOB_VIEW_KEY = "mes-job-operations-view";

export default function JobDagRoute() {
  const {
    readableId,
    operations,
    dependencies,
    firstArticles,
    firstArticlePlansMissing
  } = useLoaderData<typeof loader>();
  const { isPhone } = useViewport();
  const { t } = useLingui();
  const [view, setView] = useLocalStorage<JobView>(JOB_VIEW_KEY, "list");

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <MesAppBar
        title={readableId}
        subtitle={<Trans>Jobs</Trans>}
        back={{ to: path.to.jobs }}
        actions={
          <IconButton
            aria-label={view === "list" ? t`Flow chart view` : t`List view`}
            variant="ghost"
            size="lg"
            icon={view === "list" ? <LuWorkflow /> : <LuList />}
            onClick={() => setView(view === "list" ? "chart" : "list")}
          />
        }
      />
      {!isPhone && (
        <header className="sticky top-0 z-10 flex h-[var(--header-height)] shrink-0 items-center gap-2 border-b bg-card max-md:hidden">
          <div className="flex items-center gap-2 px-2">
            <SidebarTrigger />
            <Link
              to={path.to.jobs}
              aria-label={t`Back`}
              className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
            >
              <LuArrowLeft className="w-4 h-4" aria-hidden />
            </Link>
            <Heading as="h1" size="h4">
              {readableId}
            </Heading>
          </div>
          <ToggleGroup
            type="single"
            aria-label={t`View`}
            value={view}
            onValueChange={(value) => {
              if (value) setView(value as JobView);
            }}
            className="ml-auto px-2"
          >
            <ToggleGroupItem value="list" aria-label={t`List view`}>
              <LuList />
            </ToggleGroupItem>
            <ToggleGroupItem value="chart" aria-label={t`Flow chart view`}>
              <LuWorkflow />
            </ToggleGroupItem>
          </ToggleGroup>
        </header>
      )}

      {firstArticles.length > 0 || firstArticlePlansMissing.length > 0 ? (
        <div className="flex flex-col gap-2 border-b bg-card px-4 py-3">
          {firstArticlePlansMissing.map(({ jobMakeMethodId, description }) => (
            <Alert key={jobMakeMethodId} variant="warning">
              <LuTriangleAlert />
              <AlertTitle>
                <Trans>First article plan missing for {description}</Trans>
              </AlertTitle>
              <AlertDescription>
                <Trans>
                  Tell quality — this part needs a first article, but it has no
                  active inspection plan.
                </Trans>
              </AlertDescription>
            </Alert>
          ))}
          {firstArticles.map((firstArticle) => (
            <Alert key={firstArticle.id} variant="warning">
              <LuClipboardCheck />
              <AlertTitle>
                <Trans>
                  First article required for{" "}
                  {firstArticle.itemReadableId ?? firstArticle.inspectionId}
                </Trans>
              </AlertTitle>
              <AlertDescription>
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <span className="text-pretty tabular-nums">
                    {firstArticle.inspectionId}
                  </span>
                  <Button variant="secondary" asChild>
                    <Link to={path.to.firstArticle(firstArticle.id)}>
                      <Trans>Inspect</Trans>
                    </Link>
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          ))}
        </div>
      ) : null}

      {view === "chart" ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <JobDag operations={operations} dependencies={dependencies} />
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin scrollbar-thumb-accent scrollbar-track-transparent">
          <JobOperationsList
            operations={operations}
            dependencies={dependencies}
          />
        </div>
      )}
    </div>
  );
}
