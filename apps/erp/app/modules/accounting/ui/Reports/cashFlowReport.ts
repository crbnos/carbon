// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  CashFlowLineItem,
  CashFlowStatementResult
} from "@carbon/database/cash-flow";
import { round } from "@carbon/database/precision";
import type { FlatTree, FlatTreeItem } from "~/components/TreeView";

export type CashFlowLabels = {
  operatingActivities: string;
  netIncome: string;
  nonCashAdjustments: string;
  workingCapital: string;
  netCashFromOperating: string;
  investingActivities: string;
  netCashFromInvesting: string;
  financingActivities: string;
  netCashFromFinancing: string;
  fxEffectOnCash: string;
  cashSummary: string;
  netChangeInCash: string;
  beginningCash: string;
  endingCash: string;
};

export type CashFlowRowPresentation =
  | "section"
  | "subsection"
  | "account"
  | "computed"
  | "subtotal"
  | "summary"
  | "bottomLine";

export type CashFlowTotalMode = "sum" | "beginning" | "ending";

export type CashFlowTreeRow = {
  id: string;
  accountId: string | null;
  number: string | null;
  name: string;
  presentation: CashFlowRowPresentation;
  values: Record<string, number>;
  totalMode: CashFlowTotalMode;
};

/**
 * Computes the trailing Total column value for a row across ordered period
 * keys: flow lines sum across periods, Beginning Cash takes the first period's
 * beginning balance, and Ending Cash / Cash accounts take the last period's
 * ending balance.
 */
export function cashFlowRowTotal(
  row: Pick<CashFlowTreeRow, "values" | "totalMode">,
  bucketKeys: readonly string[]
): number {
  if (bucketKeys.length === 0) return 0;
  if (row.totalMode === "beginning") {
    return row.values[bucketKeys[0]!] ?? 0;
  }
  if (row.totalMode === "ending") {
    return row.values[bucketKeys[bucketKeys.length - 1]!] ?? 0;
  }
  let sum = 0;
  for (const key of bucketKeys) {
    sum += row.values[key] ?? 0;
  }
  return round(sum);
}

type TreeDraftNode = {
  id: string;
  data: CashFlowTreeRow;
  children?: TreeDraftNode[];
};

function accountNode(
  line: CashFlowLineItem,
  totalMode: CashFlowTotalMode
): TreeDraftNode {
  return {
    id: line.id,
    data: {
      id: line.id,
      accountId: line.accountId,
      number: line.number,
      name: line.name,
      presentation: "account",
      values: line.values,
      totalMode
    }
  };
}

function filterDraftTree(
  nodes: TreeDraftNode[],
  lowerSearch: string
): TreeDraftNode[] {
  if (!lowerSearch) return nodes;
  const result: TreeDraftNode[] = [];
  for (const node of nodes) {
    const selfMatches =
      node.data.name.toLowerCase().includes(lowerSearch) ||
      (node.data.number?.toLowerCase().includes(lowerSearch) ?? false);
    if (selfMatches) {
      result.push(node);
      continue;
    }
    if (node.children?.length) {
      const matchingChildren = filterDraftTree(node.children, lowerSearch);
      if (matchingChildren.length > 0) {
        result.push({ ...node, children: matchingChildren });
      }
    }
  }
  return result;
}

/**
 * Builds the flat collapsible GAAP Statement of Cash Flows tree shared by
 * `CashFlowStatementTree` and `exportCashFlowStatement`.
 */
export function buildCashFlowTree(
  statement: CashFlowStatementResult,
  labels: CashFlowLabels,
  search = ""
): FlatTree<CashFlowTreeRow> {
  const nonCashSub = statement.sections.operating.subSections?.find(
    (sub) => sub.key === "nonCashAdjustments"
  );
  const workingCapitalSub = statement.sections.operating.subSections?.find(
    (sub) => sub.key === "workingCapital"
  );

  const operatingChildren: TreeDraftNode[] = [
    {
      id: "cash-flow:net-income",
      data: {
        id: "cash-flow:net-income",
        accountId: null,
        number: null,
        name: labels.netIncome,
        presentation: "computed",
        values: statement.netIncome,
        totalMode: "sum"
      }
    }
  ];

  if (nonCashSub && nonCashSub.lines.length > 0) {
    operatingChildren.push({
      id: "subsection:non-cash",
      data: {
        id: "subsection:non-cash",
        accountId: null,
        number: null,
        name: labels.nonCashAdjustments,
        presentation: "subsection",
        values: statement.nonCashAdjustmentsTotal,
        totalMode: "sum"
      },
      children: nonCashSub.lines.map((line) => accountNode(line, "sum"))
    });
  }

  if (workingCapitalSub && workingCapitalSub.lines.length > 0) {
    operatingChildren.push({
      id: "subsection:working-capital",
      data: {
        id: "subsection:working-capital",
        accountId: null,
        number: null,
        name: labels.workingCapital,
        presentation: "subsection",
        values: statement.workingCapitalTotal,
        totalMode: "sum"
      },
      children: workingCapitalSub.lines.map((line) => accountNode(line, "sum"))
    });
  }

  operatingChildren.push({
    id: "subtotal:operating",
    data: {
      id: "subtotal:operating",
      accountId: null,
      number: null,
      name: labels.netCashFromOperating,
      presentation: "subtotal",
      values: statement.operatingTotal,
      totalMode: "sum"
    }
  });

  const investingChildren: TreeDraftNode[] = [
    ...statement.sections.investing.lines.map((line) =>
      accountNode(line, "sum")
    ),
    {
      id: "subtotal:investing",
      data: {
        id: "subtotal:investing",
        accountId: null,
        number: null,
        name: labels.netCashFromInvesting,
        presentation: "subtotal",
        values: statement.investingTotal,
        totalMode: "sum"
      }
    }
  ];

  const financingChildren: TreeDraftNode[] = [
    ...statement.sections.financing.lines.map((line) =>
      accountNode(line, "sum")
    ),
    {
      id: "subtotal:financing",
      data: {
        id: "subtotal:financing",
        accountId: null,
        number: null,
        name: labels.netCashFromFinancing,
        presentation: "subtotal",
        values: statement.financingTotal,
        totalMode: "sum"
      }
    }
  ];

  const cashSummaryChildren: TreeDraftNode[] = [
    {
      id: "summary:net-change",
      data: {
        id: "summary:net-change",
        accountId: null,
        number: null,
        name: labels.netChangeInCash,
        presentation: "summary",
        values: statement.netChangeInCash,
        totalMode: "sum"
      }
    },
    {
      id: "summary:beginning-cash",
      data: {
        id: "summary:beginning-cash",
        accountId: null,
        number: null,
        name: labels.beginningCash,
        presentation: "summary",
        values: statement.beginningCash,
        totalMode: "beginning"
      }
    },
    ...statement.cashAccounts.map((line) => accountNode(line, "ending")),
    {
      id: "summary:ending-cash",
      data: {
        id: "summary:ending-cash",
        accountId: null,
        number: null,
        name: labels.endingCash,
        presentation: "bottomLine",
        values: statement.endingCash,
        totalMode: "ending"
      }
    }
  ];

  const roots: TreeDraftNode[] = [
    {
      id: "section:operating",
      data: {
        id: "section:operating",
        accountId: null,
        number: null,
        name: labels.operatingActivities,
        presentation: "section",
        values: statement.operatingTotal,
        totalMode: "sum"
      },
      children: operatingChildren
    },
    {
      id: "section:investing",
      data: {
        id: "section:investing",
        accountId: null,
        number: null,
        name: labels.investingActivities,
        presentation: "section",
        values: statement.investingTotal,
        totalMode: "sum"
      },
      children: investingChildren
    },
    {
      id: "section:financing",
      data: {
        id: "section:financing",
        accountId: null,
        number: null,
        name: labels.financingActivities,
        presentation: "section",
        values: statement.financingTotal,
        totalMode: "sum"
      },
      children: financingChildren
    }
  ];

  if (statement.showFxEffect) {
    roots.push({
      id: "summary:fx-effect",
      data: {
        id: "summary:fx-effect",
        accountId: null,
        number: null,
        name: labels.fxEffectOnCash,
        presentation: "summary",
        values: statement.fxEffectOnCash,
        totalMode: "sum"
      }
    });
  }

  roots.push({
    id: "section:cash-summary",
    data: {
      id: "section:cash-summary",
      accountId: null,
      number: null,
      name: labels.cashSummary,
      presentation: "section",
      values: statement.endingCash,
      totalMode: "ending"
    },
    children: cashSummaryChildren
  });

  const filteredRoots = filterDraftTree(roots, search.trim().toLowerCase());
  const flat: FlatTree<CashFlowTreeRow> = [];

  function walk(
    nodes: TreeDraftNode[],
    parentId: string | undefined,
    level: number
  ) {
    for (const node of nodes) {
      const childIds = node.children?.map((child) => child.id) ?? [];
      const item: FlatTreeItem<CashFlowTreeRow> = {
        id: node.id,
        parentId,
        children: childIds,
        hasChildren: childIds.length > 0,
        level,
        data: node.data
      };
      flat.push(item);
      if (node.children?.length) {
        walk(node.children, node.id, level + 1);
      }
    }
  }

  walk(filteredRoots, undefined, 0);
  return flat;
}
