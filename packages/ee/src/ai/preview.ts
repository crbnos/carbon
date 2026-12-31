// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Client-safe: the AI settings drawer runs it on every change of the form.

import {
  type AiGates,
  type Choice,
  chooseModel,
  firstProviderDefault
} from "@carbon/ai/choose";
import type { AiFeature, AiProviderId, ModelRef } from "@carbon/ai/features";
import { parseAiSettings } from "./settings";

/**
 * What the drawer needs from the server to show which model each feature
 * will use. It holds no secret: only which providers have a saved key.
 */
export type AiSettingsContext = {
  savedKeys: AiProviderId[];
  /** The model of this server's key, or null when it has none. */
  instanceModel: ModelRef | null;
  controlled: boolean;
  gates: AiGates;
};

export type AiSettingsPreview = {
  /** The model an empty Smart or Fast field uses. */
  providerDefault: ModelRef | null;
  /** The model a feature uses once the form is saved, or why it is off. */
  choose: (feature: AiFeature) => Choice;
};

// A saved key never reaches the browser, so its field is empty there. This
// stands in for it, so the provider counts as set up. It is never sent.
const SAVED_KEY = "saved";

/** The settings as the form holds them now, as the server will read them once saved. */
export function previewAiSettings(
  values: Record<string, unknown>,
  context: AiSettingsContext
): AiSettingsPreview {
  const withSavedKeys = { ...values };
  for (const provider of context.savedKeys) {
    const field = `${provider}ApiKey`;
    const typed = withSavedKeys[field];
    if (typeof typed !== "string" || !typed.trim()) {
      withSavedKeys[field] = SAVED_KEY;
    }
  }

  const company = parseAiSettings(withSavedKeys);
  return {
    providerDefault: firstProviderDefault(company),
    choose: (feature) =>
      chooseModel(feature, {
        company,
        instanceModel: context.instanceModel,
        controlled: context.controlled,
        gates: context.gates
      })
  };
}
