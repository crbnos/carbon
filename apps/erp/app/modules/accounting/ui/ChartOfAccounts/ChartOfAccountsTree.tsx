// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  MENU_ITEM_SHORTCUTS,
  ScrollArea
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { memo, useMemo, useRef } from "react";
import {
  LuChevronDown,
  LuChevronRight,
  LuEllipsisVertical,
  LuFilePlus,
  LuFolder,
  LuFolderOpen,
  LuFolderPlus,
  LuPencil,
  LuTrash2
} from "react-icons/lu";
import { useNavigate } from "react-router";
import type { FlatTree, FlatTreeItem } from "~/components/TreeView";
import {
  LevelLine,
  TreeView,
  treeRowFocusClassName,
  useRovingTreeFocus,
  useTree
} from "~/components/TreeView";
import { useRealtime, useSettings, useUrlParams } from "~/hooks";
import {
  hasAccountingCutover,
  type LedgerPath
} from "~/modules/accounting/accounting.utils";
import type { Chart } from "~/modules/accounting/types";

type ChartOfAccountsTreeProps = {
  data: Chart[];
  search: string;
  /** Unset, an account opens no ledger drawer. */
  ledgerPath?: LedgerPath;
};

function accountsToFlatTree(accounts: Chart[]): FlatTree<Chart> {
  const byParent = new Map<string, Chart[]>();
  for (const a of accounts) {
    const key = a.parentId ?? "__root__";
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key)!.push(a);
  }

  const result: FlatTreeItem<Chart>[] = [];

  function walk(parentId: string | null, level: number) {
    const children = (byParent.get(parentId ?? "__root__") ?? []).sort(
      (a, b) => {
        const aIsGroup = a.isGroup ? 1 : 0;
        const bIsGroup = b.isGroup ? 1 : 0;
        if (aIsGroup !== bIsGroup) return aIsGroup - bIsGroup;
        return (a.name ?? "").localeCompare(b.name ?? "");
      }
    );
    for (const account of children) {
      const childAccounts = byParent.get(account.id) ?? [];
      const childIds = childAccounts.map((c) => c.id);
      result.push({
        id: account.id,
        parentId: parentId ?? undefined,
        children: childIds,
        hasChildren: childIds.length > 0,
        level,
        data: account
      });
      walk(account.id, level + 1);
    }
  }

  walk(null, 0);
  return result;
}

function filterAccounts(accounts: Chart[], search: string): Chart[] {
  if (!search.trim()) return accounts;
  const lower = search.toLowerCase();

  const byId = new Map(accounts.map((a) => [a.id, a]));
  const matched = new Set<string>();

  for (const a of accounts) {
    const nameMatch = a.name?.toLowerCase().includes(lower);
    const numberMatch = a.number?.toLowerCase().includes(lower);
    if (nameMatch || numberMatch) {
      matched.add(a.id as string);
      let parentId = a.parentId;
      while (parentId) {
        matched.add(parentId);
        const parent = byId.get(parentId);
        parentId = parent?.parentId ?? null;
      }
    }
  }

  return accounts.filter((a) => matched.has(a.id as string));
}

function formatCurrency(value: number): string {
  return value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

const ChartOfAccountsTree = memo(
  ({ data, search, ledgerPath }: ChartOfAccountsTreeProps) => {
    const { t } = useLingui();
    useRealtime("journal");
    const settings = useSettings();
    const showBalances = hasAccountingCutover(settings);
    const parentRef = useRef<HTMLDivElement>(null);
    const navigate = useNavigate();
    const [params] = useUrlParams();

    const openLedger = (accountId: string) => {
      if (!ledgerPath) return;
      const qs = params.toString();
      const to = ledgerPath(accountId);
      navigate(qs ? `${to}?${qs}` : to);
    };

    // Radix closes the portalled menu on select, after which the native click
    // lands on the row underneath and fires its onClick (opening the ledger).
    // Suppress that one phantom row click so the chosen menu action wins.
    const suppressRowClickRef = useRef(false);
    const runMenuAction = (action: () => void) => {
      suppressRowClickRef.current = true;
      window.setTimeout(() => {
        suppressRowClickRef.current = false;
      }, 300);
      action();
    };

    const filtered = useMemo(
      () => filterAccounts(data, search),
      [data, search]
    );
    const tree = useMemo(() => accountsToFlatTree(filtered), [filtered]);

    const {
      nodes,
      selected,
      getTreeProps,
      getNodeProps,
      selectNode,
      toggleExpandNode,
      virtualizer
    } = useTree<Chart, undefined>({
      tree,
      parentRef,
      estimatedRowHeight: () => 36,
      isEager: true
    });
    // The role="treeitem" wrappers take the focus, one at a time, so the
    // tree's arrow keys (Right/Left expand and collapse) work from the
    // keyboard.
    const rovingFocus = useRovingTreeFocus({
      selected,
      selectNode,
      getTreeProps,
      parentRef,
      virtualizer
    });

    // A group expands or collapses; an account opens its ledger.
    const activateAccount = (node: FlatTreeItem<Chart>) => {
      selectNode(node.id, false);
      if (node.data.isGroup) {
        toggleExpandNode(node.id);
      } else {
        openLedger(node.data.id as string);
      }
    };
    const nodesById = useMemo(
      () => new Map(tree.map((node) => [node.id, node])),
      [tree]
    );

    return (
      <ScrollArea className="h-[calc(100dvh-var(--header-height)-61px)] w-full">
        <div className="sticky top-0 z-10 flex h-11 items-center pr-4 text-sm font-medium text-foreground/80 border-b border-border bg-card">
          <div className="flex-1 px-4">
            <Trans>Account</Trans>
          </div>
          {showBalances && (
            <span className="w-32 text-right px-4 max-md:w-24 max-md:pl-0">
              {params.get("startDate") ? t`Net Change` : t`Balance`}
            </span>
          )}
        </div>
        <TreeView<Chart>
          tree={tree}
          nodes={nodes}
          getTreeProps={rovingFocus.getTreeProps}
          getNodeProps={(id) => ({
            ...getNodeProps(id),
            ...rovingFocus.getRowProps(id),
            className: treeRowFocusClassName,
            onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
              if (e.target !== e.currentTarget) return;
              if (e.key !== "Enter" && e.key !== " ") return;
              const node = nodesById.get(id);
              if (!node) return;
              e.preventDefault();
              activateAccount(node);
            }
          })}
          virtualizer={virtualizer}
          parentRef={parentRef}
          parentClassName="h-full"
          renderNode={({ node, state }) => {
            const account = node.data;
            const isGroup = account.isGroup;
            const isExpanded = state.expanded;
            // Activity within the selected period (= the drawer's Net Change).
            // With no startDate the range starts at inception, so this is the
            // cumulative balance — the classic chart of accounts view.
            const balance = account.netChange ?? 0;

            return (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- pointer surface of the role="treeitem" wrapper (TreeView getNodeProps), which takes the focus and handles Enter/Space; the arrow keys live on the role="tree" container, and the ledger/actions are real buttons in the row
              <div
                className={cn(
                  "flex h-8 cursor-pointer items-center overflow-hidden pr-4 text-sm group/row max-md:h-11",
                  state.selected
                    ? "bg-muted hover:bg-accent"
                    : "bg-transparent hover:bg-accent",
                  isGroup && "font-semibold"
                )}
                onClick={() => {
                  if (suppressRowClickRef.current) {
                    suppressRowClickRef.current = false;
                    return;
                  }
                  activateAccount(node);
                }}
              >
                {/* Indentation lines */}
                <div className="flex h-9 items-center">
                  {Array.from({ length: node.level }).map((_, index) => (
                    <LevelLine key={index} isSelected={state.selected} />
                  ))}

                  {/* Expand/collapse chevron: a pointer shortcut. From the
                      keyboard, Right/Left on the focused row expand and
                      collapse it. */}
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={
                      node.hasChildren
                        ? isExpanded
                          ? t`Collapse`
                          : t`Expand`
                        : undefined
                    }
                    aria-hidden={node.hasChildren ? undefined : true}
                    className={cn(
                      "flex h-9 w-5 items-center justify-center",
                      node.hasChildren && "hover:bg-accent"
                    )}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleExpandNode(node.id);
                    }}
                  >
                    {node.hasChildren ? (
                      isExpanded ? (
                        <LuChevronDown className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                      ) : (
                        <LuChevronRight className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                      )
                    ) : (
                      <span className="h-9 w-5" />
                    )}
                  </button>
                </div>

                {/* Folder/dot icon */}
                <div className="w-5 h-5 flex items-center justify-center mr-2 shrink-0">
                  {isGroup &&
                    (isExpanded ? (
                      <LuFolderOpen className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <LuFolder className="h-4 w-4 text-muted-foreground" />
                    ))}
                </div>

                {/* Account number + name */}
                <div className="flex flex-1 items-center gap-2 overflow-hidden">
                  {!isGroup && account.number && (
                    <span className="text-muted-foreground shrink-0">
                      {account.number}
                    </span>
                  )}
                  <span className="truncate">{account.name}</span>
                </div>

                {/* Balance */}
                {showBalances &&
                  (isGroup || !ledgerPath ? (
                    <span className="w-32 text-right tabular-nums shrink-0 text-muted-foreground max-md:w-24">
                      {formatCurrency(balance)}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="w-32 max-md:w-24 text-right tabular-nums shrink-0 text-muted-foreground hover:text-foreground hover:underline underline-offset-2 decoration-border"
                      onClick={(e) => {
                        e.stopPropagation();
                        openLedger(account.id as string);
                      }}
                    >
                      {formatCurrency(balance)}
                    </button>
                  ))}

                {/* Actions menu */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={t`Actions`}
                      className="ml-1 shrink-0 rounded-md p-1 md:opacity-0 transition-opacity hover:bg-accent group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 max-md:-mr-3 max-md:flex max-md:size-11 max-md:items-center max-md:justify-center"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <LuEllipsisVertical className="h-3.5 w-3.5 text-muted-foreground max-md:size-5" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {isGroup ? (
                      <>
                        {!account.isSystem && (
                          <DropdownMenuItem
                            shortcut={MENU_ITEM_SHORTCUTS.edit}
                            onClick={() =>
                              runMenuAction(() =>
                                navigate(account.id as string)
                              )
                            }
                          >
                            <LuPencil className="mr-2 h-4 w-4" />
                            <Trans>Edit Group</Trans>
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                          onClick={() =>
                            runMenuAction(() =>
                              navigate(`new-group?parentId=${account.id}`)
                            )
                          }
                        >
                          <LuFolderPlus className="mr-2 h-4 w-4" />
                          <Trans>Add Group</Trans>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() =>
                            runMenuAction(() =>
                              navigate(`new?parentId=${account.id}`)
                            )
                          }
                        >
                          <LuFilePlus className="mr-2 h-4 w-4" />
                          <Trans>Add Account</Trans>
                        </DropdownMenuItem>
                        {!account.isSystem && (
                          <DropdownMenuItem
                            shortcut={MENU_ITEM_SHORTCUTS.delete}
                            className="text-destructive"
                            onClick={() =>
                              runMenuAction(() =>
                                navigate(`delete/${account.id}`)
                              )
                            }
                          >
                            <LuTrash2 className="mr-2 h-4 w-4" />
                            <Trans>Delete</Trans>
                          </DropdownMenuItem>
                        )}
                      </>
                    ) : (
                      <>
                        <DropdownMenuItem
                          shortcut={MENU_ITEM_SHORTCUTS.edit}
                          onClick={() =>
                            runMenuAction(() => navigate(account.id as string))
                          }
                        >
                          <LuPencil className="mr-2 h-4 w-4" />
                          <Trans>Edit</Trans>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          shortcut={MENU_ITEM_SHORTCUTS.delete}
                          className="text-destructive"
                          onClick={() =>
                            runMenuAction(() =>
                              navigate(`delete/${account.id}`)
                            )
                          }
                        >
                          <LuTrash2 className="mr-2 h-4 w-4" />
                          <Trans>Delete</Trans>
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            );
          }}
        />
      </ScrollArea>
    );
  }
);

ChartOfAccountsTree.displayName = "ChartOfAccountsTree";
export default ChartOfAccountsTree;
