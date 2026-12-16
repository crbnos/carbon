// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  Active,
  ClientRect,
  Collision,
  CollisionDetection,
  DroppableContainer
} from "@dnd-kit/core";
import { describe, expect, it } from "vitest";
import { hasDraggableData, kanbanCollisionDetection } from "./utils";

type Target = {
  id: string;
  type: "item" | "column";
  rect: ClientRect;
};

const rect = (
  left: number,
  top: number,
  width: number,
  height: number
): ClientRect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height
});

function targetContainer(target: Target): DroppableContainer {
  return {
    id: target.id,
    key: target.id,
    disabled: false,
    data: { current: { type: target.type } },
    node: { current: null },
    rect: { current: target.rect }
  };
}

function detect(
  activeType: "item" | "column",
  collisionRect: ClientRect,
  targets: readonly Target[]
): Collision[] {
  const active = {
    id: "active",
    data: { current: { type: activeType } },
    rect: {
      current: { initial: collisionRect, translated: collisionRect }
    }
  } as Active;
  const droppableContainers = targets.map(targetContainer);
  const droppableRects = new Map(
    targets.map((target) => [target.id, target.rect])
  );

  return (kanbanCollisionDetection as CollisionDetection)({
    active,
    collisionRect,
    droppableRects,
    droppableContainers,
    pointerCoordinates: null
  });
}

describe("Kanban drag utilities", () => {
  it("accepts the actual lowercase drag metadata", () => {
    expect(
      hasDraggableData({
        id: "item-1",
        data: { current: { type: "item", item: {} } }
      } as any)
    ).toBe(true);
    expect(
      hasDraggableData({
        id: "column-1",
        data: { current: { type: "column", column: {} } }
      } as any)
    ).toBe(true);
    expect(
      hasDraggableData({
        id: "column-1",
        data: { current: { type: "Column", column: {} } }
      } as any)
    ).toBe(false);
  });

  it("prefers an intersecting card over its parent column", () => {
    const collisions = detect("item", rect(50, 50, 40, 40), [
      { id: "column-a", type: "column", rect: rect(0, 0, 200, 200) },
      { id: "item-a", type: "item", rect: rect(40, 40, 60, 60) }
    ]);

    expect(collisions.map(({ id }) => id)).toEqual(["item-a"]);
  });

  it("does not choose a nearby sibling for a no-motion drag", () => {
    const collisions = detect("item", rect(50, 50, 40, 40), [
      { id: "active", type: "item", rect: rect(50, 50, 40, 40) },
      { id: "sibling", type: "item", rect: rect(95, 50, 40, 40) },
      { id: "column-a", type: "column", rect: rect(0, 0, 200, 200) }
    ]);

    expect(collisions.map(({ id }) => id)).toEqual(["column-a"]);
  });

  it("keeps column dragging over a real column working", () => {
    const collisions = detect("column", rect(250, 50, 40, 40), [
      { id: "column-a", type: "column", rect: rect(0, 0, 200, 200) },
      { id: "column-b", type: "column", rect: rect(200, 0, 200, 200) },
      { id: "item-b", type: "item", rect: rect(220, 40, 80, 80) }
    ]);

    expect(collisions.map(({ id }) => id)).toEqual(["column-b"]);
  });
});
