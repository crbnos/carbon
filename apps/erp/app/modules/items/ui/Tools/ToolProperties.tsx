// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import { InputControlled, Select, ValidatedForm } from "@carbon/form";
import { toastServiceError, useAction } from "@carbon/query";
import {
  Badge,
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
import type { PostgrestResponse } from "@supabase/supabase-js";
import { Suspense, useCallback, useState } from "react";
import { LuCopy, LuKeySquare, LuLink } from "react-icons/lu";
import { Await, Link, useParams } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  DateTime,
  MethodBadge,
  MethodIcon,
  TrackingTypeIcon
} from "~/components";
import {
  Boolean,
  ItemPostingGroup,
  Tags,
  UnitOfMeasure
} from "~/components/Form";
import CustomFormInlineFields from "~/components/Form/CustomFormInlineFields";
import { ReplenishmentSystemIcon } from "~/components/Icons";
import { ItemThumbnailUpload } from "~/components/ItemThumnailUpload";
import { useCompanySettings, useRouteData } from "~/hooks";
import { useResolved } from "~/hooks/useResolved";
import {
  itemReplenishmentSystems,
  itemTrackingTypes
} from "~/modules/items/items.models";
import type {
  ItemUsedIn,
  UnreleasedChangeOrderItem
} from "~/modules/items/items.service";
import type {
  ItemFile,
  MakeMethod,
  PickMethod,
  SupplierPart,
  Tool
} from "~/modules/items/types";
import { ItemChangeNoticeLock } from "~/modules/items/ui/ChangeNotice/ItemChangeNoticeLock";
import {
  FileBadge,
  ItemDescription,
  SourcingTypeProperty,
  ScrapReplacementProperty,
  TaxableProperty,
  useIsComponentOfBuyAndMake
} from "~/modules/items/ui/Item";
import { methodType } from "~/modules/shared/shared.models";
import type { action } from "~/routes/x+/items+/update";
import { useSuppliers } from "~/stores";
import type { ListItem } from "~/types";
import { path } from "~/utils/path";
import { copyToClipboard } from "~/utils/string";

type ToolPropertiesProps = {
  data?: {
    itemId: string;
    locations: ListItem[];
    toolSummary: Tool;
    files: Promise<ItemFile[]>;
    supplierParts: SupplierPart[];
    pickMethods: PickMethod[];
    makeMethods: Promise<PostgrestResponse<MakeMethod>>;
    tags: { name: string }[];
    // Set by the bill of material tree, which knows the selected line's parent.
    isComponentOfBuyAndMake?: boolean;
    // Set while the change notice that minted this item is still open.
    unreleasedChangeOrder?: UnreleasedChangeOrderItem | null;
  };
};

const ToolProperties = ({ data }: ToolPropertiesProps) => {
  const { t } = useLingui();
  const params = useParams();
  const allowLowercaseItemIds =
    useCompanySettings()?.allowLowercaseItemIds === true;
  const itemId = data?.itemId ?? params.itemId;
  if (!itemId) throw new Error("itemId not found");

  const sharedToolsData = useRouteData<{ locations: ListItem[] }>(
    path.to.toolRoot
  );
  // When `data` is injected (subassembly context), this hook won't match a
  // route and returns undefined — harmless, hooks must be called unconditionally.
  const routeDataFromRoute = useRouteData<{
    taxable?: boolean;
    operatorPicksScrapReplacement?: boolean;
    toolSummary: Tool;
    files: Promise<ItemFile[]>;
    supplierParts: SupplierPart[];
    pickMethods: PickMethod[];
    makeMethods: Promise<PostgrestResponse<MakeMethod>>;
    tags: { name: string }[];
    supersession?: Promise<{
      successorItemId: string | null;
      successorEffectivityDate: string | null;
      successor: {
        id: string;
        readableIdWithRevision: string;
        name: string;
      } | null;
    } | null>;
    supersededBy?: Promise<
      Array<{
        predecessor: {
          id: string;
          readableIdWithRevision: string;
          name: string;
        } | null;
      }>
    >;
    usedIn?: Promise<ItemUsedIn>;
    // Set while the change notice that minted this item is still open.
    unreleasedChangeOrder?: UnreleasedChangeOrderItem | null;
  }>(path.to.tool(itemId));
  const supersession = useResolved(
    routeDataFromRoute?.supersession,
    null,
    itemId
  );
  const supersededBy = useResolved(
    routeDataFromRoute?.supersededBy,
    null,
    itemId
  );
  const isComponentOfBuyAndMake = useIsComponentOfBuyAndMake(
    routeDataFromRoute?.usedIn,
    itemId,
    data?.isComponentOfBuyAndMake
  );
  const routeData = data ?? routeDataFromRoute;

  const locations = data?.locations ?? sharedToolsData?.locations ?? [];
  const supplierParts = routeData?.supplierParts ?? [];
  const pickMethods = routeData?.pickMethods ?? [];

  // const optimisticAssignment = useOptimisticAssignment({
  //   id: itemId,
  //   table: "item",
  // });
  // const assignee =
  //   optimisticAssignment !== undefined
  //     ? optimisticAssignment
  //     : routeData?.toolSummary?.assignee;

  const fetcher = useAction<typeof action>({
    onError: (data) => {
      toastServiceError(data);
    }
  });
  // A refused change leaves the tracking type select showing the refused
  // value; a new key remounts it on the stored value. It has its own fetcher,
  // so a refusal of another field never resets it.
  const [trackingRefusals, setTrackingRefusals] = useState(0);
  const trackingFetcher = useAction<typeof action>({
    onError: (data) => {
      toastServiceError(data);
      setTrackingRefusals((count) => count + 1);
    }
  });
  const onUpdate = useCallback(
    (
      field:
        | "name"
        | "description"
        | "replenishmentSystem"
        | "defaultMethodType"
        | "sourcingType"
        | "itemTrackingType"
        | "itemPostingGroupId"
        | "toolId"
        | "active"
        | "taxable"
        | "operatorPicksScrapReplacement"
        | "mpn"
        | "unitOfMeasureCode",
      value: string | null
    ) => {
      const formData = new FormData();

      formData.append("items", itemId);
      formData.append("field", field);
      formData.append("value", value?.toString() ?? "");
      (field === "itemTrackingType" ? trackingFetcher : fetcher).submit(
        formData,
        {
          method: "post",
          action: path.to.bulkUpdateItems
        }
      );
    },

    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    [itemId]
  );

  const onUpdateTags = useCallback(
    (value: string[]) => {
      const formData = new FormData();

      formData.append("ids", routeData?.toolSummary?.readableId ?? "");
      formData.append("table", "tool");
      value.forEach((v) => {
        formData.append("value", v);
      });

      fetcher.submit(formData, {
        method: "post",
        action: path.to.tags
      });
    },

    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    [routeData?.toolSummary?.readableId]
  );

  const onUpdateCustomFields = useCallback(
    (value: string) => {
      const formData = new FormData();

      formData.append("ids", routeData?.toolSummary?.readableId ?? "");
      formData.append("table", "tool");
      formData.append("value", value);

      fetcher.submit(formData, {
        method: "post",
        action: path.to.customFields
      });
    },

    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    [routeData?.toolSummary?.readableId]
  );

  // The change notice that minted this tool activates it at release. Until then
  // the toggle is locked: an unreleased revision switched Active by hand reaches
  // the item pickers, MRP and job creation carrying the notice's draft BOM.
  // An already-active tool is left alone so it can still be switched off.
  const activationLockId = routeData?.toolSummary?.active
    ? undefined
    : routeData?.unreleasedChangeOrder?.changeOrderReadableId;

  const [suppliers] = useSuppliers();

  return (
    <VStack
      spacing={4}
      className="w-96 bg-background/30 h-full overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent border-l border-border px-4 py-2 text-sm"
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
                      window.location.origin + path.to.tool(itemId)
                    )
                  }
                >
                  <LuLink className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>
                  <Trans>Copy link to tool</Trans>
                </span>
              </TooltipContent>
            </Tooltip>
            <Copy
              text={routeData?.toolSummary?.id ?? ""}
              label={t`Copy tool unique identifier`}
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
                    copyToClipboard(
                      routeData?.toolSummary?.readableIdWithRevision ?? ""
                    )
                  }
                >
                  <LuCopy className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>
                  <Trans>Copy tool number</Trans>
                </span>
              </TooltipContent>
            </Tooltip>
          </HStack>
        </HStack>
        <VStack spacing={1} className="pt-2">
          <ValidatedForm
            defaultValues={{
              toolId:
                routeData?.toolSummary?.readableIdWithRevision ?? undefined
            }}
            validator={z.object({
              toolId: z.string()
            })}
            className="w-full -mt-2"
          >
            <span className="text-sm">
              <InputControlled
                label=""
                name="toolId"
                inline
                size="sm"
                isUppercase={!allowLowercaseItemIds}
                value={routeData?.toolSummary?.readableId ?? ""}
                onBlur={(e) => {
                  onUpdate("toolId", e.target.value ?? null);
                }}
                className="text-muted-foreground"
              />
            </span>
          </ValidatedForm>
          <ValidatedForm
            defaultValues={{
              name: routeData?.toolSummary?.name ?? undefined
            }}
            validator={z.object({
              name: z.string()
            })}
            className="w-full"
          >
            <span className="text-xs text-muted-foreground">
              <InputControlled
                label=""
                name="name"
                inline
                size="sm"
                characterLimit={40}
                value={routeData?.toolSummary?.name ?? ""}
                onBlur={(e) => {
                  onUpdate("name", e.target.value ?? null);
                }}
                className="text-muted-foreground"
              />
            </span>
          </ValidatedForm>
        </VStack>
        <ItemThumbnailUpload
          path={routeData?.toolSummary?.thumbnailPath}
          itemId={itemId}
        />
      </VStack>

      <ValidatedForm
        defaultValues={{
          itemPostingGroupId:
            routeData?.toolSummary?.itemPostingGroupId ?? undefined
        }}
        validator={z.object({
          itemPostingGroupId: z.string().nullable().optional()
        })}
        className="w-full"
      >
        <ItemPostingGroup
          label={t`Item Group`}
          name="itemPostingGroupId"
          inline
          isClearable
          onChange={(value) => {
            onUpdate("itemPostingGroupId", value?.value ?? null);
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          replenishmentSystem:
            routeData?.toolSummary?.replenishmentSystem ?? undefined
        }}
        validator={z.object({
          replenishmentSystem: z.string()
        })}
        className="w-full"
      >
        <Select
          name="replenishmentSystem"
          label={t`Replenishment`}
          termId="replenishment-system"
          inline={(value) => (
            <Badge variant="secondary">
              <ReplenishmentSystemIcon type={value} className="mr-2" />
              <span>
                {value === "Buy"
                  ? t`Buy`
                  : value === "Make"
                    ? t`Make`
                    : t`Buy and Make`}
              </span>
            </Badge>
          )}
          options={itemReplenishmentSystems.map((system) => ({
            value: system,
            label: (
              <span className="flex items-center gap-2">
                <ReplenishmentSystemIcon type={system} />
                {system === "Buy"
                  ? t`Buy`
                  : system === "Make"
                    ? t`Make`
                    : t`Buy and Make`}
              </span>
            )
          }))}
          onChange={(value) => {
            onUpdate("replenishmentSystem", value?.value ?? null);
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        key={`itemTrackingType-${trackingRefusals}`}
        defaultValues={{
          itemTrackingType:
            routeData?.toolSummary?.itemTrackingType ?? undefined
        }}
        validator={z.object({
          itemTrackingType: z.string()
        })}
        className="w-full"
      >
        <Select
          name="itemTrackingType"
          label={t`Tracking Type`}
          termId="item-tracking-type"
          inline={(value) => (
            <Badge variant="secondary">
              <TrackingTypeIcon type={value} className="mr-2" />
              <span>
                {value === "Inventory"
                  ? t`Inventory`
                  : value === "Non-Inventory"
                    ? t`Non-Inventory`
                    : value === "Serial"
                      ? t`Serial`
                      : t`Batch`}
              </span>
            </Badge>
          )}
          options={itemTrackingTypes.map((type) => ({
            value: type,
            label: (
              <span className="flex items-center gap-2">
                <TrackingTypeIcon type={type} />
                {type === "Inventory"
                  ? t`Inventory`
                  : type === "Non-Inventory"
                    ? t`Non-Inventory`
                    : type === "Serial"
                      ? t`Serial`
                      : t`Batch`}
              </span>
            )
          }))}
          onChange={(value) => {
            onUpdate("itemTrackingType", value?.value ?? null);
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          defaultMethodType:
            routeData?.toolSummary?.defaultMethodType ?? undefined
        }}
        validator={z.object({
          defaultMethodType: z.string()
        })}
        className="w-full"
      >
        <Select
          name="defaultMethodType"
          label={t`Default Method Type`}
          termId="item-default-method-type"
          inline={(value) => (
            <Badge variant="secondary">
              <MethodIcon type={value} className="mr-2" />
              <span>
                {value === "Purchase to Order"
                  ? t`Purchase to Order`
                  : value === "Pull from Inventory"
                    ? t`Pull from Inventory`
                    : t`Make to Order`}
              </span>
            </Badge>
          )}
          options={methodType
            .filter((type) => {
              const replenishment = routeData?.toolSummary?.replenishmentSystem;
              if (replenishment === "Buy") return type !== "Make to Order";
              if (replenishment === "Make") return type !== "Purchase to Order";
              return true;
            })
            .map((type) => ({
              value: type,
              label: (
                <span className="flex items-center gap-2">
                  <MethodIcon type={type} />
                  {type === "Purchase to Order"
                    ? t`Purchase to Order`
                    : type === "Pull from Inventory"
                      ? t`Pull from Inventory`
                      : t`Make to Order`}
                </span>
              )
            }))}
          onChange={(value) => {
            onUpdate("defaultMethodType", value?.value ?? null);
          }}
        />
      </ValidatedForm>

      <SourcingTypeProperty
        isComponentOfBuyAndMake={isComponentOfBuyAndMake}
        replenishmentSystem={routeData?.toolSummary?.replenishmentSystem}
        value={routeData?.toolSummary?.sourcingType}
        onChange={(value) => onUpdate("sourcingType", value)}
      />

      <ValidatedForm
        defaultValues={{
          unitOfMeasureCode:
            routeData?.toolSummary?.unitOfMeasureCode ?? undefined
        }}
        validator={z.object({
          unitOfMeasureCode: z
            .string()
            .min(1, { message: "Unit of Measure is required" })
        })}
        className="w-full"
      >
        <UnitOfMeasure
          label={t`Unit of Measure`}
          name="unitOfMeasureCode"
          inline
          onChange={(value) => {
            onUpdate("unitOfMeasureCode", value?.value ?? null);
          }}
        />
      </ValidatedForm>

      <ItemDescription
        value={routeData?.toolSummary?.description ?? ""}
        onChange={(value) => onUpdate("description", value)}
      />

      <VStack spacing={2}>
        <HStack className="w-full justify-between">
          <h3 className="text-xs text-muted-foreground">
            <Trans>Methods</Trans>
          </h3>
        </HStack>
        {routeData?.toolSummary?.replenishmentSystem?.includes("Make") && (
          <Suspense fallback={null}>
            <Await resolve={routeData?.makeMethods}>
              {(makeMethods) =>
                makeMethods.data
                  ?.sort((a, b) => b.version - a.version)
                  .map((method) => {
                    return (
                      <MethodBadge
                        key={method.id}
                        type="Make to Order"
                        text={`Version ${method.version}`}
                        to={`${path.to.toolDetails(itemId)}?methodId=${method.id}`}
                      />
                    );
                  })
              }
            </Await>
          </Suspense>
        )}
        {routeData?.toolSummary?.replenishmentSystem?.includes("Buy") &&
          supplierParts.map((method) => (
            <MethodBadge
              key={method.id}
              type="Purchase to Order"
              text={
                suppliers.find((s) => s.id === method.supplierId)?.name ?? ""
              }
              to={path.to.partPurchasing(itemId)}
            />
          ))}
        {pickMethods.map((method) => (
          <MethodBadge
            key={method.locationId}
            type="Pull from Inventory"
            text={locations.find((l) => l.id === method.locationId)?.name ?? ""}
            to={path.to.partInventoryLocation(itemId, method.locationId)}
          />
        ))}
      </VStack>
      <ItemChangeNoticeLock
        changeNotices={[]}
        isLocked={!!activationLockId}
        className="w-full"
        reason={
          activationLockId ? (
            <Trans>
              This tool is activated when change notice {activationLockId} is
              released.
            </Trans>
          ) : undefined
        }
      >
        <ValidatedForm
          defaultValues={{
            active: routeData?.toolSummary?.active ?? undefined
          }}
          validator={z.object({
            active: zfd.checkbox()
          })}
          className="w-full"
        >
          <Boolean
            label={t`Active`}
            name="active"
            variant="small"
            isDisabled={!!activationLockId}
            onChange={(value) => {
              onUpdate("active", value ? "on" : "off");
            }}
          />
        </ValidatedForm>
      </ItemChangeNoticeLock>
      <TaxableProperty
        itemId={itemId}
        taxable={routeDataFromRoute?.taxable}
        onChange={(value) => onUpdate("taxable", value)}
      />
      <ScrapReplacementProperty
        itemId={itemId}
        operatorPicksScrapReplacement={
          routeDataFromRoute?.operatorPicksScrapReplacement
        }
        onChange={(value) => onUpdate("operatorPicksScrapReplacement", value)}
      />
      {routeData?.toolSummary?.replenishmentSystem?.includes("Buy") && (
        <ValidatedForm
          defaultValues={{
            mpn: (routeData?.toolSummary as any)?.mpn ?? undefined
          }}
          validator={z.object({
            mpn: z.string().optional()
          })}
          className="w-full"
        >
          <InputControlled
            label={t`Manufacturer Part Number`}
            name="mpn"
            inline
            size="sm"
            value={(routeData?.toolSummary as any)?.mpn ?? ""}
            onBlur={(e) => {
              onUpdate("mpn", e.target.value ?? null);
            }}
          />
        </ValidatedForm>
      )}
      {supersession?.successor && (
        <div className="w-full">
          <h3 className="text-xs text-muted-foreground mb-1">
            <Trans>Superseded By</Trans>
          </h3>
          <Link
            to={path.to.tool(supersession.successor.id)}
            className="text-sm text-primary hover:underline"
          >
            {supersession.successor.readableIdWithRevision}
          </Link>
          {supersession.successorEffectivityDate && (
            <p className="text-xs text-muted-foreground">
              <Trans>
                From{" "}
                <DateTime
                  value={supersession.successorEffectivityDate}
                  variant="date"
                />
              </Trans>
            </p>
          )}
        </div>
      )}
      {(supersededBy?.length ?? 0) > 0 && (
        <div className="w-full">
          <h3 className="text-xs text-muted-foreground mb-1">
            <Trans>Supersedes</Trans>
          </h3>
          {supersededBy?.map(
            (ref) =>
              ref.predecessor && (
                <Link
                  key={ref.predecessor.id}
                  to={path.to.tool(ref.predecessor.id)}
                  className="block text-sm text-primary hover:underline"
                >
                  {ref.predecessor.readableIdWithRevision}
                </Link>
              )
          )}
        </div>
      )}
      <ValidatedForm
        defaultValues={{
          tags: routeData?.toolSummary?.tags ?? []
        }}
        validator={z.object({
          tags: z.array(z.string()).optional()
        })}
        className="w-full"
      >
        <Tags
          label={t`Tags`}
          name="tags"
          availableTags={routeData?.tags ?? []}
          table="tool"
          inline
          onChange={onUpdateTags}
        />
      </ValidatedForm>

      <CustomFormInlineFields
        customFields={
          (routeData?.toolSummary?.customFields ?? {}) as Record<string, Json>
        }
        table="tool"
        tags={routeData?.toolSummary?.tags ?? []}
        onUpdate={onUpdateCustomFields}
      />

      <VStack spacing={2}>
        <HStack className="w-full justify-between">
          <h3 className="text-xs text-muted-foreground">
            <Trans>Files</Trans>
          </h3>
        </HStack>

        <Suspense fallback={null}>
          <Await resolve={routeData?.files}>
            {(files) =>
              files?.map((file) => (
                <FileBadge
                  key={file.id}
                  file={file}
                  itemId={itemId}
                  itemType="Tool"
                />
              ))
            }
          </Await>
        </Suspense>
      </VStack>
    </VStack>
  );
};

export default ToolProperties;
