// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { CreatableMultiSelect, DatePicker, ValidatedForm } from "@carbon/form";
import { toastServiceError, useAction } from "@carbon/query";
import {
  Button,
  Copy,
  HStack,
  Subheading,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDisclosure,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useMemo, useState } from "react";
import { LuCopy, LuKeySquare, LuLink } from "react-icons/lu";
import { useParams } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  Assignee,
  SupplierAvatarGroup,
  useOptimisticAssignment
} from "~/components";
import { Employee, Location } from "~/components/Form";
import CustomFormInlineFields from "~/components/Form/CustomFormInlineFields";
import { usePermissions, useRouteData } from "~/hooks";
import {
  isRfqEditable,
  isRfqLocked
} from "~/modules/purchasing/purchasing.models";
import type {
  PurchasingRFQ,
  PurchasingRFQSupplier
} from "~/modules/purchasing/types";
import { SupplierForm } from "~/modules/purchasing/ui/Supplier";
import type { action } from "~/routes/x+/items+/update";
import { useSuppliers } from "~/stores";
import { path } from "~/utils/path";
import { copyToClipboard } from "~/utils/string";

const PurchasingRFQProperties = () => {
  const { rfqId } = useParams();
  if (!rfqId) throw new Error("rfqId not found");

  const routeData = useRouteData<{
    rfqSummary: PurchasingRFQ;
    suppliers: PurchasingRFQSupplier[];
  }>(path.to.purchasingRfq(rfqId));

  const { t } = useLingui();
  const newSupplierModal = useDisclosure();
  const [created, setCreated] = useState<string>("");

  const [allSuppliers] = useSuppliers();
  const supplierOptions = useMemo(() => {
    return (
      allSuppliers.map((c) => ({
        value: c.id,
        label: c.name
      })) ?? []
    );
  }, [allSuppliers]);

  const renderSuppliersInlinePreview = useCallback(
    (value: string[], _options: unknown, maxPreview = 5) => (
      <div className="relative z-10">
        <SupplierAvatarGroup supplierIds={value} size="sm" limit={maxPreview} />
      </div>
    ),
    []
  );

  // Get current supplier IDs from the RFQ
  const currentSupplierIds = useMemo(() => {
    return (
      (routeData?.suppliers
        ?.map((s) => s.supplierId)
        .filter(Boolean) as string[]) ?? []
    );
  }, [routeData?.suppliers]);

  const fetcher = useAction<typeof action>({
    onError: (data) => {
      toastServiceError(data);
    }
  });
  const onUpdate = useCallback(
    (field: keyof PurchasingRFQ, value: string | null) => {
      if (value === routeData?.rfqSummary[field]) {
        return;
      }
      const formData = new FormData();

      formData.append("ids", rfqId);
      formData.append("field", field);
      formData.append("value", value ?? "");
      fetcher.submit(formData, {
        method: "post",
        action: path.to.bulkUpdatePurchasingRfq
      });
    },

    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    [rfqId, routeData?.rfqSummary]
  );

  const onUpdateCustomFields = useCallback(
    (value: string) => {
      const formData = new FormData();

      formData.append("ids", rfqId);
      formData.append("table", "purchasingRfq");
      formData.append("value", value);

      fetcher.submit(formData, {
        method: "post",
        action: path.to.customFields
      });
    },

    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    [rfqId]
  );

  const onUpdateSuppliers = useCallback(
    (supplierIds: string[]) => {
      const formData = new FormData();

      formData.append("ids", rfqId);
      formData.append("field", "supplierIds");
      for (const id of supplierIds) {
        formData.append("value", id);
      }

      fetcher.submit(formData, {
        method: "post",
        action: path.to.bulkUpdatePurchasingRfq
      });
    },

    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    [rfqId]
  );

  const optimisticAssignment = useOptimisticAssignment({
    id: rfqId,
    table: "purchasingRfq"
  });
  const assignee =
    optimisticAssignment !== undefined
      ? optimisticAssignment
      : routeData?.rfqSummary?.assignee;
  const permissions = usePermissions();

  const canUpdate = permissions.has(Permissions.Purchasing.Rfqs.Edit);
  const isLocked = isRfqLocked(routeData?.rfqSummary?.status);
  const isDisabled =
    !canUpdate || !isRfqEditable(routeData?.rfqSummary?.status) || isLocked;

  return (
    <VStack
      spacing={4}
      className="w-96 bg-background/30 h-full overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent border-l border-border px-4 py-2 text-sm"
    >
      <VStack spacing={4}>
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
                      window.location.origin +
                        path.to.purchasingRfqDetails(rfqId)
                    )
                  }
                >
                  <LuLink className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>Copy link to RFQ</span>
              </TooltipContent>
            </Tooltip>
            <Copy
              text={rfqId}
              label={t`Copy RFQ unique identifier`}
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
                    copyToClipboard(routeData?.rfqSummary?.rfqId ?? "")
                  }
                >
                  <LuCopy className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>Copy RFQ number</span>
              </TooltipContent>
            </Tooltip>
          </HStack>
        </HStack>
        <span className="text-sm">{routeData?.rfqSummary?.rfqId}</span>
      </VStack>

      <Assignee
        id={rfqId}
        table="purchasingRfq"
        value={assignee ?? ""}
        variant="inline"
        isReadOnly={!canUpdate}
      />

      <ValidatedForm
        defaultValues={{
          supplierIds: currentSupplierIds
        }}
        validator={z.object({
          supplierIds: z.array(z.string()).optional()
        })}
        className="w-full"
      >
        <CreatableMultiSelect
          name="supplierIds"
          label={t`Suppliers`}
          options={supplierOptions}
          value={currentSupplierIds}
          inline={renderSuppliersInlinePreview}
          isReadOnly={isDisabled}
          onChange={(selected) => {
            onUpdateSuppliers(selected);
          }}
          onCreateOption={(option) => {
            setCreated(option);
            newSupplierModal.onOpen();
          }}
        />
        {newSupplierModal.openCount > 0 && (
          <SupplierForm
            key={newSupplierModal.openCount}
            open={newSupplierModal.isOpen}
            type="modal"
            onClose={newSupplierModal.onClose}
            initialValues={{
              name: created
            }}
          />
        )}
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          rfqDate: routeData?.rfqSummary?.rfqDate ?? ""
        }}
        validator={z.object({
          rfqDate: z.string().min(1, { message: "RFQ Date is required" })
        })}
        className="w-full"
      >
        <DatePicker
          name="rfqDate"
          label={t`RFQ Date`}
          inline
          onChange={(date) => {
            onUpdate("rfqDate", date);
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          expirationDate: routeData?.rfqSummary?.expirationDate ?? ""
        }}
        validator={z.object({
          expirationDate: zfd.text(z.string().optional())
        })}
        className="w-full"
      >
        <DatePicker
          name="expirationDate"
          label={t`Expiration Date`}
          inline
          onChange={(date) => {
            onUpdate("expirationDate", date);
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          locationId: routeData?.rfqSummary?.locationId ?? undefined
        }}
        validator={z.object({
          locationId: z.string().min(1, { message: "Location is required" })
        })}
        className="w-full"
      >
        <Location
          label={t`RFQ Location`}
          name="locationId"
          inline
          isReadOnly={isDisabled}
          onChange={(value) => {
            if (value?.value) {
              onUpdate("locationId", value.value);
            }
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          employeeId: routeData?.rfqSummary?.employeeId ?? undefined
        }}
        validator={z.object({
          employeeId: zfd.text(z.string().optional())
        })}
        className="w-full"
      >
        <Employee
          name="employeeId"
          label={t`Buyer`}
          inline
          isReadOnly={isDisabled}
          onChange={(value) => {
            if (value?.value) {
              onUpdate("employeeId", value.value);
            }
          }}
        />
      </ValidatedForm>

      <CustomFormInlineFields
        customFields={
          (routeData?.rfqSummary?.customFields ?? {}) as Record<string, Json>
        }
        table="purchasingRfq"
        tags={[]}
        onUpdate={onUpdateCustomFields}
      />
    </VStack>
  );
};

export default PurchasingRFQProperties;
