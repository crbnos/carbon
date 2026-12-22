// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { Permissions } from "@carbon/database/access";
import type { ApprovalRule } from "@carbon/ee/approvals";
import {
  type ApprovalDocumentType,
  approvalDocumentTypesWithAmounts,
  approvalRuleValidator,
  listedPersonCanApprove
} from "@carbon/ee/approvals";
import {
  Boolean as FormBoolean,
  Number as FormNumber,
  Hidden,
  Submit,
  ValidatedForm
} from "@carbon/form";
import {
  Button,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  HStack,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { Employee, Item, Users } from "~/components/Form";
import { useCurrencyDecimals, usePermissions, useUser } from "~/hooks";
import { usePeople } from "~/stores";
import { path } from "~/utils/path";

type ApprovalRuleFormProps = {
  rule: ApprovalRule | null;
  documentType: ApprovalDocumentType | null;
  open?: boolean;
  onClose: () => void;
};

const ApprovalRuleForm = ({
  rule,
  documentType,
  open = true,
  onClose
}: ApprovalRuleFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const {
    company: { baseCurrencyCode }
  } = useUser();
  const currencyDecimals = useCurrencyDecimals(baseCurrencyCode);
  const [people] = usePeople();
  const approverFilters = useMemo(
    () => ({
      excludedIds: people
        .filter((person) => !listedPersonCanApprove(person))
        .map((person) => person.id)
    }),
    [people]
  );
  const isEditing = !!rule?.id;
  const isDisabled = !permissions.has(Permissions.Settings.ApprovalRules.Edit);
  const effectiveDocumentType = rule?.documentType || documentType;
  const defaultValues = rule
    ? {
        id: rule.id,
        documentType: rule.documentType,
        enabled: rule.enabled ?? false,
        approverGroupIds: Array.isArray(rule.approverGroupIds)
          ? rule.approverGroupIds
          : [],
        defaultApproverId: rule.defaultApproverId ?? undefined,
        lowerBoundAmount: rule.lowerBoundAmount ?? 0,
        itemId: rule.itemId ?? undefined,
        escalationDays: rule.escalationDays ?? undefined
      }
    : {
        name: "",
        documentType: documentType || undefined,
        enabled: true,
        approverGroupIds: [],
        lowerBoundAmount: 0,
        escalationDays: undefined
      };

  return (
    <Drawer open={open} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent>
        <ValidatedForm
          data-testid={getTestId("form", "approvalRule")}
          validator={approvalRuleValidator}
          method="post"
          action={
            isEditing
              ? path.to.approvalRule(rule.id)
              : path.to.newApprovalRule()
          }
          defaultValues={defaultValues}
          className="flex flex-col h-full"
        >
          <DrawerHeader>
            <DrawerTitle>
              {isEditing ? (
                <Trans>Edit Approval Rule</Trans>
              ) : (
                <Trans>New Approval Rule</Trans>
              )}
            </DrawerTitle>
          </DrawerHeader>
          <DrawerBody>
            <VStack spacing={4} className="items-stretch">
              {isEditing && rule?.id && <Hidden name="id" value={rule.id} />}

              {effectiveDocumentType && (
                <Hidden name="documentType" value={effectiveDocumentType} />
              )}

              {/* Amount-tiered types: purchase orders and scrap */}
              {effectiveDocumentType &&
                approvalDocumentTypesWithAmounts.includes(
                  effectiveDocumentType
                ) && (
                  <FormNumber
                    name="lowerBoundAmount"
                    label={
                      effectiveDocumentType === "scrap"
                        ? t`Minimum Scrap Value`
                        : t`Minimum Amount`
                    }
                    helperText={
                      effectiveDocumentType === "scrap"
                        ? t`Scrap whose estimated material value is at or above this, and below the next enabled rule's minimum, needs an approver's PIN at the tablet. 0 means every scrap; it does not let this rule's approvers sign higher tiers.`
                        : t`Approval is required at or above this amount, and below the next enabled rule's minimum`
                    }
                    formatOptions={INPUT_FORMAT.money(
                      baseCurrencyCode,
                      currencyDecimals
                    )}
                  />
                )}

              {effectiveDocumentType === "methodChangeRequest" && (
                <Item
                  name="itemId"
                  label={t`Item`}
                  type="Item"
                  isOptional
                  helperText={t`Leave empty to cover every item.`}
                />
              )}

              <Users
                name="approverGroupIds"
                label={t`Who Can Approve`}
                type="employee"
                queryFilters={approverFilters}
                placeholder={t`Select groups or individuals`}
                helperText={t`All members of selected groups and selected individuals will be able to approve requests`}
              />

              <Employee
                name="defaultApproverId"
                label={t`Default Approver`}
                isSelectable={listedPersonCanApprove}
                placeholder={t`Select a default approver`}
              />

              <FormBoolean
                name="enabled"
                label={t`Enabled`}
                helperText={t`Enable this rule to automatically require approval for matching documents`}
                variant="large"
              />
              {/* <FormNumber
                name="escalationDays"
                label={t`Escalation Days`}
                helperText="Automatically escalate approval requests after this many days. Leave empty to disable escalation."
              /> */}
            </VStack>
          </DrawerBody>
          <DrawerFooter>
            <HStack>
              <Submit isDisabled={isDisabled}>
                {isEditing ? (
                  <Trans>Update Rule</Trans>
                ) : (
                  <Trans>Create Rule</Trans>
                )}
              </Submit>
              <Button variant="secondary" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
            </HStack>
          </DrawerFooter>
        </ValidatedForm>
      </DrawerContent>
    </Drawer>
  );
};

export default ApprovalRuleForm;
