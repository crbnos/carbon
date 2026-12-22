// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { Hidden, Number, Submit, ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import { Badge, HStack, IconButton, Subheading, VStack } from "@carbon/react";
import { useState } from "react";
import { LuCirclePlus, LuTrash } from "react-icons/lu";
import { useFetcher } from "react-router";
import { Tool } from "~/components/Form";
import { usePermissions } from "~/hooks";
import { assemblyStepToolValidator } from "~/modules/production/production.models";
import type { AssemblyStepTool } from "~/modules/production/types";
import { path } from "~/utils/path";

type AssemblyStepToolsProps = {
  stepId: string;
  instructionId: string;
  tools: AssemblyStepTool[];
  isDisabled: boolean;
};

/**
 * Tools used at this step. Stored by itemId (a tool-type item) — the same
 * target jobOperationTool.toolId references, so the BOP sync maps rows 1:1.
 */
export default function AssemblyStepTools({
  stepId,
  instructionId,
  tools,
  isDisabled
}: AssemblyStepToolsProps) {
  const permissions = usePermissions();
  const fetcher = useAction<{ success: boolean }>({
    onSuccess: (data) => {
      if (data?.success) {
        setFormKey((key) => key + 1);
      }
    }
  });
  // Remount the form after a successful add so the fields clear
  const [formKey, setFormKey] = useState(0);

  return (
    <VStack spacing={2} className="w-full">
      <Subheading as="h4" variant="light">
        Tools
      </Subheading>
      {tools.length === 0 ? (
        <p className="text-xs text-muted-foreground">No tools to display</p>
      ) : (
        <ul className="w-full">
          {tools.map((tool) => (
            <ToolRow
              key={tool.id}
              tool={tool}
              instructionId={instructionId}
              isDisabled={isDisabled}
            />
          ))}
        </ul>
      )}
      {!isDisabled &&
        permissions.has(Permissions.Production.Assemblies.Create) && (
          <ValidatedForm
            key={formKey}
            validator={assemblyStepToolValidator}
            method="post"
            action={path.to.newAssemblyStepTool(instructionId)}
            fetcher={fetcher}
            className="w-full"
          >
            <Hidden name="stepId" value={stepId} />
            <VStack spacing={2} className="w-full">
              <Tool
                name="itemId"
                placeholder="Pick a tool"
                disabledTools={tools.map((tool) => tool.itemId)}
              />
              <HStack className="w-full items-end" spacing={2}>
                <div className="flex-1 min-w-0">
                  <Number
                    name="quantity"
                    label="Quantity"
                    minValue={1}
                    defaultValue={1}
                  />
                </div>
                <Submit
                  variant="secondary"
                  leftIcon={<LuCirclePlus />}
                  isDisabled={fetcher.state !== "idle"}
                >
                  Add
                </Submit>
              </HStack>
            </VStack>
          </ValidatedForm>
        )}
    </VStack>
  );
}

function ToolRow({
  tool,
  instructionId,
  isDisabled
}: {
  tool: AssemblyStepTool;
  instructionId: string;
  isDisabled: boolean;
}) {
  const deleteFetcher = useFetcher<{ success: boolean }>();
  const permissions = usePermissions();

  // Optimistically remove the row while the delete is in flight
  if (deleteFetcher.state !== "idle") return null;

  return (
    <li className="flex w-full items-center gap-2 border-b border-border py-1.5 text-sm">
      <span
        className="min-w-0 flex-1 truncate"
        title={tool.item?.name ?? undefined}
      >
        {tool.item?.name}
      </span>
      {tool.item?.readableIdWithRevision && (
        <span className="text-xs text-muted-foreground">
          {tool.item.readableIdWithRevision}
        </span>
      )}
      <Badge variant="secondary" className="tabular-nums">
        ×{tool.quantity}
      </Badge>
      {!isDisabled &&
        permissions.has(Permissions.Production.Assemblies.Full) && (
          <IconButton
            aria-label={`Delete ${tool.item?.name ?? "tool"}`}
            icon={<LuTrash />}
            variant="ghost"
            size="sm"
            onClick={() => {
              deleteFetcher.submit(new FormData(), {
                method: "post",
                action: path.to.deleteAssemblyStepTool(instructionId, tool.id)
              });
            }}
          />
        )}
    </li>
  );
}
