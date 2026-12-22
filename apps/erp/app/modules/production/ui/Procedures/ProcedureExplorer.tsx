// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Array as ArrayInput,
  Hidden,
  Input,
  Number,
  SelectControlled,
  Submit,
  ValidatedForm
} from "@carbon/form";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import {
  Button,
  cn,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  Label,
  MENU_ITEM_SHORTCUTS,
  ShortcutKey,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDebounce,
  useDisclosure,
  useShortcutKeyMap,
  VStack
} from "@carbon/react";
import { Editor } from "@carbon/react/Editor";
import { parseInspectionSpec } from "@carbon/utils/inspection-spec";
import { Trans, useLingui } from "@lingui/react/macro";
import type { DragControls } from "motion/react";
import { Reorder, useDragControls } from "motion/react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  LuActivity,
  LuCirclePlus,
  LuEllipsisVertical,
  LuGripVertical,
  LuMaximize2,
  LuMinimize2,
  LuPencil,
  LuTrash
} from "react-icons/lu";
import { useFetcher, useParams } from "react-router";
import type { z } from "zod";
import { Empty } from "~/components";
import { UnitOfMeasure } from "~/components/Form";
import { InspectionResultSpec } from "~/components/Form/InspectionResultSpec";
import { PhotoCaptures } from "~/components/Form/PhotoCaptures";
import { ProcedureStepTypeIcon } from "~/components/Icons";
import { MeasurementLimits } from "~/components/MeasurementLimits";
import { ConfirmDelete } from "~/components/Modals";
import { useImageUpload, usePermissions, useRouteData, useUser } from "~/hooks";
import { usePersistentPageTab } from "~/hooks/usePersistentPageTab";
import {
  procedureParameterValidator,
  procedureStepValidator
} from "~/modules/production/production.models";
import type {
  Procedure,
  ProcedureParameter,
  ProcedureStep
} from "~/modules/production/types";
import { procedureStepType } from "~/modules/shared/shared.models";
import { EXPLORER_SHORTCUTS } from "~/shortcuts";
import { path } from "~/utils/path";

const logger = getLogger("erp", "procedureexplorer");

export default function ProcedureExplorer() {
  const [tab, setTab] = usePersistentPageTab(
    "procedure-explorer",
    ["attributes", "parameters"],
    "attributes"
  );
  const { id } = useParams();
  if (!id) throw new Error("Could not find id");
  const procedureData = useRouteData<{
    procedure: Procedure;
    versions: Procedure[];
  }>(path.to.procedure(id));
  const permissions = usePermissions();
  const sortOrderFetcher = useFetcher<{
    success: boolean;
  }>();

  const procedureStepDisclosure = useDisclosure();
  const deleteAttributeDisclosure = useDisclosure();
  const procedureParameterDisclosure = useDisclosure();
  const deleteParameterDisclosure = useDisclosure();

  const [selectedAttribute, setSelectedAttribute] =
    useState<ProcedureStep | null>(null);
  const [selectedParameter, setSelectedParameter] =
    useState<ProcedureParameter | null>(null);

  const attributes = useMemo(
    () => procedureData?.procedure.procedureStep ?? [],
    [procedureData]
  );
  const parameters = useMemo(
    () => procedureData?.procedure.procedureParameter ?? [],
    [procedureData]
  );

  const maxSortOrder =
    attributes.reduce((acc, attr) => Math.max(acc, attr.sortOrder), 0) ?? 0;

  const procedureAttribtueInitialValues = {
    id: selectedAttribute?.id,
    procedureId: id,
    name: selectedAttribute?.name ?? "",
    description: selectedAttribute?.description ?? {},
    type: selectedAttribute?.type ?? "Task",
    sortOrder: selectedAttribute?.sortOrder ?? maxSortOrder + 1,
    unitOfMeasureCode: selectedAttribute?.unitOfMeasureCode ?? "",
    minValue: selectedAttribute
      ? (selectedAttribute?.minValue ?? undefined)
      : 0,
    maxValue: selectedAttribute
      ? (selectedAttribute?.maxValue ?? undefined)
      : 0,
    listValues: selectedAttribute?.listValues ?? [],
    photoCaptures: selectedAttribute?.photoCaptures ?? null,
    inspectionSpec: parseInspectionSpec(selectedAttribute?.inspectionSpec),
    key: selectedAttribute?.key ?? null
  };

  const procedureParameterInitialValues = {
    id: selectedParameter?.id,
    procedureId: id,
    key: selectedParameter?.key ?? "",
    value: selectedParameter?.value ?? ""
  };

  const isDisabled = procedureData?.procedure?.status !== "Draft";

  const [sortOrder, setSortOrder] = useState<string[]>(
    Array.isArray(attributes)
      ? attributes
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((attr) => attr.id)
      : []
  );

  useEffect(() => {
    if (Array.isArray(attributes)) {
      const sorted = [...attributes]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((attr) => attr.id);
      setSortOrder(sorted);
    }
  }, [attributes]);

  const onReorder = (newOrder: string[]) => {
    if (isDisabled) return;

    const updates: Record<string, number> = {};
    newOrder.forEach((id, index) => {
      updates[id] = index + 1;
    });
    setSortOrder(newOrder);
    updateSortOrder(updates);
  };

  const updateSortOrder = useDebounce(
    (updates: Record<string, number>) => {
      let formData = new FormData();
      formData.append("updates", JSON.stringify(updates));
      sortOrderFetcher.submit(formData, {
        method: "post",
        action: path.to.procedureStepOrder(id)
      });
    },
    2500,
    true
  );

  const onDeleteAttribute = (attribute: ProcedureStep) => {
    if (isDisabled) return;
    setSelectedAttribute(attribute);
    deleteAttributeDisclosure.onOpen();
  };

  const onDeleteParameter = (parameter: ProcedureParameter) => {
    if (isDisabled) return;
    setSelectedParameter(parameter);
    deleteParameterDisclosure.onOpen();
  };

  const onDeleteCancel = () => {
    deleteAttributeDisclosure.onClose();
    deleteParameterDisclosure.onClose();
  };

  const onEditAttribute = (attribute: ProcedureStep) => {
    if (isDisabled) return;
    flushSync(() => {
      setSelectedAttribute(attribute);
    });
    procedureStepDisclosure.onOpen();
  };

  const onEditParameter = (parameter: ProcedureParameter) => {
    if (isDisabled) return;
    flushSync(() => {
      setSelectedParameter(parameter);
    });
    procedureParameterDisclosure.onOpen();
  };

  const newAttributeRef = useRef<HTMLButtonElement>(null);
  useShortcutKeyMap([
    {
      shortcut: EXPLORER_SHORTCUTS.addAttribute,
      action: (event: KeyboardEvent) => {
        event.stopPropagation();
        if (!isDisabled) {
          newAttributeRef.current?.click();
        }
      }
    }
  ]);

  const newParameterRef = useRef<HTMLButtonElement>(null);
  useShortcutKeyMap([
    {
      shortcut: EXPLORER_SHORTCUTS.addParameter,
      action: (event: KeyboardEvent) => {
        event.stopPropagation();
        if (!isDisabled) {
          newParameterRef.current?.click();
        }
      }
    }
  ]);

  const attributeMap = useMemo(
    () =>
      attributes.reduce<Record<string, ProcedureStep>>(
        (acc, attr) => ({ ...acc, [attr.id]: attr }),
        {}
      ) ?? {},
    [attributes]
  );
  return (
    <>
      <VStack className="w-full h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))] justify-between">
        <Tabs
          value={tab}
          onValueChange={setTab}
          className="w-full flex-1 h-full flex flex-col"
        >
          <div className="w-full p-2">
            <TabsList className="w-full grid grid-cols-2">
              <TabsTrigger value="attributes">
                <Trans>Steps</Trans>
              </TabsTrigger>
              <TabsTrigger value="parameters">
                <Trans>Parameters</Trans>
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent
            value="attributes"
            className="w-full flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden"
          >
            <VStack
              className="w-full flex-1 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
              spacing={0}
            >
              {attributes && attributes.length > 0 ? (
                <Reorder.Group
                  axis="y"
                  values={sortOrder}
                  onReorder={onReorder}
                  className="w-full"
                >
                  {sortOrder.map((sortId) => (
                    <DraggableStepItem
                      key={sortId}
                      stepId={sortId}
                      isDisabled={isDisabled}
                    >
                      {(dragControls) => (
                        <ProcedureStepItem
                          isDisabled={isDisabled}
                          attribute={attributeMap[sortId]}
                          onDelete={onDeleteAttribute}
                          onEdit={onEditAttribute}
                          dragControls={dragControls}
                        />
                      )}
                    </DraggableStepItem>
                  ))}
                </Reorder.Group>
              ) : (
                <Empty>
                  {permissions.has(Permissions.Production.Procedures.Edit) && (
                    <Button
                      isDisabled={isDisabled}
                      leftIcon={<LuCirclePlus />}
                      variant="secondary"
                      onClick={() => {
                        flushSync(() => {
                          setSelectedAttribute(null);
                        });
                        procedureStepDisclosure.onOpen();
                      }}
                    >
                      Add Step
                    </Button>
                  )}
                </Empty>
              )}
            </VStack>
            <div className="w-full flex-none border-t border-border p-4">
              <Tooltip>
                <TooltipTrigger className="w-full">
                  <Button
                    ref={newAttributeRef}
                    className="w-full"
                    isDisabled={
                      isDisabled ||
                      !permissions.has(Permissions.Production.Procedures.Edit)
                    }
                    leftIcon={<LuCirclePlus />}
                    variant="secondary"
                    onClick={() => {
                      flushSync(() => {
                        setSelectedAttribute(null);
                      });
                      procedureStepDisclosure.onOpen();
                    }}
                  >
                    Add Step
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <VStack spacing={1}>
                    <HStack>
                      <span>
                        <Trans>Add Step</Trans>
                      </span>
                      <ShortcutKey
                        shortcut={EXPLORER_SHORTCUTS.addAttribute}
                        variant="small"
                      />
                    </HStack>
                    {isDisabled && (
                      <span className="text-muted-foreground">
                        <Trans>
                          Only Draft procedures are editable. Create a new
                          version to change an Active or Archived procedure.
                        </Trans>
                      </span>
                    )}
                  </VStack>
                </TooltipContent>
              </Tooltip>
            </div>
          </TabsContent>
          <TabsContent
            value="parameters"
            className="w-full flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden"
          >
            <VStack
              className="w-full flex-1 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
              spacing={0}
            >
              {parameters && parameters.length > 0 ? (
                parameters
                  .sort((a, b) => a.key.localeCompare(b.key))
                  .map((parameter) => (
                    <ProcedureParameterItem
                      key={parameter.id}
                      isDisabled={isDisabled}
                      parameter={parameter}
                      onDelete={onDeleteParameter}
                      onEdit={onEditParameter}
                    />
                  ))
              ) : (
                <Empty>
                  {permissions.has(Permissions.Production.Procedures.Edit) && (
                    <Button
                      isDisabled={isDisabled}
                      leftIcon={<LuCirclePlus />}
                      variant="secondary"
                      onClick={() => {
                        flushSync(() => {
                          setSelectedParameter(null);
                        });
                        procedureParameterDisclosure.onOpen();
                      }}
                    >
                      Add Parameter
                    </Button>
                  )}
                </Empty>
              )}
            </VStack>
            <div className="w-full flex-none border-t border-border p-4">
              <Tooltip>
                <TooltipTrigger className="w-full">
                  <Button
                    ref={newParameterRef}
                    className="w-full"
                    isDisabled={
                      isDisabled ||
                      !permissions.has(Permissions.Production.Procedures.Edit)
                    }
                    leftIcon={<LuCirclePlus />}
                    variant="secondary"
                    onClick={() => {
                      flushSync(() => {
                        setSelectedParameter(null);
                      });
                      procedureParameterDisclosure.onOpen();
                    }}
                  >
                    Add Parameter
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <HStack>
                    <span>
                      <Trans>Add Parameter</Trans>
                    </span>
                    <ShortcutKey
                      shortcut={EXPLORER_SHORTCUTS.addParameter}
                      variant="small"
                    />
                  </HStack>
                </TooltipContent>
              </Tooltip>
            </div>
          </TabsContent>
        </Tabs>
      </VStack>
      <ProcedureStepForm
        open={procedureStepDisclosure.isOpen}
        // @ts-expect-error
        initialValues={procedureAttribtueInitialValues}
        isDisabled={isDisabled}
        onClose={procedureStepDisclosure.onClose}
      />
      {selectedAttribute && (
        <DeleteProcedureStep
          attribute={selectedAttribute}
          isOpen={deleteAttributeDisclosure.isOpen}
          onCancel={onDeleteCancel}
        />
      )}
      <ProcedureParameterForm
        open={procedureParameterDisclosure.isOpen}
        initialValues={procedureParameterInitialValues}
        isDisabled={isDisabled}
        onClose={procedureParameterDisclosure.onClose}
      />
      {selectedParameter && (
        <DeleteProcedureParameter
          parameter={selectedParameter}
          isOpen={deleteParameterDisclosure.isOpen}
          onCancel={onDeleteCancel}
        />
      )}
    </>
  );
}

function DraggableStepItem({
  stepId,
  isDisabled,
  children
}: {
  stepId: string;
  isDisabled: boolean;
  children: (dragControls: DragControls) => ReactNode;
}) {
  const dragControls = useDragControls();
  return (
    <Reorder.Item
      key={stepId}
      value={stepId}
      dragListener={false}
      dragControls={dragControls}
    >
      {children(dragControls)}
    </Reorder.Item>
  );
}

type ProcedureStepProps = {
  attribute: ProcedureStep;
  isDisabled: boolean;
  onEdit: (attribute: ProcedureStep) => void;
  onDelete: (attribute: ProcedureStep) => void;
  dragControls?: DragControls;
};

function ProcedureStepItem({
  attribute,
  isDisabled,
  onEdit,
  onDelete,
  dragControls
}: ProcedureStepProps) {
  const { id } = useParams();
  const { t } = useLingui();
  if (!id) throw new Error("Could not find id");
  const permissions = usePermissions();
  if (!attribute || !attribute.id || !attribute.name) return null;

  return (
    <HStack
      className={cn(
        "group w-full p-2 items-center hover:bg-accent/30 relative border-b bg-card"
      )}
    >
      <IconButton
        aria-label={t`Drag handle`}
        icon={<LuGripVertical />}
        variant="ghost"
        disabled={isDisabled}
        className="cursor-grab active:cursor-grabbing"
        onPointerDown={(e) => {
          if (!isDisabled && dragControls) dragControls.start(e);
        }}
        style={{ touchAction: "none" }}
      />
      <VStack spacing={0} className="flex-grow">
        <HStack>
          <Tooltip>
            <TooltipTrigger>
              <ProcedureStepTypeIcon
                type={attribute.type}
                className="flex-shrink-0"
              />
            </TooltipTrigger>
            <TooltipContent side="top">
              <p className="text-foreground text-sm">{attribute.type}</p>
            </TooltipContent>
          </Tooltip>
          <VStack spacing={0} className="flex-grow">
            <HStack>
              <p className="text-foreground text-sm">{attribute.name}</p>
            </HStack>
            {(attribute.minValue !== null || attribute.maxValue !== null) && (
              <p className="text-muted-foreground text-xs">
                <MeasurementLimits
                  minValue={attribute.minValue}
                  maxValue={attribute.maxValue}
                />
              </p>
            )}
          </VStack>
        </HStack>
      </VStack>
      {!isDisabled && (
        <div className="absolute right-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                aria-label={t`More`}
                className="md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 group-active:opacity-100 data-[state=open]:opacity-100"
                icon={<LuEllipsisVertical />}
                variant="solid"
                onClick={(e) => e.stopPropagation()}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem
                shortcut={MENU_ITEM_SHORTCUTS.edit}
                onClick={(e) => {
                  e.stopPropagation();
                  onEdit(attribute);
                }}
              >
                <DropdownMenuIcon icon={<LuPencil />} />
                Edit Step
              </DropdownMenuItem>
              <DropdownMenuItem
                shortcut={MENU_ITEM_SHORTCUTS.delete}
                destructive
                disabled={
                  !permissions.has(Permissions.Production.Procedures.Edit)
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(attribute);
                }}
              >
                <DropdownMenuIcon icon={<LuTrash />} />
                Delete Step
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </HStack>
  );
}

function DeleteProcedureStep({
  attribute,
  isOpen = true,
  onCancel
}: {
  attribute: ProcedureStep;
  isOpen?: boolean;
  onCancel: () => void;
}) {
  const { id } = useParams();
  if (!id) throw new Error("id not found");
  if (!attribute.id) return null;

  return (
    <ConfirmDelete
      action={path.to.deleteProcedureStep(id, attribute.id)}
      isOpen={isOpen}
      name={attribute.name ?? "this step"}
      text={`Are you sure you want to delete the step: ${attribute.name}? This cannot be undone.`}
      onCancel={onCancel}
      onSubmit={onCancel}
    />
  );
}

type ProcedureParameterProps = {
  parameter: ProcedureParameter;
  isDisabled: boolean;
  onEdit: (parameter: ProcedureParameter) => void;
  onDelete: (parameter: ProcedureParameter) => void;
};

function ProcedureParameterItem({
  parameter,
  isDisabled,
  onEdit,
  onDelete
}: ProcedureParameterProps) {
  const { t } = useLingui();
  const permissions = usePermissions();
  return (
    <VStack
      spacing={0}
      className="group w-full px-4 py-2 items-start hover:bg-accent/30 relative border-b bg-card"
    >
      <HStack spacing={4}>
        <LuActivity className="flex-shrink-0" />
        <VStack spacing={0} className="flex-grow">
          <p className="text-foreground text-sm">{parameter.key}</p>
          <p className="text-muted-foreground text-xs">{parameter.value}</p>
        </VStack>
      </HStack>
      {!isDisabled && (
        <div className="absolute right-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                aria-label={t`More`}
                className="md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 group-active:opacity-100 data-[state=open]:opacity-100"
                icon={<LuEllipsisVertical />}
                variant="solid"
                onClick={(e) => e.stopPropagation()}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem
                shortcut={MENU_ITEM_SHORTCUTS.edit}
                onClick={(e) => {
                  e.stopPropagation();
                  onEdit(parameter);
                }}
              >
                <DropdownMenuIcon icon={<LuPencil />} />
                Edit Parameter
              </DropdownMenuItem>
              <DropdownMenuItem
                shortcut={MENU_ITEM_SHORTCUTS.delete}
                destructive
                disabled={
                  !permissions.has(Permissions.Production.Procedures.Edit)
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(parameter);
                }}
              >
                <DropdownMenuIcon icon={<LuTrash />} />
                Delete Parameter
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </VStack>
  );
}
type ProcedureStepFormProps = {
  initialValues: z.infer<typeof procedureStepValidator>;
  isDisabled: boolean;
  open?: boolean;
  onClose: () => void;
};

function ProcedureStepForm({
  open = true,
  onClose,
  ...props
}: ProcedureStepFormProps) {
  return (
    <Drawer
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DrawerContent position="left">
        <ProcedureStepFormBody onClose={onClose} {...props} />
      </DrawerContent>
    </Drawer>
  );
}

function ProcedureStepFormBody({
  initialValues,
  isDisabled,
  onClose
}: Omit<ProcedureStepFormProps, "open">) {
  const { id: procedureId } = useParams();
  if (!procedureId) throw new Error("id not found");

  const [type, setType] = useState<ProcedureStep["type"]>(initialValues.type);
  const { t } = useLingui();
  const { company } = useUser();

  const [numericControls, setNumericControls] = useState<string[]>(() => {
    const controls = [];
    if (initialValues.type === "Measurement") {
      if (initialValues.minValue !== null) {
        controls.push("min");
      }
      if (initialValues.maxValue !== null) {
        controls.push("max");
      }
    }
    return controls;
  });

  // Fix for JSON parsing error - safely parse description or use empty object
  const [description, setDescription] = useState<JSONContent>(() => {
    try {
      // Handle both string and object cases
      if (typeof initialValues.description === "string") {
        return JSON.parse(initialValues.description || "{}") as JSONContent;
      } else if (
        initialValues.description &&
        typeof initialValues.description === "object"
      ) {
        return initialValues.description as JSONContent;
      }
      return {} as JSONContent;
    } catch (e) {
      logger.error("Error parsing description", { error: e });
      return {} as JSONContent;
    }
  });

  const fetcher = useFetcher<{
    success: boolean;
  }>();

  useEffect(() => {
    if (fetcher.data?.success) {
      onClose();
    }
  }, [fetcher.data?.success, onClose]);

  const typeOptions = useMemo(
    () =>
      procedureStepType.map((type) => ({
        label: (
          <HStack>
            <ProcedureStepTypeIcon type={type} className="mr-2" />
            {type}
          </HStack>
        ),
        value: type
      })),
    []
  );

  const isEditing = !!initialValues.id;

  const onUploadImage = useImageUpload("parts");

  return (
    <ValidatedForm
      method="post"
      action={
        isEditing
          ? path.to.procedureStep(procedureId, initialValues.id!)
          : path.to.newProcedureStep(procedureId)
      }
      defaultValues={initialValues}
      validator={procedureStepValidator}
      fetcher={fetcher}
      className="flex flex-col h-full"
    >
      <DrawerHeader>
        <DrawerTitle>{isEditing ? "Edit Step" : "Add Step"}</DrawerTitle>
      </DrawerHeader>
      <DrawerBody>
        <Hidden name="procedureId" />
        <Hidden name="sortOrder" />
        <Hidden name="id" />
        <Hidden name="description" value={JSON.stringify(description)} />
        <VStack spacing={4}>
          <SelectControlled
            name="type"
            label={t`Type`}
            options={typeOptions}
            value={type}
            onChange={(option) => {
              if (option) {
                setType(option.value as ProcedureStep["type"]);
              }
            }}
          />
          <Input name="name" label={t`Name`} />
          <VStack spacing={2} className="w-full">
            <Label>
              <Trans>Description</Trans>
            </Label>
            <Editor
              label={t`Description`}
              initialValue={description}
              onUpload={onUploadImage}
              onChange={(value) => {
                setDescription(value);
              }}
              className="[&_.is-empty]:text-muted-foreground min-h-[120px] p-4 rounded-lg border w-full"
            />
          </VStack>
          {type === "Measurement" && (
            <>
              <UnitOfMeasure
                name="unitOfMeasureCode"
                label={t`Unit of Measure`}
              />

              <ToggleGroup
                type="multiple"
                value={numericControls}
                onValueChange={setNumericControls}
                className="justify-start"
              >
                <ToggleGroupItem value="min">
                  <LuMinimize2 className="mr-2" /> Minimum
                </ToggleGroupItem>
                <ToggleGroupItem value="max">
                  <LuMaximize2 className="mr-2" /> Maximum
                </ToggleGroupItem>
              </ToggleGroup>

              {numericControls.includes("min") && (
                <Number
                  name="minValue"
                  label={t`Minimum`}
                  formatOptions={{
                    minimumFractionDigits: 0,
                    maximumFractionDigits: 10
                  }}
                />
              )}
              {numericControls.includes("max") && (
                <Number
                  name="maxValue"
                  label={t`Maximum`}
                  formatOptions={{
                    minimumFractionDigits: 0,
                    maximumFractionDigits: 10
                  }}
                />
              )}
            </>
          )}
          {type === "List" && (
            <ArrayInput name="listValues" label={t`List Options`} isRequired />
          )}
          {type === "Inspection" && (
            <>
              <PhotoCaptures
                name="photoCaptures"
                defaultValue={initialValues.photoCaptures}
                companyId={company.id}
                isDisabled={isDisabled}
              />
              <InspectionResultSpec
                defaultSpec={initialValues.inspectionSpec}
                defaultKey={initialValues.key}
                isDisabled={isDisabled}
              />
            </>
          )}
        </VStack>
      </DrawerBody>
      <DrawerFooter>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Submit isDisabled={isDisabled}>
          <Trans>Save</Trans>
        </Submit>
      </DrawerFooter>
    </ValidatedForm>
  );
}

interface ProcedureParameterFormProps {
  initialValues?: z.infer<typeof procedureParameterValidator>;
  isDisabled?: boolean;
  open?: boolean;
  onClose: () => void;
}

function ProcedureParameterForm({
  open = true,
  onClose,
  ...props
}: ProcedureParameterFormProps) {
  return (
    <Drawer open={open} onOpenChange={onClose}>
      <DrawerContent position="left">
        <ProcedureParameterFormBody onClose={onClose} {...props} />
      </DrawerContent>
    </Drawer>
  );
}

function ProcedureParameterFormBody({
  initialValues,
  isDisabled = false,
  onClose
}: Omit<ProcedureParameterFormProps, "open">) {
  const { t } = useLingui();
  const { id: procedureId } = useParams();
  if (!procedureId) throw new Error("id not found");

  const fetcher = useFetcher<{
    success: boolean;
  }>();

  useEffect(() => {
    if (fetcher.data?.success) {
      onClose();
    }
  }, [fetcher.data?.success, onClose]);

  const isEditing = !!initialValues?.id;

  return (
    <>
      <DrawerHeader>
        <DrawerTitle>
          {isEditing ? "Edit Parameter" : "New Parameter"}
        </DrawerTitle>
      </DrawerHeader>
      <ValidatedForm
        action={
          isEditing
            ? path.to.procedureParameter(procedureId, initialValues.id!)
            : path.to.newProcedureParameter(procedureId)
        }
        method="post"
        validator={procedureParameterValidator}
        defaultValues={initialValues}
        fetcher={fetcher}
        className="flex flex-col h-full"
      >
        <DrawerBody>
          <Hidden name="id" />
          <Hidden name="procedureId" />
          <VStack>
            <Input name="key" label={t`Key`} isDisabled={isDisabled} />
            <Input name="value" label={t`Value`} isDisabled={isDisabled} />
          </VStack>
        </DrawerBody>
        <DrawerFooter>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Submit isDisabled={isDisabled}>
            <Trans>Save</Trans>
          </Submit>
        </DrawerFooter>
      </ValidatedForm>
    </>
  );
}

function DeleteProcedureParameter({
  parameter,
  isOpen = true,
  onCancel
}: {
  parameter: ProcedureParameter;
  isOpen?: boolean;
  onCancel: () => void;
}) {
  const { id } = useParams();
  if (!id) throw new Error("id not found");
  if (!parameter.id) return null;

  return (
    <ConfirmDelete
      action={path.to.deleteProcedureParameter(id, parameter.id)}
      isOpen={isOpen}
      name={parameter.key ?? "this parameter"}
      text={`Are you sure you want to delete the parameter: ${parameter.key}? This cannot be undone.`}
      onCancel={onCancel}
      onSubmit={onCancel}
    />
  );
}
