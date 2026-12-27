// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

"use client";
import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  IconButton,
  toast
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import { useFetchers, useParams } from "react-router";
import { z } from "zod";
import { Tags } from "~/components/Form";
import { OperationStatusIcon } from "~/components/Icons";
import { usePermissions, useRouteData } from "~/hooks";
import { useTags } from "~/hooks/useTags";
import { jobOperationStatus } from "~/modules/production/production.models";
import type { Job, JobOperation } from "~/modules/production/types";
import type { action as statusAction } from "~/routes/x+/job+/methods+/operation.status";
import { path } from "~/utils/path";

function useOptimisticJobStatus(operationId: string) {
  const fetchers = useFetchers();
  const pendingUpdate = fetchers.find(
    (f) =>
      f.formData?.get("id") === operationId &&
      f.key === `jobOperation:${operationId}`
  );
  return pendingUpdate?.formData?.get("status") as
    | JobOperation["status"]
    | undefined;
}

export function JobOperationStatus({
  operation,
  jobStatus,
  className,
  onChange
}: {
  operation: { id?: string; status: JobOperation["status"]; jobId?: string };
  /** The job's status where no job route is matched (the method editor). */
  jobStatus?: Job["status"];
  className?: string;
  onChange?: (status: JobOperation["status"]) => void;
}) {
  const { t } = useLingui();
  const params = useParams();
  const jobId = params.jobId ?? operation.jobId;
  if (!jobId) throw new Error("Job ID is required");

  const routeData = useRouteData<{ job: Job }>(path.to.job(jobId));
  const isPaused = (routeData?.job?.status ?? jobStatus) === "Paused";
  const fetcher = useAction<typeof statusAction>({
    key: `jobOperation:${operation.id}`,
    onSuccess: ({ data }) => {
      if (data?.warning) toast.error(data.warning);
    }
  });
  const permissions = usePermissions();
  const optimisticStatus = useOptimisticJobStatus(operation.id!);

  const isDisabled = !permissions.has(Permissions.Production.Jobs.Edit);

  const { submit } = fetcher;
  const onOperationStatusChange = useCallback(
    (id: string, status: JobOperation["status"]) => {
      onChange?.(status);
      submit(
        { id, status },
        { method: "post", action: path.to.jobOperationStatus }
      );
    },
    [submit, onChange]
  );

  const currentStatus =
    optimisticStatus || (isPaused ? "Paused" : operation.status);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          size="sm"
          variant="ghost"
          className={className}
          aria-label={t`Change status`}
          icon={<OperationStatusIcon status={currentStatus} />}
          isDisabled={isDisabled}
        />
      </DropdownMenuTrigger>
      {!isDisabled && (
        <DropdownMenuContent align="start">
          <DropdownMenuRadioGroup
            value={currentStatus}
            onValueChange={(status) =>
              onOperationStatusChange(
                operation.id!,
                status as JobOperation["status"]
              )
            }
          >
            {jobOperationStatus.map((status) => (
              <DropdownMenuRadioItem key={status} value={status}>
                <DropdownMenuIcon
                  icon={<OperationStatusIcon status={status} />}
                />
                <span>{status}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  );
}

export function JobOperationTags({
  operation,
  availableTags
}: {
  operation: { id?: string; tags: string[] | null };
  availableTags: { name: string }[];
}) {
  const { onUpdateTags } = useTags({ id: operation.id, table: "jobOperation" });

  if (!operation.id) return null;

  return (
    <ValidatedForm
      defaultValues={{
        tags: operation.tags ?? []
      }}
      validator={z.object({
        tags: z.array(z.string()).optional()
      })}
    >
      <Tags
        availableTags={availableTags}
        label=""
        name="tags"
        table="operation"
        maxPreview={3}
        inline
        onChange={onUpdateTags}
      />
    </ValidatedForm>
  );
}
