// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Quaternion, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import {
  describeOrientation,
  isOrientation,
  resolveOrientations,
  turnOrientation
} from "./orientation";
import { IDENTITY_QUAT, sameOrientation } from "./quat";
import type { AssemblyStep, Quat, Vec3 } from "./types";

type Row = Pick<
  AssemblyStep,
  | "id"
  | "componentNodeIds"
  | "parentStepId"
  | "usedInStepId"
  | "isSubAssembly"
  | "orientation"
>;

const step = (id: string, extra: Partial<Row> = {}): Row => ({
  id,
  componentNodeIds: [id],
  ...extra
});

// 180° about X: the build upside down.
const FLIPPED: Quat = [1, 0, 0, 0];

const benchUpOfModelTop = (q: Quat): Vec3 =>
  new Vector3(0, 0, 1)
    .applyQuaternion(new Quaternion(...q))
    .toArray()
    .map((n) => Math.round(n * 1e6) / 1e6 + 0) as Vec3;

describe("resolveOrientations", () => {
  it("starts a sub-assembly upright, even after the main build flips", () => {
    const resolved = resolveOrientations([
      step("flip", { orientation: FLIPPED }),
      step("member", { parentStepId: "unit" }),
      step("unit", { isSubAssembly: true, componentNodeIds: [] }),
      step("after")
    ]);
    expect(resolved[1]).toEqual({
      orientation: IDENTITY_QUAT,
      sourceStepId: null
    });
    // The header joins the main build, so it plays in the main build's turn.
    expect(resolved[2]?.sourceStepId).toBe("flip");
    expect(resolved[3]?.sourceStepId).toBe("flip");
  });
});

describe("turnOrientation", () => {
  // Camera in front of the build (CAD front is -Y), level with it.
  const front = { position: [0, -10, 0] as Vec3, target: [0, 0, 0] as Vec3 };

  it("a turn and its opposite cancel out", () => {
    const left = turnOrientation(IDENTITY_QUAT, "spinLeft", front);
    const back = turnOrientation(left, "spinRight", front);
    expect(sameOrientation(back, IDENTITY_QUAT)).toBe(true);
  });

  it("tips toward a camera at the side, not the CAD front", () => {
    const side = { position: [10, 0, 5] as Vec3, target: [0, 0, 0] as Vec3 };
    const tipped = turnOrientation(IDENTITY_QUAT, "tipForward", side);
    expect(benchUpOfModelTop(tipped)).toEqual([1, 0, 0]);
  });
});

describe("turnOrientation from a slanted view", () => {
  // A typical editor view: front-right, above the bench.
  const slanted = { position: [6, -10, 7] as Vec3, target: [0, 0, 0] as Vec3 };

  it("two tips equal one flip", () => {
    const once = turnOrientation(IDENTITY_QUAT, "tipForward", slanted);
    const twice = turnOrientation(once, "tipForward", slanted);
    const flipped = turnOrientation(IDENTITY_QUAT, "flip", slanted);
    expect(sameOrientation(twice, flipped)).toBe(true);
  });
});

describe("describeOrientation", () => {
  it("names the pose by where the top points", () => {
    expect(describeOrientation(IDENTITY_QUAT)).toBe("upright");
    expect(describeOrientation(FLIPPED)).toBe("upsideDown");
    const side = new Quaternion().setFromAxisAngle(
      new Vector3(1, 0, 0),
      Math.PI / 2
    );
    expect(describeOrientation([side.x, side.y, side.z, side.w])).toBe(
      "onSide"
    );
  });
});

describe("turnOrientation snapping", () => {
  const front = { position: [0, -100, 0] as Vec3, target: [0, 0, 0] as Vec3 };
  const aboutZ = (angle: number): Quat => {
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), angle);
    return [q.x, q.y, q.z, q.w];
  };

  it("lands a nearly right-angle start exactly on a right angle", () => {
    const turned = turnOrientation(
      aboutZ(Math.PI / 2 + Math.PI / 180),
      "spinLeft",
      front
    );
    expect(sameOrientation(turned, IDENTITY_QUAT)).toBe(true);
  });
});

describe("isOrientation", () => {
  it("accepts a unit quaternion and rejects the rest", () => {
    expect(isOrientation([0, 0, 0, 1])).toBe(true);
    expect(isOrientation([0, 0, 0, 2])).toBe(false);
    expect(isOrientation([1, 2, 3])).toBe(false);
    expect(isOrientation(null)).toBe(false);
  });
});
