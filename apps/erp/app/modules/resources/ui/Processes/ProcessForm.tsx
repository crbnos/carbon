// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { useControlField, ValidatedForm } from "@carbon/form";
import { toastServiceError, useAction } from "@carbon/query";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  LabelWithHelp,
  MENU_ITEM_SHORTCUTS,
  ModalDrawer,
  ModalDrawerBody,
  ModalDrawerContent,
  ModalDrawerFooter,
  ModalDrawerHeader,
  ModalDrawerProvider,
  ModalDrawerTitle,
  Subheading,
  toast,
  useDisclosure,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse } from "@supabase/supabase-js";
import { useState } from "react";
import {
  LuCirclePlus,
  LuEllipsisVertical,
  LuPencil,
  LuTrash
} from "react-icons/lu";
import { useNavigate } from "react-router";
import type { z } from "zod";
import { OperationTypeIcon, SupplierAvatar } from "~/components";
import {
  Boolean,
  CustomFormFields,
  Hidden,
  InputControlled,
  Select,
  StandardFactor,
  Submit
} from "~/components/Form";
import { useSupplierProcesses } from "~/components/Form/SupplierProcess";
import WorkCenters from "~/components/Form/WorkCenters";
import { usePermissions } from "~/hooks";
import SupplierProcessForm from "~/modules/purchasing/ui/Supplier/SupplierProcessForm";
import { processValidator } from "~/modules/resources/resources.models";
import { operationTypes } from "~/modules/shared/shared.models";
import { path } from "~/utils/path";

type ProcessFormProps = {
  initialValues: z.infer<typeof processValidator>;
  type?: "modal" | "drawer";
  open?: boolean;
  onClose: () => void;
};

const ProcessForm = ({
  initialValues,
  open = true,
  type = "drawer",
  onClose
}: ProcessFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  // Controlled so the Requires Ability description can name the ability,
  // which is the process's own name.
  const [processName, setProcessName] = useState(initialValues.name ?? "");

  // Only a modal reacts here: the page form's route handles its own result.
  // A modal closed by hand mid-save already ran onClose: skip it and the toast.
  const fetcher = useAction<PostgrestResponse<{ id: string }>>({
    onSuccess: () => {
      if (type !== "modal" || !open) return;
      onClose?.();
      toast.success(t`Created process`);
    },
    onError: (data) => {
      if (type !== "modal" || !open) return;
      toastServiceError(data);
    }
  });

  const isEditing = initialValues.id !== undefined;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Resources.Processes.Edit)
    : !permissions.has(Permissions.Resources.Processes.Create);

  return (
    <ModalDrawerProvider type={type}>
      <ModalDrawer
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose?.();
        }}
      >
        <ModalDrawerContent size="lg">
          <ValidatedForm
            data-testid={getTestId("form", "process")}
            validator={processValidator}
            method="post"
            action={
              isEditing
                ? path.to.process(initialValues.id!)
                : path.to.newProcess
            }
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                {isEditing ? (
                  <Trans>Edit Process</Trans>
                ) : (
                  <Trans>New Process</Trans>
                )}
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="type" value={type} />
              <VStack spacing={4}>
                <Subheading variant="heavy" className="block">
                  <Trans>Basic Information</Trans>
                </Subheading>
                <InputControlled
                  name="name"
                  label={t`Process Name`}
                  value={processName}
                  onChange={setProcessName}
                />
                <Select
                  name="processType"
                  label={t`Process Type`}
                  termId="process-type"
                  options={operationTypes.map((pt) => ({
                    value: pt,
                    label: (
                      <span className="flex items-center gap-2">
                        <OperationTypeIcon type={pt} />
                        <span>{pt}</span>
                      </span>
                    )
                  }))}
                />
                {/* Work centers apply to any type (the type is just a default
                    for new operations), but supplier links only make sense for
                    Outside Processing — SupplierProcesses gates itself on it. */}
                <StandardFactor
                  name="defaultStandardFactor"
                  label={t`Default Unit`}
                  termId="process-default-unit"
                  value={initialValues.defaultStandardFactor}
                />
                <WorkCenters
                  name="workCenters"
                  label={t`Work Centers`}
                  termId="work-center"
                />

                {/* SupplierProcesses renders its own section (heading + list)
                    only for Outside Processing, gating on processType. */}
                <SupplierProcesses processId={initialValues.id} />

                <Subheading variant="heavy" className="block pt-2">
                  <Trans>Scheduling</Trans>
                </Subheading>
                <Boolean
                  name="requiresAbility"
                  label={t`Requires Ability`}
                  description={
                    processName
                      ? t`Only employees with the ${processName} ability can be scheduled for and run this process`
                      : t`Only qualified employees can be scheduled for and run this process`
                  }
                  bordered
                />
                <AbilityPolicy />

                <Boolean
                  name="batchable"
                  label={t`Batchable`}
                  description={t`Multiple jobs can run on this process at the same time — e.g. a laser table, furnace, or plating bath`}
                  bordered
                />
                <BatchCompatibilityRules />

                <Subheading variant="heavy" className="block pt-2">
                  <Trans>Kanban</Trans>
                </Subheading>
                <Boolean
                  name="completeAllOnScan"
                  label={t`Complete all quantities on kanban complete scan`}
                  description={t`When using kanbans, the complete barcode will complete all quantities of an operation instead of just one`}
                  bordered
                />
                <CustomFormFields table="process" />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit isDisabled={isDisabled}>
                  <Trans>Save</Trans>
                </Submit>
                <Button size="md" variant="solid" onClick={() => onClose?.()}>
                  <Trans>Cancel</Trans>
                </Button>
              </HStack>
            </ModalDrawerFooter>
          </ValidatedForm>
        </ModalDrawerContent>
      </ModalDrawer>
    </ModalDrawerProvider>
  );
};

export default ProcessForm;

// What MES does when an operator without the ability works on this process.
// Only shown while Requires Ability is on.
function AbilityPolicy() {
  const { t } = useLingui();
  const [requiresAbility] = useControlField<boolean>("requiresAbility");

  if (!requiresAbility) return null;

  return (
    <Select
      name="abilityPolicy"
      label={t`If an operator isn't qualified`}
      options={[
        {
          value: "Warn",
          label: t`Warn`,
          helper: t`Show a warning on the shop floor, but let them work.`
        },
        {
          value: "Block",
          label: t`Block`,
          helper: t`Don't let them work on this process until they have the ability.`
        }
      ]}
    />
  );
}

// Batch settings — only shown once a process is Batchable. The batch type
// selector (sequential vs simultaneous) rides the same conditional as the
// per-dimension compatibility card.
// "Must match" blocks incompatible ops from sharing a batch; "Guide" warns and
// splits suggestion groups; "Ignore" never considers the dimension. Defaults
// (substance/grade/dimension = Guide, the rest = Ignore) reproduce today's
// behavior, so an untouched process behaves exactly as before.
function BatchCompatibilityRules() {
  const { t } = useLingui();
  const [batchable] = useControlField<boolean>("batchable");

  if (!batchable) return null;

  const batchTypeOptions = [
    {
      value: "Sequential",
      label: t`Sequential`,
      helper: t`Parts run one after another — e.g. a saw or laser table.`
    },
    {
      value: "Simultaneous",
      label: t`Simultaneous`,
      helper: t`Parts run together in one load — e.g. a furnace, oven, or plating bath.`
    }
  ];

  const levelOptions = [
    { value: "must", label: t`Require Match` },
    { value: "guide", label: t`Suggest Match` },
    { value: "ignore", label: t`Ignore` }
  ];

  const rules: { name: string; label: string; description: string }[] = [
    {
      name: "batchRuleFinish",
      label: t`Finish`,
      description: t`Surface finish — e.g. anodized vs powder-coat`
    },
    {
      name: "batchRuleSubstance",
      label: t`Substance`,
      description: t`Base material — e.g. steel vs aluminum`
    },
    {
      name: "batchRuleGrade",
      label: t`Grade`,
      description: t`Material grade or alloy designation`
    },
    {
      name: "batchRuleDimension",
      label: t`Dimension`,
      description: t`Stock size — e.g. sheet thickness or bar diameter`
    },
    {
      name: "batchRuleForm",
      label: t`Form`,
      description: t`Material form — e.g. sheet, bar, tube`
    },
    {
      name: "batchRuleItem",
      label: t`Material item`,
      description: t`The exact material part, not just its properties`
    },
    {
      name: "batchRuleProducedItem",
      label: t`Produced item`,
      description: t`The item each job produces — require it to match to merge output lots`
    }
  ];

  return (
    <>
      <Select
        name="batchType"
        label={t`Batch type`}
        termId="batch-type"
        options={batchTypeOptions}
      />
      <div className="flex flex-col gap-3 w-full rounded-md border border-border p-3">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">
            <Trans>Compatibility rules</Trans>
          </span>
          <span className="text-xs text-muted-foreground text-pretty">
            <Trans>
              How strictly each material property must match for operations to
              share a batch on this process.
            </Trans>
          </span>
        </div>
        {rules.map((rule) => (
          <div
            key={rule.name}
            className="grid grid-cols-[1fr_10rem] items-center gap-4"
          >
            <div className="flex flex-col gap-0.5 min-w-0">
              <span className="text-sm">{rule.label}</span>
              <span className="text-xs text-muted-foreground text-pretty">
                {rule.description}
              </span>
            </div>
            <Select
              name={rule.name}
              label=""
              options={levelOptions}
              isOptional={false}
            />
          </div>
        ))}
      </div>
    </>
  );
}

function SupplierProcesses({ processId }: { processId?: string }) {
  const { t } = useLingui();
  const permissions = usePermissions();
  const processes = useSupplierProcesses({ processId });
  const navigate = useNavigate();
  const isEditing = processId !== undefined;
  const newSupplierProcessModal = useDisclosure();
  const [processType] = useControlField<string>("processType");

  // Suppliers only apply to outside-processing operations.
  if (processType !== "Outside Processing") return null;

  return (
    <>
      <Subheading variant="heavy" className="block pt-2">
        <LabelWithHelp termId="process-suppliers" variant="inline">
          <Trans>Suppliers</Trans>
        </LabelWithHelp>
      </Subheading>
      <div className="flex flex-col gap-2 w-full">
        {processes.length > 0 && (
          <>
            {processes.map((sp) => (
              <HStack
                key={sp.id}
                className="w-full justify-between rounded-md border border-border p-2 text-sm"
              >
                <SupplierAvatar supplierId={sp.supplierId} />
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton
                      aria-label={t`Edit supplier process`}
                      icon={<LuEllipsisVertical />}
                      size="md"
                      variant="ghost"
                      onClick={(e) => e.stopPropagation()}
                    />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    <DropdownMenuItem
                      shortcut={MENU_ITEM_SHORTCUTS.edit}
                      onClick={() =>
                        navigate(
                          path.to.supplierProcess(sp.supplierId!, sp.id!)
                        )
                      }
                      disabled={
                        !permissions.has(Permissions.Resources.Processes.Edit)
                      }
                    >
                      <DropdownMenuIcon icon={<LuPencil />} />
                      <Trans>Edit Process</Trans>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      shortcut={MENU_ITEM_SHORTCUTS.delete}
                      onClick={() =>
                        navigate(
                          path.to.deleteSupplierProcess(sp.supplierId!, sp.id!)
                        )
                      }
                      disabled={
                        !permissions.has(Permissions.Resources.Processes.Full)
                      }
                    >
                      <DropdownMenuIcon icon={<LuTrash />} />
                      <Trans>Delete Process</Trans>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </HStack>
            ))}
          </>
        )}
        <Button
          isDisabled={!isEditing}
          leftIcon={<LuCirclePlus />}
          variant="secondary"
          onClick={newSupplierProcessModal.onOpen}
        >
          <Trans>Add Supplier</Trans>
        </Button>
      </div>
      {newSupplierProcessModal.openCount > 0 && processId && (
        <SupplierProcessForm
          key={`supplier-process-${newSupplierProcessModal.openCount}`}
          open={newSupplierProcessModal.isOpen}
          type="modal"
          onClose={() => {
            newSupplierProcessModal.onClose();
          }}
          initialValues={{
            processId: processId,
            supplierId: "",
            minimumCost: 0,
            leadTime: 0
          }}
        />
      )}
    </>
  );
}
