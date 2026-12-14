// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import {
  Card,
  CardAttribute,
  CardAttributeLabel,
  CardAttributes,
  CardAttributeValue,
  CardContent,
  CardHeader,
  CardTitle,
  Copy,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  Status,
  useDisclosure,
  VStack
} from "@carbon/react";
import { asColor } from "@carbon/utils/color";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import { LuEllipsisVertical, LuKeySquare, LuTrash } from "react-icons/lu";
import { useFetcher, useParams } from "react-router";
import { z } from "zod";
import { EmployeeAvatar } from "~/components";
import { useAuditLog } from "~/components/AuditLog";
import { Enumerable } from "~/components/Enumerable";
import { Tags } from "~/components/Form";
import { useCustomerTypes } from "~/components/Form/CustomerType";
import {
  RecordHero,
  RecordPhoneChrome
} from "~/components/Layout/RecordHeader";
import { ConfirmDelete } from "~/components/Modals";
import { usePermissions, useRouteData, useUser } from "~/hooks";
import type { action } from "~/routes/x+/settings+/tags";
import { path } from "~/utils/path";
import type { CustomerDetail, CustomerStatus } from "../../types";

const CustomerHeader = () => {
  const { t } = useLingui();
  const { customerId } = useParams();

  if (!customerId) throw new Error("Could not find customerId");
  const fetcher = useFetcher<typeof action>();
  const permissions = usePermissions();
  const { company } = useUser();
  const deleteModal = useDisclosure();
  const routeData = useRouteData<{
    customer: CustomerDetail;
    tags: { name: string }[];
    customerTax: { taxExempt: boolean } | null;
  }>(path.to.customer(customerId));

  const customerTypes = useCustomerTypes();
  const customerType = customerTypes?.find(
    (type) => type.value === routeData?.customer?.customerTypeId
  )?.label;

  const { trigger: auditLogTrigger, drawer: auditLogDrawer } = useAuditLog({
    entityType: "customer",
    entityId: customerId,
    companyId: company.id,
    variant: "dropdown"
  });

  const sharedCustomerData = useRouteData<{
    customerStatuses: CustomerStatus[];
  }>(path.to.customerRoot);
  const status = sharedCustomerData?.customerStatuses?.find(
    (status) => status.id === routeData?.customer?.customerStatusId
  );
  const customerStatus = status?.name;

  const onUpdateTags = useCallback(
    (value: string[]) => {
      const formData = new FormData();

      formData.append("ids", customerId);
      formData.append("table", "customer");

      value.forEach((v) => {
        formData.append("value", v);
      });

      fetcher.submit(formData, {
        method: "post",
        action: path.to.tags
      });
    },

    [customerId, fetcher.submit]
  );

  const menuItems = (
    <>
      {auditLogTrigger}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        shortcut={MENU_ITEM_SHORTCUTS.delete}
        disabled={!permissions.has({ "sales.customers": "Full" })}
        destructive
        onClick={deleteModal.onOpen}
      >
        <DropdownMenuIcon icon={<LuTrash />} />
        <Trans>Delete Customer</Trans>
      </DropdownMenuItem>
    </>
  );
  return (
    <>
      {/* The app bar titles the record with its name, so no hero. */}
      {/* No hero; it still zeroes --header-height on phones. */}
      <RecordHero />
      <RecordPhoneChrome menu={menuItems} copyValue={customerId} />
      <VStack>
        <Card>
          <HStack className="justify-between items-start max-md:hidden">
            <CardHeader>
              {/* The title row holds the ⋯ menu and Copy too: only the name is
                  the page's heading, or its name would include theirs. */}
              <CardTitle role="none" className="flex items-center gap-2">
                <span role="heading" aria-level={1}>
                  {routeData?.customer?.name}
                </span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton
                      aria-label={t`More options`}
                      icon={<LuEllipsisVertical />}
                      variant="secondary"
                      size="sm"
                    />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>{menuItems}</DropdownMenuContent>
                </DropdownMenu>
                <Copy
                  text={customerId}
                  label={t`Copy customer unique identifier`}
                  icon={<LuKeySquare />}
                />
              </CardTitle>
            </CardHeader>
          </HStack>
          <CardContent>
            <CardAttributes>
              <CardAttribute>
                <CardAttributeLabel>
                  <Trans>Status</Trans>
                </CardAttributeLabel>
                <CardAttributeValue>
                  {customerStatus ? (
                    <HStack spacing={2}>
                      <Enumerable
                        value={customerStatus}
                        color={asColor(status?.color)}
                      />
                      {status?.creditHold && (
                        <Status color="red">
                          <Trans>Credit Hold</Trans>
                        </Status>
                      )}
                    </HStack>
                  ) : (
                    "-"
                  )}
                </CardAttributeValue>
              </CardAttribute>
              <CardAttribute>
                <CardAttributeLabel>
                  <Trans>Type</Trans>
                </CardAttributeLabel>
                <CardAttributeValue>
                  {customerType ? <Enumerable value={customerType!} /> : "-"}
                </CardAttributeValue>
              </CardAttribute>
              <CardAttribute>
                <CardAttributeLabel>
                  <Trans>Account Manager</Trans>
                </CardAttributeLabel>
                <CardAttributeValue>
                  {routeData?.customer?.accountManagerId ? (
                    <EmployeeAvatar
                      employeeId={routeData?.customer?.accountManagerId ?? null}
                    />
                  ) : (
                    "-"
                  )}
                </CardAttributeValue>
              </CardAttribute>
              <CardAttribute>
                <CardAttributeLabel>
                  <Trans>Tax Status</Trans>
                </CardAttributeLabel>
                <CardAttributeValue>
                  {routeData?.customerTax?.taxExempt ? (
                    <Status color="red">Exempt</Status>
                  ) : (
                    <Status color="green">Taxable</Status>
                  )}
                </CardAttributeValue>
              </CardAttribute>
              <CardAttribute>
                <CardAttributeValue>
                  <ValidatedForm
                    defaultValues={{
                      tags: routeData?.customer?.tags ?? []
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
                      table="customer"
                      inline
                      onChange={onUpdateTags}
                    />
                  </ValidatedForm>
                </CardAttributeValue>
              </CardAttribute>
              {/* {permissions.is("employee") && (
              <CardAttribute>
                <CardAttributeLabel>Assignee</CardAttributeLabel>
                <CardAttributeValue>
                  <Assignee
                    id={customerId}
                    table="customer"
                    value={assignee ?? ""}
                    isReadOnly={!permissions.has({ "sales.customers": "Edit" })}
                  />
                </CardAttributeValue>
              </CardAttribute>
            )} */}
            </CardAttributes>
          </CardContent>
        </Card>
      </VStack>
      <ConfirmDelete
        action={path.to.deleteCustomer(customerId)}
        isOpen={deleteModal.isOpen}
        name={routeData?.customer?.name!}
        text={t`Are you sure you want to delete ${routeData?.customer?.name!}? This cannot be undone.`}
        onCancel={deleteModal.onClose}
        onSubmit={deleteModal.onClose}
      />
      {auditLogDrawer}
    </>
  );
};

export default CustomerHeader;
