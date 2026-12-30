// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { type AiSettingsContext, previewAiSettings } from "./preview";

const context: AiSettingsContext = {
  savedKeys: [],
  instanceModel: { provider: "openai", model: "gpt-6-luna" },
  controlled: false,
  gates: { AI_AGENT: true }
};

describe("previewAiSettings", () => {
  it("counts a provider whose key is saved as set up, though the form never holds the key", () => {
    // The form as the drawer loads it: the switch is on, the key field empty.
    const form = { anthropicEnabled: "true", anthropicApiKey: "" };

    expect(
      previewAiSettings(form, {
        ...context,
        savedKeys: ["anthropic"]
      }).choose("documentExtraction")
    ).toEqual({
      kind: "model",
      ref: { provider: "anthropic", model: "claude-sonnet-5-6" },
      keySource: "company"
    });
    expect(
      previewAiSettings(form, context).choose("documentExtraction")
    ).toMatchObject({ kind: "model", keySource: "instance" });
  });
});
