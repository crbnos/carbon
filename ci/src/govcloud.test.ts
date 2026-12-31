// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import assert from "node:assert/strict";
import { test } from "node:test";

import { isGovCloudPaused } from "./govcloud";

test("pauses an aws workspace unless GOVCLOUD_DEPLOYS is exactly true", () => {
  for (const value of [undefined, "", "false", "TRUE"]) {
    assert.equal(isGovCloudPaused({ aws: true }, value), true);
  }
  assert.equal(isGovCloudPaused({ aws: true }, "true"), false);
});

test("never pauses a workspace that is not on aws", () => {
  assert.equal(isGovCloudPaused({ aws: false }, undefined), false);
  assert.equal(isGovCloudPaused({ aws: false }, "true"), false);
});
