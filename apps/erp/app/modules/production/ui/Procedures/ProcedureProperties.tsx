// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { Select, ValidatedForm } from "@carbon/form";
import { toastServiceError, useAction } from "@carbon/query";
import {
  Button,
  Copy,
  HStack,
  Subheading,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import { LuCopy, LuKeySquare, LuLink } from "react-icons/lu";
import { useParams } from "react-router";
import { z } from "zod";
import Assignee, { useOptimisticAssignment } from "~/components/Assignee";
import { Process, Tags } from "~/components/Form";
import { usePermissions, useRouteData } from "~/hooks";
import { useTags } from "~/hooks/useTags";
import { procedureStatus } from "~/modules/production/production.models";
import type { Procedure } from "~/modules/production/types";
import type { action } from "~/routes/x+/items+/update";
import { path } from "~/utils/path";
import { copyToClipboard } from "~/utils/string";
import ProcedureStatus from "./ProcedureStatus";

const ProcedureProperties = () => {
  const { id } = useParams();
  const { t } = useLingui();
  if (!id) throw new Error("id not found");

  const routeData = useRouteData<{
    procedure: Procedure;
    tags: { name: string }[];
  }>(path.to.procedure(id));

  const fetcher = useAction<typeof action>({
    onError: (data) => {
      toastServiceError(data);
    }
  });
  const onUpdate = useCallback(
    (field: "name" | "processId" | "status", value: string | null) => {
      const formData = new FormData();

      formData.append("ids", id);
      formData.append("field", field);

      formData.append("value", value?.toString() ?? "");
      fetcher.submit(formData, {
        method: "post",
        action: path.to.bulkUpdateProcedure
      });
    },

    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    [id]
  );

  const optimisticAssignment = useOptimisticAssignment({
    id: id,
    table: "procedure"
  });
  const assignee =
    optimisticAssignment !== undefined
      ? optimisticAssignment
      : routeData?.procedure?.assignee;

  const permissions = usePermissions();

  const { onUpdateTags } = useTags({ id, table: "procedure" });

  return (
    <VStack
      spacing={4}
      className="w-[450px] bg-background/30 h-full overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent border-l border-border px-4 py-2 text-sm"
    >
      <VStack spacing={2}>
        <HStack className="w-full justify-between">
          <Subheading as="h3" variant="light">
            <Trans>Properties</Trans>
          </Subheading>
          <HStack spacing={1}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  aria-label={t`Link`}
                  size="sm"
                  className="p-1"
                  onClick={() =>
                    copyToClipboard(
                      window.location.origin + path.to.procedure(id)
                    )
                  }
                >
                  <LuLink className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>
                  <Trans>Copy link to procedure</Trans>
                </span>
              </TooltipContent>
            </Tooltip>
            <Copy
              text={routeData?.procedure?.id ?? ""}
              label={t`Copy procedure unique identifier`}
              icon={<LuKeySquare className="size-3" />}
              variant="ghost"
              className="w-auto"
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  aria-label={t`Copy`}
                  size="sm"
                  className="p-1"
                  onClick={() =>
                    copyToClipboard(routeData?.procedure?.name ?? "")
                  }
                >
                  <LuCopy className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>
                  <Trans>Copy procedure name</Trans>
                </span>
              </TooltipContent>
            </Tooltip>
          </HStack>
        </HStack>
        <span className="text-sm tracking-tight">
          {routeData?.procedure?.name}
        </span>
      </VStack>

      <Assignee
        id={id}
        table="procedure"
        value={assignee ?? ""}
        variant="inline"
        isReadOnly={!permissions.has(Permissions.Production.Procedures.Edit)}
      />

      <ValidatedForm
        defaultValues={{
          status: routeData?.procedure?.status ?? undefined
        }}
        validator={z.object({
          status: z.string().min(1, { message: "Status is required" })
        })}
        className="w-full"
      >
        <span className="text-sm tracking-tight">
          <Select
            label={t`Status`}
            termId="procedure-status"
            name="status"
            inline={(value) => (
              <ProcedureStatus
                status={value as "Draft" | "Active" | "Archived"}
              />
            )}
            options={procedureStatus.map((status) => ({
              value: status,
              label: <ProcedureStatus status={status} />
            }))}
            value={routeData?.procedure?.status ?? ""}
            onChange={(value) => {
              onUpdate("status", value?.value ?? null);
            }}
          />
        </span>
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          processId: routeData?.procedure?.processId ?? undefined
        }}
        validator={z.object({
          processId: z.string().min(1, { message: "Process is required" })
        })}
        className="w-full"
      >
        <Process
          label={t`Process`}
          name="processId"
          inline
          onChange={(value) => {
            onUpdate("processId", value?.value ?? null);
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          tags: routeData?.procedure?.tags ?? []
        }}
        validator={z.object({
          tags: z.array(z.string()).optional()
        })}
        className="w-full"
      >
        <Tags
          availableTags={routeData?.tags ?? []}
          label={t`Tags`}
          name="tags"
          table="procedure"
          inline
          onChange={onUpdateTags}
        />
      </ValidatedForm>
    </VStack>
  );
};

export default ProcedureProperties;
