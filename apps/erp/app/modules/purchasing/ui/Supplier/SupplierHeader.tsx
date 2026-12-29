// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import type {
  ApprovalDecision,
  DocumentApprovalState
} from "@carbon/ee/approvals";
import { ValidatedForm } from "@carbon/form";
import {
  Button,
  Card,
  CardAction,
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
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  Status,
  useDisclosure,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import {
  LuCheckCheck,
  LuClipboardCheck,
  LuEllipsisVertical,
  LuKeySquare,
  LuTrash,
  LuX
} from "react-icons/lu";
import { useFetcher, useParams } from "react-router";
import { z } from "zod";
import { DateTime, EmployeeAvatar } from "~/components";
import { useAuditLog } from "~/components/AuditLog";
import { Enumerable } from "~/components/Enumerable";
import { Tags } from "~/components/Form";
import { useSupplierStages } from "~/components/Form/SupplierStage";
import { useSupplierTypes } from "~/components/Form/SupplierType";
import {
  RecordAction,
  RecordHero,
  RecordPhoneChrome
} from "~/components/Layout/RecordHeader";
import {
  ApprovalDecision as ApprovalDecisionModal,
  ConfirmDelete
} from "~/components/Modals";
import {
  useDrawerItem,
  usePermissions,
  useRouteData,
  useSupplierApprovalRequired,
  useUser
} from "~/hooks";
import type { SupplierDetail } from "~/modules/purchasing/types";
import { SupplierStatusIndicator } from "~/modules/purchasing/ui/Supplier/SupplierStatusIndicator";
import type { action } from "~/routes/x+/settings+/tags";
import { path } from "~/utils/path";

const SupplierHeader = () => {
  const { supplierId } = useParams();

  if (!supplierId) throw new Error("Could not find supplierId");
  const fetcher = useFetcher<typeof action>();
  const { t } = useLingui();
  const requestApprovalFetcher = useFetcher();
  const permissions = usePermissions();
  const { company } = useUser();
  const isApprovalRequired = useSupplierApprovalRequired();
  const deleteModal = useDisclosure();
  const makeInactiveModal = useDisclosure();
  const approval = useDrawerItem<ApprovalDecision>();
  const approvalDecision = approval.item;
  const routeData = useRouteData<{
    supplier: SupplierDetail;
    tags: { name: string }[];
    approval: DocumentApprovalState;
    supplierTax: { taxExempt: boolean } | null;
  }>(path.to.supplier(supplierId));
  const supplierStages = useSupplierStages();

  const { trigger: auditLogTrigger, drawer: auditLogDrawer } = useAuditLog({
    entityType: "supplier",
    entityId: supplierId,
    companyId: company.id,
    variant: "dropdown"
  });

  const supplierTypes = useSupplierTypes();
  const supplierType = supplierTypes?.find(
    (type) => type.value === routeData?.supplier?.supplierTypeId
  )?.label;

  const status = routeData?.supplier?.status ?? null;
  const isPending = status === "Pending";
  const approvalRequestId = routeData?.approval?.pendingRequestId;
  const hasApprovalRequest = !!approvalRequestId;
  const canApprove = routeData?.approval?.canApprove ?? false;
  const decision = routeData?.approval?.lastDecision;
  const approvalFetcher = useFetcher();

  const submitRequestApproval = () => {
    const formData = new FormData();
    formData.append("intent", "request-approval");
    requestApprovalFetcher.submit(formData, {
      method: "post",
      action: path.to.supplierApproval(supplierId)
    });
  };

  const makeInactiveFetcher = useFetcher();
  const submitMakeInactive = () => {
    const formData = new FormData();
    formData.append("intent", "make-inactive");
    makeInactiveFetcher.submit(formData, {
      method: "post",
      action: path.to.supplierApproval(supplierId)
    });
  };

  const onUpdateTags = useCallback(
    (value: string[]) => {
      const formData = new FormData();

      formData.append("ids", supplierId);
      formData.append("table", "supplier");

      value.forEach((v) => {
        formData.append("value", v);
      });

      fetcher.submit(formData, {
        method: "post",
        action: path.to.tags
      });
    },

    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    [supplierId]
  );

  const menuItems = (
    <>
      {auditLogTrigger}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        shortcut={MENU_ITEM_SHORTCUTS.delete}
        disabled={!permissions.has(Permissions.Purchasing.Suppliers.Full)}
        destructive
        onClick={deleteModal.onOpen}
      >
        <DropdownMenuIcon icon={<LuTrash />} />
        <Trans>Delete Supplier</Trans>
      </DropdownMenuItem>
    </>
  );
  return (
    <>
      {/* The app bar titles the record with its name, so no hero. */}
      {/* No hero; it still zeroes --header-height on phones. */}
      <RecordHero />
      <RecordPhoneChrome menu={menuItems} copyValue={supplierId} />
      <VStack>
        <Card>
          <HStack className="justify-between items-start max-md:hidden">
            <CardHeader>
              {/* The title row holds the ⋯ menu and Copy too: only the name is
                  the page's heading, or its name would include theirs. */}
              <CardTitle role="none" className="flex items-center gap-2">
                <span role="heading" aria-level={1}>
                  {routeData?.supplier?.name}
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
                  text={supplierId}
                  label={t`Copy supplier unique identifier`}
                  icon={<LuKeySquare />}
                />
              </CardTitle>
            </CardHeader>
            <CardAction className="flex h-full flex-row items-center gap-2">
              {isApprovalRequired &&
                status !== "Active" &&
                !hasApprovalRequest && (
                  <RecordAction slot="primary">
                    <Button
                      leftIcon={<LuClipboardCheck />}
                      variant="primary"
                      isDisabled={
                        !permissions.has(
                          Permissions.Purchasing.Suppliers.Edit
                        ) || requestApprovalFetcher.state !== "idle"
                      }
                      isLoading={requestApprovalFetcher.state !== "idle"}
                      data-testid={getTestId(
                        "action",
                        "supplier.requestApproval"
                      )}
                      onClick={submitRequestApproval}
                    >
                      <Trans>Request Approval</Trans>
                    </Button>
                  </RecordAction>
                )}
              {status === "Active" && canApprove && (
                <RecordAction slot="secondary">
                  <Button
                    leftIcon={<LuX />}
                    variant="secondary"
                    isLoading={makeInactiveFetcher.state !== "idle"}
                    isDisabled={makeInactiveFetcher.state !== "idle"}
                    onClick={makeInactiveModal.onOpen}
                  >
                    <Trans>Make Inactive</Trans>
                  </Button>
                </RecordAction>
              )}
              {isPending && hasApprovalRequest && (
                <>
                  <RecordAction slot="primary">
                    <Button
                      leftIcon={<LuCheckCheck />}
                      variant="primary"
                      isLoading={requestApprovalFetcher.state !== "idle"}
                      isDisabled={
                        !canApprove || requestApprovalFetcher.state !== "idle"
                      }
                      data-testid={getTestId("action", "supplier.approve")}
                      onClick={() => approval.open("Approved")}
                    >
                      <Trans>Approve</Trans>
                    </Button>
                  </RecordAction>
                  <RecordAction slot="secondary">
                    <Button
                      leftIcon={<LuX />}
                      variant="destructive"
                      isLoading={requestApprovalFetcher.state !== "idle"}
                      isDisabled={
                        !canApprove || requestApprovalFetcher.state !== "idle"
                      }
                      onClick={() => approval.open("Rejected")}
                    >
                      <Trans>Reject</Trans>
                    </Button>
                  </RecordAction>
                </>
              )}
            </CardAction>
          </HStack>
          <CardContent>
            <CardAttributes>
              <CardAttribute>
                <CardAttributeLabel>
                  <Trans>Status</Trans>
                </CardAttributeLabel>
                <CardAttributeValue>
                  {routeData?.supplier?.status ? (
                    <SupplierStatusIndicator
                      status={routeData.supplier.status as "Active"}
                    />
                  ) : (
                    "-"
                  )}
                </CardAttributeValue>
              </CardAttribute>
              <CardAttribute>
                <CardAttributeLabel>
                  <Trans>Stage</Trans>
                </CardAttributeLabel>
                <CardAttributeValue>
                  {routeData?.supplier?.stage ? (
                    <Enumerable
                      value={routeData.supplier.stage}
                      color={
                        supplierStages.find(
                          (s) => s.value === routeData.supplier?.supplierStageId
                        )?.color
                      }
                    />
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
                  {supplierType ? <Enumerable value={supplierType!} /> : "-"}
                </CardAttributeValue>
              </CardAttribute>
              <CardAttribute>
                <CardAttributeLabel>
                  <Trans>Account Manager</Trans>
                </CardAttributeLabel>
                <CardAttributeValue>
                  {routeData?.supplier?.accountManagerId ? (
                    <EmployeeAvatar
                      employeeId={routeData?.supplier?.accountManagerId ?? null}
                    />
                  ) : (
                    "-"
                  )}
                </CardAttributeValue>
              </CardAttribute>
              <CardAttribute>
                <CardAttributeLabel>Tax Status</CardAttributeLabel>
                <CardAttributeValue>
                  {routeData?.supplierTax?.taxExempt ? (
                    <Status color="red">Exempt</Status>
                  ) : (
                    <Status color="green">Taxable</Status>
                  )}
                </CardAttributeValue>
              </CardAttribute>
              {decision?.status === "Approved" && status === "Active" && (
                <>
                  <CardAttribute>
                    <CardAttributeLabel>
                      <Trans>Approved By</Trans>
                    </CardAttributeLabel>
                    <CardAttributeValue>
                      <EmployeeAvatar employeeId={decision.decisionBy} />
                    </CardAttributeValue>
                  </CardAttribute>
                  <CardAttribute>
                    <CardAttributeLabel>
                      <Trans>Approval Date</Trans>
                    </CardAttributeLabel>
                    <CardAttributeValue>
                      <DateTime value={decision.decisionAt} variant="date" />
                    </CardAttributeValue>
                  </CardAttribute>
                </>
              )}
              {decision?.status === "Rejected" && status === "Rejected" && (
                <>
                  <CardAttribute>
                    <CardAttributeLabel>
                      <Trans>Rejected By</Trans>
                    </CardAttributeLabel>
                    <CardAttributeValue>
                      <EmployeeAvatar employeeId={decision.decisionBy} />
                    </CardAttributeValue>
                  </CardAttribute>
                  <CardAttribute>
                    <CardAttributeLabel>
                      <Trans>Rejected Date</Trans>
                    </CardAttributeLabel>
                    <CardAttributeValue>
                      <DateTime value={decision.decisionAt} variant="date" />
                    </CardAttributeValue>
                  </CardAttribute>
                </>
              )}
              <CardAttribute>
                <CardAttributeValue>
                  <ValidatedForm
                    defaultValues={{
                      tags: routeData?.supplier?.tags ?? []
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
                      table="supplier"
                      inline
                      onChange={onUpdateTags}
                    />
                  </ValidatedForm>
                </CardAttributeValue>
              </CardAttribute>
            </CardAttributes>
          </CardContent>
        </Card>
      </VStack>
      <ConfirmDelete
        action={path.to.deleteSupplier(supplierId)}
        isOpen={deleteModal.isOpen}
        name={routeData?.supplier?.name!}
        text={t`Are you sure you want to delete ${routeData?.supplier?.name!}? This cannot be undone.`}
        onCancel={deleteModal.onClose}
        onSubmit={deleteModal.onClose}
      />
      <Modal
        open={makeInactiveModal.isOpen}
        onOpenChange={(open) => {
          if (!open) makeInactiveModal.onClose();
        }}
      >
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>
            <ModalTitle>
              <Trans>Deactivate Supplier</Trans>
            </ModalTitle>
          </ModalHeader>
          <ModalBody>
            <Trans>
              Are you sure you want to deactivate {routeData?.supplier?.name}?
            </Trans>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={makeInactiveModal.onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              isLoading={makeInactiveFetcher.state !== "idle"}
              isDisabled={makeInactiveFetcher.state !== "idle"}
              onClick={() => {
                submitMakeInactive();
                makeInactiveModal.onClose();
              }}
            >
              <Trans>Deactivate</Trans>
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
      {auditLogDrawer}
      {approvalDecision && approvalRequestId && (
        <ApprovalDecisionModal
          action={path.to.supplierApproval(supplierId)}
          approvalRequestId={approvalRequestId}
          decision={approvalDecision}
          title={
            approvalDecision === "Approved"
              ? t`Approve ${routeData?.supplier?.name ?? ""}`
              : t`Reject ${routeData?.supplier?.name ?? ""}`
          }
          description={
            approvalDecision === "Approved"
              ? t`Are you sure you want to approve this supplier? This will make it active.`
              : t`Are you sure you want to reject this supplier?`
          }
          fetcher={approvalFetcher}
          open={approval.isOpen}
          onClose={approval.close}
        />
      )}
    </>
  );
};

export default SupplierHeader;
