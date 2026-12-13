// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type {
  ActivityInput,
  ActivityOutput,
  TrackedEntity
} from "~/modules/inventory/types";
import { clusterEntities, sharedMemberAttributes } from "./cluster";

type EntityOverrides = Partial<
  Pick<
    TrackedEntity,
    | "id"
    | "readableId"
    | "quantity"
    | "status"
    | "itemId"
    | "sourceDocumentReadableId"
  >
>;

const entity = (id: string, over: EntityOverrides = {}): TrackedEntity =>
  ({
    id,
    readableId: id,
    quantity: 1,
    status: "Available",
    itemId: "PART-1",
    sourceDocumentReadableId: "PART-1",
    ...over
  }) as TrackedEntity;

const output = (activityId: string, entityId: string, quantity = 1) =>
  ({
    trackedActivityId: activityId,
    trackedEntityId: entityId,
    quantity
  }) satisfies ActivityOutput;

/** Every entity is a single-state candidate unless a test says otherwise. */
const allEligible = (entities: TrackedEntity[]) =>
  new Set(entities.map((e) => e.id));

const run = (
  entities: TrackedEntity[],
  inputs: ActivityInput[],
  outputs: ActivityOutput[],
  opts: Partial<Parameters<typeof clusterEntities>[1]> = {}
) =>
  clusterEntities(
    { entities, inputs, outputs },
    { eligibleIds: allEligible(entities), ...opts }
  );

describe("clusterEntities", () => {
  it("clusters 3 siblings produced by the same job", () => {
    const entities = ["S1", "S2", "S3"].map((id) => entity(id));
    const { clusters, memberToCluster } = run(
      entities,
      [],
      entities.map((e) => output("JOB", e.id))
    );

    expect(clusters).toHaveLength(1);
    expect(clusters[0].members.map((m) => m.id)).toEqual(["S1", "S2", "S3"]);
    expect(clusters[0].readableIdRange).toEqual(["S1", "S3"]);
    expect(clusters[0].signature).toEqual([
      { activityId: "JOB", side: "output" }
    ]);
    expect(memberToCluster).toEqual({
      S1: clusters[0].id,
      S2: clusters[0].id,
      S3: clusters[0].id
    });
  });

  it("leaves 2 siblings ungrouped — below the threshold", () => {
    const entities = ["S1", "S2"].map((id) => entity(id));
    const { clusters, memberToCluster } = run(
      entities,
      [],
      entities.map((e) => output("JOB", e.id))
    );

    expect(clusters).toEqual([]);
    expect(memberToCluster).toEqual({});
  });

  it("never merges different items that share a sourceDocumentReadableId", () => {
    // `sourceDocumentReadableId` is a denormalised display string kept in sync
    // by a trigger; `itemId` is the identity. The documented rule is "same
    // item", so a stale or colliding display string must not merge two items.
    const entities = [
      entity("A1", { itemId: "PART-A", sourceDocumentReadableId: "SHARED" }),
      entity("A2", { itemId: "PART-A", sourceDocumentReadableId: "SHARED" }),
      entity("A3", { itemId: "PART-A", sourceDocumentReadableId: "SHARED" }),
      entity("B1", { itemId: "PART-B", sourceDocumentReadableId: "SHARED" }),
      entity("B2", { itemId: "PART-B", sourceDocumentReadableId: "SHARED" }),
      entity("B3", { itemId: "PART-B", sourceDocumentReadableId: "SHARED" })
    ];
    const { clusters } = run(
      entities,
      [],
      entities.map((e) => output("JOB", e.id))
    );

    expect(clusters).toHaveLength(2);
    for (const c of clusters) expect(c.members).toHaveLength(3);
  });

  it("never clusters quantity != 1 — post-flip batch fragments stay individual", () => {
    const entities = [
      entity("L1", { quantity: 12 }),
      entity("L2", { quantity: 12 }),
      entity("L3", { quantity: 12 })
    ];
    const { clusters } = run(
      entities,
      [],
      entities.map((e) => output("JOB", e.id))
    );

    expect(clusters).toEqual([]);
  });

  it("skips entities with no edges", () => {
    const entities = ["S1", "S2", "S3"].map((id) => entity(id));
    const { clusters } = run(entities, [], []);

    expect(clusters).toEqual([]);
  });

  it("ignores duplicate entity rows in the payload", () => {
    const entities = [entity("S1"), entity("S1"), entity("S2"), entity("S3")];
    const { clusters } = run(
      entities,
      [],
      [output("JOB", "S1"), output("JOB", "S2"), output("JOB", "S3")]
    );

    expect(clusters).toHaveLength(1);
    expect(clusters[0].members.map((m) => m.id)).toEqual(["S1", "S2", "S3"]);
  });
});

describe("sharedMemberAttributes", () => {
  const withAttributes = (id: string, attributes: Record<string, unknown>) =>
    ({ id, attributes }) as Pick<TrackedEntity, "id" | "attributes">;

  it("keeps the values every serial on a receipt line shares", () => {
    const entities = [
      withAttributes("S1", {
        Receipt: "R1",
        "Receipt Line Index": 0,
        "Heat Number": "H-42",
        Certified: true
      }),
      withAttributes("S2", {
        Receipt: "R1",
        "Receipt Line Index": 1,
        "Heat Number": "H-42",
        Certified: true
      })
    ];

    expect(
      sharedMemberAttributes([{ id: "S1" }, { id: "S2" }], entities)
    ).toEqual({ Receipt: "R1", "Heat Number": "H-42", Certified: true });
  });

  it("shares nothing when a member is not in the payload", () => {
    const entities = [withAttributes("S1", { Coating: "Zinc" })];

    expect(
      sharedMemberAttributes([{ id: "S1" }, { id: "S2" }], entities)
    ).toEqual({});
  });
});
