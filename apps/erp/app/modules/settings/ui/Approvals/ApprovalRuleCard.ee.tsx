// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { Permissions } from "@carbon/database/access";
import {
  type ApprovalDocumentType,
  type ApprovalRule,
  approvalDocumentTypesWithAmounts,
  listedPersonCanApprove
} from "@carbon/ee/approvals";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Card,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Heading,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  Status,
  useDisclosure,
  MoneyText
} from "@carbon/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { memo, useCallback, useId, useMemo } from "react";
import { LuEllipsisVertical, LuPencil, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import { useCurrencyFormatter, usePermissions, useUrlParams } from "~/hooks";
import { usePeople } from "~/stores";
import { path } from "~/utils/path";
import ApprovalRuleDetails, {
  type ApproversWhoCannotApprove
} from "./ApprovalRuleDetails.ee";

/**
 * The people a rule names, as an approver or its default approver, who cannot
 * approve today (`listedPersonCanApprove`): a rule saved before they were
 * deactivated, or before the save refused them, still names them.
 */
function useApproversWhoCannotApprove({
  approverGroupIds,
  defaultApproverId
}: Pick<
  ApprovalRule,
  "approverGroupIds" | "defaultApproverId"
>): ApproversWhoCannotApprove {
  const [people] = usePeople();
  return useMemo(() => {
    const named = new Set(approverGroupIds ?? []);
    if (defaultApproverId) named.add(defaultApproverId);
    const inactive: string[] = [];
    const consoleOperators: string[] = [];
    for (const person of people) {
      if (!named.has(person.id) || listedPersonCanApprove(person)) continue;
      if (person.active === false) inactive.push(person.name);
      else consoleOperators.push(person.name);
    }
    return { inactive, consoleOperators };
  }, [people, approverGroupIds, defaultApproverId]);
}

type ApprovalRuleCardProps = {
  rule: ApprovalRule & { approverGroupNames?: string[] };
  documentType: ApprovalDocumentType;
  upperBound?: number | null;
  /** What the rule covers, after its type ("Method change · P-100"). */
  scopeLabel?: string;
};

const ApprovalRuleCard = memo(
  ({
    rule,
    documentType,
    upperBound = null,
    scopeLabel
  }: ApprovalRuleCardProps) => {
    const { t } = useLingui();
    const [params] = useUrlParams();
    const navigate = useNavigate();
    const permissions = usePermissions();
    const currencyFormatter = useCurrencyFormatter({ compact: true });
    const headingId = useId();
    const deleteDisclosure = useDisclosure();
    const cannotApprove = useApproversWhoCannotApprove(rule);
    const cannotApproveCount =
      cannotApprove.inactive.length + cannotApprove.consoleOperators.length;

    const documentTypeLabels: Record<ApprovalDocumentType, string> = {
      purchaseOrder: t`Purchase Order`,
      qualityDocument: t`Quality Document`,
      supplier: t`Supplier`,
      changeOrder: t`Change Notice`,
      projectChangeRequest: t`Project Change Request`,
      purchaseOrderForceDelete: t`Purchase Order Force Delete`,
      documentForceDelete: t`Force Delete`,
      methodChangeRequest: t`Method change`,
      methodRelease: t`Method release`,
      scrap: t`Scrap`
    };
    const documentTypeLabel = documentTypeLabels[documentType];

    const canEdit = permissions.has(Permissions.Settings.ApprovalRules.Edit);
    // The delete route needs settings delete; offer it only to those who hold it.
    const canDelete = permissions.has(Permissions.Settings.ApprovalRules.Full);

    const handleEdit = useCallback(() => {
      if (!rule.id) return;
      navigate(`${path.to.approvalRule(rule.id)}?${params.toString()}`);
    }, [navigate, params, rule.id]);

    const handleDeleteClick = useCallback(() => {
      deleteDisclosure.onOpen();
    }, [deleteDisclosure]);

    const handleDeleteConfirm = useCallback(() => {
      deleteDisclosure.onClose();
    }, [deleteDisclosure]);

    if (!rule.id) return null;

    return (
      <>
        {/* A rule's own part of the page, named by its heading, which says
            what it covers ("Purchase Order $5.00K and above"). */}
        <Card className="p-0 border" role="group" aria-labelledby={headingId}>
          <Accordion type="multiple" className="w-full">
            <AccordionItem value={rule.id} className="border-none">
              <div className="relative">
                <AccordionTrigger className="px-6 py-8 hover:no-underline w-full max-md:px-4 max-md:py-4">
                  <HStack spacing={4} className="flex-1 justify-between pr-12">
                    <Heading
                      id={headingId}
                      size="h4"
                      as="h3"
                      className="max-md:text-left max-md:min-w-0"
                    >
                      {documentTypeLabel}
                      {scopeLabel && ` · ${scopeLabel}`}
                      {approvalDocumentTypesWithAmounts.includes(
                        documentType
                      ) &&
                        (upperBound != null ? (
                          <>
                            {" "}
                            <MoneyText
                              value={rule.lowerBoundAmount ?? 0}
                              formatter={currencyFormatter}
                              compact
                            />
                            {" – "}
                            <MoneyText
                              value={upperBound}
                              formatter={currencyFormatter}
                              compact
                            />
                          </>
                        ) : (rule.lowerBoundAmount ?? 0) > 0 ? (
                          // A tier's floor is inclusive: the rule applies at
                          // the floor and above.
                          <>
                            {" "}
                            <Trans>
                              <MoneyText
                                value={rule.lowerBoundAmount ?? 0}
                                formatter={currencyFormatter}
                                compact
                              />{" "}
                              and above
                            </Trans>
                          </>
                        ) : (
                          <>
                            {" "}
                            <Trans>of any value</Trans>
                          </>
                        ))}
                    </Heading>
                    <HStack spacing={2} className="max-md:shrink-0">
                      {cannotApproveCount > 0 && (
                        <Status color="orange" className="text-xs font-medium">
                          <Plural
                            value={cannotApproveCount}
                            one="# approver cannot approve"
                            other="# approvers cannot approve"
                          />
                        </Status>
                      )}
                      <Status
                        color={rule.enabled ? "green" : "gray"}
                        className="text-xs font-medium"
                      >
                        {rule.enabled ? (
                          <Trans>Enabled</Trans>
                        ) : (
                          <Trans>Disabled</Trans>
                        )}
                      </Status>
                    </HStack>
                  </HStack>
                </AccordionTrigger>
                <div className="absolute right-12 top-1/2 -translate-y-1/2 z-10">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <IconButton
                        aria-label={t`More options`}
                        icon={<LuEllipsisVertical />}
                        variant="ghost"
                        onClick={(e) => e.stopPropagation()}
                      />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        shortcut={MENU_ITEM_SHORTCUTS.edit}
                        disabled={!canEdit}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleEdit();
                        }}
                      >
                        <LuPencil className="mr-2 h-4 w-4" />
                        <Trans>Edit Rule</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        shortcut={MENU_ITEM_SHORTCUTS.delete}
                        destructive
                        disabled={!canDelete}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteClick();
                        }}
                      >
                        <LuTrash className="mr-2 h-4 w-4" />
                        <Trans>Delete Rule</Trans>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
              <AccordionContent className="px-6 pb-5">
                <ApprovalRuleDetails
                  rule={rule}
                  documentType={documentType}
                  currencyFormatter={currencyFormatter}
                  cannotApprove={cannotApprove}
                />
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </Card>
        <ConfirmDelete
          action={path.to.deleteApprovalRule(rule.id)}
          isOpen={deleteDisclosure.isOpen}
          name={t`${documentTypeLabel} approval rule`}
          text={t`Are you sure you want to delete this approval rule? This cannot be undone.`}
          onCancel={deleteDisclosure.onClose}
          onSubmit={handleDeleteConfirm}
        />
      </>
    );
  }
);

ApprovalRuleCard.displayName = "ApprovalRuleCard";
export default ApprovalRuleCard;
