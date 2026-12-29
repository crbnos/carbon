// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Heading,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  ScrollArea,
  Status,
  Subheading,
  useDisclosure,
  VStack
} from "@carbon/react";
import type { TargetType, TransactionSurface } from "@carbon/utils/rules";
import { useLingui } from "@lingui/react/macro";
import { memo, useCallback, useMemo } from "react";
import {
  LuBlocks,
  LuEllipsisVertical,
  LuPencil,
  LuPlus,
  LuTrash
} from "react-icons/lu";
import { Link, useNavigate } from "react-router";
import { Empty } from "~/components";
import ConfirmDelete from "~/components/Modals/ConfirmDelete";
import { NewAction } from "~/components/New";
import { usePermissions, useUrlParams } from "~/hooks";
import { path } from "~/utils/path";
import SurfaceChips from "./SurfaceChips";

type RuleListItem = {
  id: string;
  name: string;
  targetType: TargetType;
  severity: "error" | "warn";
  active: boolean;
  appliesToAll: boolean;
  filteredItemTypes?: string[];
  filteredItemGroupIds?: string[];
  surfaces?: TransactionSurface[];
  assignmentCount?: number;
  description?: string | null;
  message?: string;
};

// How a rule reaches its targets, for the badge + assignment display.
// Item-target rules use type/group filters (empty = all items); other targets
// use the appliesToAll broadcast flag.
function ruleReach(rule: RuleListItem): {
  broadcastLabel: string | null;
  showAssignments: boolean;
} {
  if (rule.targetType === "item") {
    const types = rule.filteredItemTypes ?? [];
    const groups = rule.filteredItemGroupIds ?? [];
    if (types.length === 0 && groups.length === 0) {
      return { broadcastLabel: "All items", showAssignments: false };
    }
    const parts: string[] = [];
    if (types.length)
      parts.push(`${types.length} type${types.length > 1 ? "s" : ""}`);
    if (groups.length)
      parts.push(`${groups.length} group${groups.length > 1 ? "s" : ""}`);
    return { broadcastLabel: parts.join(" · "), showAssignments: true };
  }
  return {
    broadcastLabel: rule.appliesToAll ? "Applies to all" : null,
    showAssignments: !rule.appliesToAll
  };
}

type StorageRulesGroupsProps = {
  rules: RuleListItem[];
};

const TARGET_LABEL: Record<TargetType, string> = {
  item: "Storage",
  workCenter: "Work center"
};

type SectionCardProps = {
  title: string;
  description: string;
  icon: JSX.Element;
  newRuleHref: string;
  newRuleLabel: string;
  canCreate: boolean;
  rules: RuleListItem[];
};

const RuleSectionCard = memo(
  ({
    title,
    description,
    icon,
    newRuleHref,
    newRuleLabel,
    canCreate,
    rules
  }: SectionCardProps) => (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              {icon}
              {title}
            </CardTitle>
            <CardDescription className="mt-1 max-w-[60ch] text-sm text-pretty">
              {description}
            </CardDescription>
          </div>
          {canCreate && (
            <NewAction label={newRuleLabel} to={newRuleHref}>
              <Button variant="primary" leftIcon={<LuPlus />} asChild>
                <Link to={newRuleHref}>{newRuleLabel}</Link>
              </Button>
            </NewAction>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {rules.length === 0 ? (
          <Empty className="my-4" />
        ) : (
          <VStack spacing={3} className="items-stretch">
            {rules.map((r) => (
              <StorageRuleCard key={r.id} rule={r} />
            ))}
          </VStack>
        )}
      </CardContent>
    </Card>
  )
);
RuleSectionCard.displayName = "RuleSectionCard";

const StorageRulesGroups = memo(({ rules }: StorageRulesGroupsProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const canCreate = permissions.has(Permissions.Inventory.StorageRules.Create);

  // Only item (storage) rules are shown here; workCenter rules are managed via
  // Resources and hidden until their entry point + MES modal ship.
  const itemRules = useMemo(
    () => rules.filter((r) => r.targetType === "item"),
    [rules]
  );

  return (
    <ScrollArea className="w-full h-[calc(100dvh-var(--topbar-height)-var(--content-inset))] bg-card">
      <VStack
        spacing={4}
        className="py-12 px-4 max-w-[60rem] h-full mx-auto gap-4 max-md:py-4"
      >
        <div className="flex flex-col gap-1 w-full">
          <Heading
            size="h3"
            className="tracking-tight text-balance max-md:hidden"
          >
            Storage Rules
          </Heading>
          <p className="max-w-[72ch] text-sm text-muted-foreground text-pretty">
            Predicate-driven guards that fire on inventory transactions. Block
            with errors or warn with acknowledge-to-continue.
          </p>
        </div>

        <RuleSectionCard
          title="Storage rules"
          description="Fire on receipts, shipments, transfers, inventory adjustments and bin moves (place/pick)."
          icon={<LuBlocks className="size-4 text-muted-foreground" />}
          newRuleHref={`${path.to.newStorageRule}?targetType=item`}
          newRuleLabel={t`Storage Rule`}
          canCreate={canCreate}
          rules={itemRules}
        />
      </VStack>
    </ScrollArea>
  );
});

StorageRulesGroups.displayName = "StorageRulesGroups";
export default StorageRulesGroups;

const StorageRuleCard = memo(({ rule }: { rule: RuleListItem }) => {
  const [params] = useUrlParams();
  const navigate = useNavigate();
  const permissions = usePermissions();
  const deleteDisclosure = useDisclosure();

  const canEdit = permissions.has(Permissions.Inventory.StorageRules.Edit);
  const canDelete = permissions.has(Permissions.Inventory.StorageRules.Full);
  const { broadcastLabel, showAssignments } = ruleReach(rule);

  const handleEdit = useCallback(() => {
    navigate(`${path.to.storageRule(rule.id)}?${params.toString()}`);
  }, [navigate, params, rule.id]);

  return (
    <>
      <Card className="p-0 border">
        <Accordion type="multiple" className="w-full">
          <AccordionItem value={rule.id} className="border-none">
            <div className="relative">
              <AccordionTrigger className="px-6 py-6 hover:no-underline w-full max-md:px-4 max-md:py-3 max-md:text-left">
                <HStack
                  spacing={4}
                  className="flex-1 justify-between pr-12 max-md:flex-wrap max-md:items-start max-md:gap-y-2 max-md:pr-0"
                >
                  <div className="flex items-center gap-3 min-w-0 max-md:flex-wrap max-md:gap-y-1">
                    <Heading
                      size="h4"
                      as="h3"
                      className="truncate max-md:basis-full max-md:pr-12"
                    >
                      {rule.name}
                    </Heading>
                    <Badge variant="secondary">
                      {TARGET_LABEL[rule.targetType]}
                    </Badge>
                    {rule.severity === "error" ? (
                      <Badge variant="red">Error</Badge>
                    ) : (
                      <Badge variant="yellow">Warn</Badge>
                    )}
                    {broadcastLabel && (
                      <Badge variant="outline">{broadcastLabel}</Badge>
                    )}
                  </div>
                  <Status
                    color={rule.active ? "green" : "gray"}
                    className="text-xs font-medium"
                  >
                    {rule.active ? "Active" : "Inactive"}
                  </Status>
                </HStack>
              </AccordionTrigger>
              <div className="absolute right-12 top-1/2 -translate-y-1/2 z-10 max-md:top-3 max-md:translate-y-0">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton
                      aria-label="More options"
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
                      Edit Rule
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      shortcut={MENU_ITEM_SHORTCUTS.delete}
                      destructive
                      disabled={!canDelete}
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteDisclosure.onOpen();
                      }}
                    >
                      <LuTrash className="mr-2 h-4 w-4" />
                      Delete Rule
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
            <AccordionContent className="px-6 pb-5">
              <VStack spacing={3}>
                {rule.description && (
                  <p className="text-sm text-muted-foreground">
                    {rule.description}
                  </p>
                )}
                {rule.message && (
                  <div className="flex flex-col gap-1">
                    <Subheading variant="heavy">Message</Subheading>
                    <p className="text-sm">{rule.message}</p>
                  </div>
                )}
                <div className="flex items-center gap-4 text-sm">
                  <div className="flex flex-col gap-1">
                    <Subheading variant="heavy">Triggers</Subheading>
                    <SurfaceChips
                      surfaces={rule.surfaces}
                      targetType={rule.targetType}
                    />
                  </div>
                  {showAssignments && (
                    <div className="flex flex-col gap-1">
                      <Subheading variant="heavy">Assignments</Subheading>
                      <span className="tabular-nums text-sm">
                        {rule.assignmentCount ?? 0}
                      </span>
                    </div>
                  )}
                </div>
              </VStack>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </Card>
      <ConfirmDelete
        action={path.to.deleteStorageRule(rule.id)}
        isOpen={deleteDisclosure.isOpen}
        name={`${TARGET_LABEL[rule.targetType]} rule "${rule.name}"`}
        text="Are you sure you want to delete this storage rule? Assignments will also be removed."
        onCancel={deleteDisclosure.onClose}
        onSubmit={deleteDisclosure.onClose}
      />
    </>
  );
});

StorageRuleCard.displayName = "StorageRuleCard";
