// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCallback, type ReactNode, type RefObject } from "react";
import { useVirtualRows } from "~/components/Table/useVirtualRows";

export function VirtualOperationList({
  ids,
  activeId,
  viewportRef,
  children
}: {
  ids: string[];
  activeId?: string;
  viewportRef: RefObject<HTMLDivElement>;
  children: (index: number) => ReactNode;
}) {
  // Each mounted sortable retains a slice of the column ids. Keep the drag
  // source registered when auto-scrolling takes it outside the visible rows.
  const activeIndex = activeId === undefined ? -1 : ids.indexOf(activeId);
  const { virtualizer, renderRows } = useVirtualRows({
    count: ids.length,
    getScrollElement: () => viewportRef.current,
    getItemKey: useCallback((index: number) => ids[index], [ids]),
    estimateSize: () => 240,
    overscan: 4,
    initialHeight: 900,
    keepIndex: useCallback(() => activeIndex, [activeIndex])
  });

  return (
    <>
      {renderRows(
        (index) => (
          <div
            key={ids[index]}
            data-index={index}
            ref={virtualizer.measureElement}
            className="pb-2"
          >
            {children(index)}
          </div>
        ),
        (key, height) => (
          <div key={key} aria-hidden style={{ height }} />
        )
      )}
    </>
  );
}
