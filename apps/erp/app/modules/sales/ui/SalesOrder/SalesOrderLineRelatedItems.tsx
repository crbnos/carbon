// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  Count,
  cn,
  HStack,
  Input,
  InputGroup,
  InputLeftElement,
  VStack
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuChevronRight, LuSearch, LuTruck } from "react-icons/lu";
import { Hyperlink, MethodIcon } from "~/components";
import { LevelLine } from "~/components/TreeView";
import { path } from "~/utils/path";

/**
 * The jobs and shipments that name one sales order line. A shipment appears
 * once for each of its shipment lines naming the line.
 */
export type SalesOrderLineRecords = {
  jobs: { id: string; jobId: string }[];
  shipments: {
    id: string;
    shipmentId: string;
    status: Database["public"]["Enums"]["shipmentStatus"];
    shippedQuantity: number;
  }[];
};

type RelatedItem = {
  id: string;
  documentReadableId: string;
  documentId?: string;
};

type RelatedItemNode = {
  key: "jobs" | "shipments";
  name: string;
  module: string;
  children: RelatedItem[];
};

/** The line's jobs, and each shipment that shipped some of it. */
function getRelatedItemNodes(
  records: SalesOrderLineRecords | undefined
): RelatedItemNode[] {
  const shipped = new Map<string, RelatedItem>();
  for (const shipment of records?.shipments ?? []) {
    if (shipment.shippedQuantity <= 0 || shipped.has(shipment.id)) continue;
    shipped.set(shipment.id, {
      id: shipment.id,
      documentReadableId: shipment.shipmentId,
      documentId: shipment.id
    });
  }
  return [
    {
      key: "jobs",
      name: "Jobs",
      module: "production",
      children: (records?.jobs ?? []).map((job) => ({
        id: job.id,
        documentReadableId: job.jobId,
        documentId: job.id
      }))
    },
    {
      key: "shipments",
      name: "Shipments",
      module: "inventory",
      children: [...shipped.values()]
    }
  ];
}

export function RelatedItems({
  records,
  isLoading,
  isSearchExpanded
}: {
  records: SalesOrderLineRecords | undefined;
  isLoading: boolean;
  isSearchExpanded: boolean;
}) {
  if (isLoading) {
    return (
      <div className="p-2 text-sm text-muted-foreground">
        Loading related items...
      </div>
    );
  }

  return (
    <SalesOrderLineRelatedItems
      relatedItems={getRelatedItemNodes(records)}
      isSearchExpanded={isSearchExpanded}
    />
  );
}

type SalesOrderLineRelatedItemsProps = {
  relatedItems: RelatedItemNode[];
  isSearchExpanded: boolean;
};

// Component to display related items tree for a sales order line
function SalesOrderLineRelatedItems({
  relatedItems,
  isSearchExpanded
}: SalesOrderLineRelatedItemsProps) {
  const { t } = useLingui();
  const [filterText, setFilterText] = useState("");

  return (
    <VStack className="w-full p-2">
      {isSearchExpanded && (
        <HStack className="w-full pb-2">
          <InputGroup size="sm" className="flex flex-grow">
            <InputLeftElement>
              <LuSearch className="h-4 w-4" />
            </InputLeftElement>
            <Input
              aria-label={t`Search related items`}
              placeholder={t`Search related items...`}
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
          </InputGroup>
        </HStack>
      )}
      <VStack spacing={0} className="w-full">
        {relatedItems.map((node) => (
          <RelatedItemTreeNode
            key={node.key}
            node={node}
            filterText={filterText}
          />
        ))}
      </VStack>
    </VStack>
  );
}

// Component to display a node in the related items tree
function RelatedItemTreeNode({
  node,
  filterText
}: {
  node: RelatedItemNode;
  filterText: string;
}) {
  const [isExpanded, setIsExpanded] = useState(true);

  const filteredChildren = node.children.filter((child) =>
    child.documentReadableId.toLowerCase().includes(filterText.toLowerCase())
  );

  return (
    <>
      <button
        type="button"
        aria-expanded={isExpanded}
        className="flex h-8 cursor-pointer items-center overflow-hidden rounded-sm px-2 gap-2 text-sm hover:bg-accent w-full font-medium"
        onClick={(e) => {
          e.stopPropagation();
          setIsExpanded(!isExpanded);
        }}
      >
        <div className="h-8 w-4 flex items-center justify-center">
          <LuChevronRight className={cn("size-4", isExpanded && "rotate-90")} />
        </div>
        <div className="flex flex-grow items-center justify-between gap-2">
          <span>{node.name}</span>
          {filteredChildren.length > 0 && (
            <Count count={filteredChildren.length} />
          )}
        </div>
      </button>
      {isExpanded && (
        <div className="flex flex-col w-full">
          {filteredChildren.length === 0 ? (
            <div className="flex h-8 items-center overflow-hidden rounded-sm px-2 gap-4">
              <LevelLine isSelected={false} />
              <div className="text-xs text-muted-foreground">
                No {node.name.toLowerCase()} found
              </div>
            </div>
          ) : (
            filteredChildren.map((child) => (
              <RelatedItemLink
                key={child.id}
                item={child}
                nodeType={node.key}
              />
            ))
          )}
        </div>
      )}
    </>
  );
}

// Component to display a link to a related item
function RelatedItemLink({
  item,
  nodeType
}: {
  item: RelatedItem;
  nodeType: "jobs" | "shipments";
}) {
  const getLinkForItem = (): string => {
    switch (nodeType) {
      case "jobs":
        return item.documentId ? path.to.job(item.documentId) : "#";
      case "shipments":
        return item.documentId ? path.to.shipment(item.documentId) : "#";
      default:
        return "#";
    }
  };

  const getIcon = () => {
    switch (nodeType) {
      case "jobs":
        return <MethodIcon type="Make to Order" />;
      case "shipments":
        return <LuTruck className="text-indigo-600" />;
      default:
        return null;
    }
  };

  return (
    <Hyperlink
      to={getLinkForItem()}
      className="flex h-8 cursor-pointer items-center overflow-hidden rounded-sm px-1 gap-3 text-sm hover:bg-accent w-full font-medium whitespace-nowrap"
    >
      <LevelLine isSelected={false} className="mr-1" />
      <div className="mr-1">{getIcon()}</div>
      <span className="truncate">{item.documentReadableId}</span>
    </Hyperlink>
  );
}
