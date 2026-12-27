// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { Permissions } from "@carbon/database/access";
import {
  type ApprovalRule,
  approvalDocumentTypesWithAmounts,
  tierCeilings
} from "@carbon/ee/approvals";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Heading,
  ScrollArea,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { memo, type ReactNode, useMemo } from "react";
import { LuPlus } from "react-icons/lu";
import { Link } from "react-router";
import { Empty } from "~/components";
import { usePermissions } from "~/hooks";
import { path } from "~/utils/path";
import ApprovalRuleCard from "./ApprovalRuleCard.ee";

type ApprovalRulesProps = {
  poRules: ApprovalRule[];
  qdRules: ApprovalRule[];
  supplierRules: ApprovalRule[];
  changeOrderRules: ApprovalRule[];
  changeRequestRules?: ApprovalRule[];
  methodChangeRules?: (ApprovalRule & { itemReadableId: string | null })[];
  scrapRules: ApprovalRule[];
};

const ApprovalRules = memo(
  ({
    poRules,
    qdRules,
    supplierRules,
    changeOrderRules,
    changeRequestRules = [],
    methodChangeRules = [],
    scrapRules
  }: ApprovalRulesProps) => {
    const { t } = useLingui();
    const permissions = usePermissions();
    const canCreate = permissions.has(Permissions.Settings.ApprovalRules.Edit);

    const nextTierFloor = useMemo(() => tierCeilings(poRules), [poRules]);
    const nextScrapTierFloor = useMemo(
      () => tierCeilings(scrapRules),
      [scrapRules]
    );

    return (
      <ScrollArea className="h-full w-full">
        <div className="py-12 px-4 max-w-[60rem] mx-auto max-md:py-3">
          <div className="mb-8 max-md:hidden">
            <Heading size="h2">
              <Trans>Approval Rules</Trans>
            </Heading>
          </div>

          <VStack spacing={4}>
            <RuleSection
              title={<Trans>Purchase Orders</Trans>}
              description={
                <Trans>
                  Require approval for purchase orders based on amount
                  thresholds
                </Trans>
              }
              documentType="purchaseOrder"
              canAdd={canCreate}
              isEmpty={poRules.length === 0}
              stacksOnPhone
            >
              {poRules
                .filter((r) => r.id)
                .map((rule) => (
                  <ApprovalRuleCard
                    key={rule.id}
                    rule={rule}
                    documentType="purchaseOrder"
                    upperBound={nextTierFloor(rule.lowerBoundAmount ?? 0)}
                  />
                ))}
            </RuleSection>

            <RuleSection
              title={<Trans>Quality Documents</Trans>}
              description={
                <Trans>
                  Require approval for quality documents in your workflow
                </Trans>
              }
              documentType="qualityDocument"
              canAdd={
                canCreate &&
                (approvalDocumentTypesWithAmounts.includes("qualityDocument") ||
                  qdRules.length === 0)
              }
              isEmpty={qdRules.length === 0}
              stacksOnPhone
            >
              {qdRules
                .filter((r) => r.id)
                .map((rule) => (
                  <ApprovalRuleCard
                    key={rule.id}
                    rule={rule}
                    documentType="qualityDocument"
                  />
                ))}
            </RuleSection>

            <RuleSection
              title={<Trans>Suppliers</Trans>}
              description={
                <Trans>
                  Require approval before suppliers can be set to Active
                </Trans>
              }
              documentType="supplier"
              canAdd={canCreate && supplierRules.length === 0}
              isEmpty={supplierRules.length === 0}
              stacksOnPhone
            >
              {supplierRules
                .filter((r) => r.id)
                .map((rule) => (
                  <ApprovalRuleCard
                    key={rule.id}
                    rule={rule}
                    documentType="supplier"
                  />
                ))}
            </RuleSection>

            <RuleSection
              title={<Trans>Change Notices</Trans>}
              description={
                <Trans>
                  Require approval before change notices move to Implementation
                </Trans>
              }
              documentType="changeOrder"
              canAdd={canCreate && changeOrderRules.length === 0}
              isEmpty={changeOrderRules.length === 0}
            >
              {changeOrderRules
                .filter((r) => r.id)
                .map((rule) => (
                  <ApprovalRuleCard
                    key={rule.id}
                    rule={rule}
                    documentType="changeOrder"
                  />
                ))}
            </RuleSection>

            <RuleSection
              title={<Trans>Project Change Requests</Trans>}
              description={
                <Trans>
                  Require approval before a change request changes a project's
                  plan
                </Trans>
              }
              documentType="projectChangeRequest"
              canAdd={canCreate && changeRequestRules.length === 0}
              isEmpty={changeRequestRules.length === 0}
            >
              {changeRequestRules
                .filter((r) => r.id)
                .map((rule) => (
                  <ApprovalRuleCard
                    key={rule.id}
                    rule={rule}
                    documentType="projectChangeRequest"
                  />
                ))}
            </RuleSection>
            <RuleSection
              title={<Trans>Method Changes</Trans>}
              description={
                <Trans>
                  Require approval before a change merges into an item's or a
                  job's method. An item's own rule replaces the rule for every
                  item.
                </Trans>
              }
              documentType="methodChangeRequest"
              canAdd={canCreate}
              isEmpty={methodChangeRules.length === 0}
            >
              {methodChangeRules
                .filter((r) => r.id)
                .map((rule) => (
                  <ApprovalRuleCard
                    key={rule.id}
                    rule={rule}
                    documentType="methodChangeRequest"
                    scopeLabel={rule.itemReadableId ?? t`Every item`}
                  />
                ))}
            </RuleSection>

            <RuleSection
              title={<Trans>Scrap</Trans>}
              description={
                <Trans>
                  Require an approver's PIN on the shop floor before scrap at or
                  above an estimated material value is recorded
                </Trans>
              }
              documentType="scrap"
              canAdd={canCreate}
              isEmpty={scrapRules.length === 0}
              stacksOnPhone
            >
              {scrapRules
                .filter((r) => r.id)
                .map((rule) => (
                  <ApprovalRuleCard
                    key={rule.id}
                    rule={rule}
                    documentType="scrap"
                    upperBound={nextScrapTierFloor(rule.lowerBoundAmount ?? 0)}
                  />
                ))}
            </RuleSection>
          </VStack>
        </div>
      </ScrollArea>
    );
  }
);

/** One document type's card: its heading, its New Rule button and its rules. */
function RuleSection({
  title,
  description,
  documentType,
  canAdd,
  isEmpty,
  stacksOnPhone = false,
  children
}: {
  title: ReactNode;
  description: ReactNode;
  documentType: Parameters<typeof path.to.newApprovalRule>[0];
  canAdd: boolean;
  isEmpty: boolean;
  /** The button drops under the heading on a phone. */
  stacksOnPhone?: boolean;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <div
          className={
            stacksOnPhone
              ? "flex items-center justify-between max-md:flex-col max-md:items-start max-md:gap-3"
              : "flex items-center justify-between"
          }
        >
          <div>
            <CardTitle className="text-lg">{title}</CardTitle>
            <CardDescription className="text-sm">{description}</CardDescription>
          </div>
          {canAdd && (
            <Button variant="primary" leftIcon={<LuPlus />} asChild>
              <Link to={path.to.newApprovalRule(documentType)}>
                <Trans>New Rule</Trans>
              </Link>
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {isEmpty ? (
          <Empty className="my-4" />
        ) : (
          <VStack spacing={3} className="items-stretch">
            {children}
          </VStack>
        )}
      </CardContent>
    </Card>
  );
}

ApprovalRules.displayName = "ApprovalRules";
export default ApprovalRules;
