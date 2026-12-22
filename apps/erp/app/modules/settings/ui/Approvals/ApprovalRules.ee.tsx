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
import { memo, useMemo } from "react";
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
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between max-md:flex-col max-md:items-start max-md:gap-3">
                  <div>
                    <CardTitle className="text-lg">
                      <Trans>Purchase Orders</Trans>
                    </CardTitle>
                    <CardDescription className="text-sm">
                      <Trans>
                        Require approval for purchase orders based on amount
                        thresholds
                      </Trans>
                    </CardDescription>
                  </div>
                  {canCreate && (
                    <Button variant="primary" leftIcon={<LuPlus />} asChild>
                      <Link to={path.to.newApprovalRule("purchaseOrder")}>
                        <Trans>New Rule</Trans>
                      </Link>
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {poRules.length === 0 ? (
                  <Empty className="my-4" />
                ) : (
                  <VStack spacing={3} className="items-stretch">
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
                  </VStack>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between max-md:flex-col max-md:items-start max-md:gap-3">
                  <div>
                    <CardTitle className="text-lg">
                      <Trans>Quality Documents</Trans>
                    </CardTitle>
                    <CardDescription className="text-sm">
                      <Trans>
                        Require approval for quality documents in your workflow
                      </Trans>
                    </CardDescription>
                  </div>
                  {canCreate &&
                    (approvalDocumentTypesWithAmounts.includes(
                      "qualityDocument"
                    ) ||
                      qdRules.length === 0) && (
                      <Button variant="primary" leftIcon={<LuPlus />} asChild>
                        <Link to={path.to.newApprovalRule("qualityDocument")}>
                          <Trans>New Rule</Trans>
                        </Link>
                      </Button>
                    )}
                </div>
              </CardHeader>
              <CardContent>
                {qdRules.length === 0 ? (
                  <Empty className="my-4" />
                ) : (
                  <VStack spacing={3} className="items-stretch">
                    {qdRules
                      .filter((r) => r.id)
                      .map((rule) => (
                        <ApprovalRuleCard
                          key={rule.id}
                          rule={rule}
                          documentType="qualityDocument"
                        />
                      ))}
                  </VStack>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between max-md:flex-col max-md:items-start max-md:gap-3">
                  <div>
                    <CardTitle className="text-lg">
                      <Trans>Suppliers</Trans>
                    </CardTitle>
                    <CardDescription className="text-sm">
                      <Trans>
                        Require approval before suppliers can be set to Active
                      </Trans>
                    </CardDescription>
                  </div>
                  {canCreate && supplierRules.length === 0 && (
                    <Button variant="primary" leftIcon={<LuPlus />} asChild>
                      <Link to={path.to.newApprovalRule("supplier")}>
                        <Trans>New Rule</Trans>
                      </Link>
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {supplierRules.length === 0 ? (
                  <Empty className="my-4" />
                ) : (
                  <VStack spacing={3} className="items-stretch">
                    {supplierRules
                      .filter((r) => r.id)
                      .map((rule) => (
                        <ApprovalRuleCard
                          key={rule.id}
                          rule={rule}
                          documentType="supplier"
                        />
                      ))}
                  </VStack>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="text-lg">
                      <Trans>Change Notices</Trans>
                    </CardTitle>
                    <CardDescription className="text-sm">
                      <Trans>
                        Require approval before change notices move to
                        Implementation
                      </Trans>
                    </CardDescription>
                  </div>
                  {canCreate && changeOrderRules.length === 0 && (
                    <Button variant="primary" leftIcon={<LuPlus />} asChild>
                      <Link to={path.to.newApprovalRule("changeOrder")}>
                        <Trans>New Rule</Trans>
                      </Link>
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {changeOrderRules.length === 0 ? (
                  <Empty className="my-4" />
                ) : (
                  <VStack spacing={3} className="items-stretch">
                    {changeOrderRules
                      .filter((r) => r.id)
                      .map((rule) => (
                        <ApprovalRuleCard
                          key={rule.id}
                          rule={rule}
                          documentType="changeOrder"
                        />
                      ))}
                  </VStack>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="text-lg">
                      <Trans>Project Change Requests</Trans>
                    </CardTitle>
                    <CardDescription className="text-sm">
                      <Trans>
                        Require approval before a change request changes a
                        project's plan
                      </Trans>
                    </CardDescription>
                  </div>
                  {canCreate && changeRequestRules.length === 0 && (
                    <Button variant="primary" leftIcon={<LuPlus />} asChild>
                      <Link
                        to={path.to.newApprovalRule("projectChangeRequest")}
                      >
                        <Trans>New Rule</Trans>
                      </Link>
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {changeRequestRules.length === 0 ? (
                  <Empty className="my-4" />
                ) : (
                  <VStack spacing={3} className="items-stretch">
                    {changeRequestRules
                      .filter((r) => r.id)
                      .map((rule) => (
                        <ApprovalRuleCard
                          key={rule.id}
                          rule={rule}
                          documentType="projectChangeRequest"
                        />
                      ))}
                  </VStack>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="text-lg">
                      <Trans>Method Changes</Trans>
                    </CardTitle>
                    <CardDescription className="text-sm">
                      <Trans>
                        Require approval before a change merges into an item's
                        or a job's method. An item's own rule replaces the rule
                        for every item.
                      </Trans>
                    </CardDescription>
                  </div>
                  {canCreate && (
                    <Button variant="primary" leftIcon={<LuPlus />} asChild>
                      <Link to={path.to.newApprovalRule("methodChangeRequest")}>
                        <Trans>New Rule</Trans>
                      </Link>
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {methodChangeRules.length === 0 ? (
                  <Empty className="my-4" />
                ) : (
                  <VStack spacing={3} className="items-stretch">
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
                  </VStack>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between max-md:flex-col max-md:items-start max-md:gap-3">
                  <div>
                    <CardTitle className="text-lg">
                      <Trans>Scrap</Trans>
                    </CardTitle>
                    <CardDescription className="text-sm">
                      <Trans>
                        Require an approver's PIN on the shop floor before scrap
                        at or above an estimated material value is recorded
                      </Trans>
                    </CardDescription>
                  </div>
                  {canCreate && (
                    <Button variant="primary" leftIcon={<LuPlus />} asChild>
                      <Link to={path.to.newApprovalRule("scrap")}>
                        <Trans>New Rule</Trans>
                      </Link>
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {scrapRules.length === 0 ? (
                  <Empty className="my-4" />
                ) : (
                  <VStack spacing={3} className="items-stretch">
                    {scrapRules
                      .filter((r) => r.id)
                      .map((rule) => (
                        <ApprovalRuleCard
                          key={rule.id}
                          rule={rule}
                          documentType="scrap"
                          upperBound={nextScrapTierFloor(
                            rule.lowerBoundAmount ?? 0
                          )}
                        />
                      ))}
                  </VStack>
                )}
              </CardContent>
            </Card>
          </VStack>
        </div>
      </ScrollArea>
    );
  }
);

ApprovalRules.displayName = "ApprovalRules";
export default ApprovalRules;
