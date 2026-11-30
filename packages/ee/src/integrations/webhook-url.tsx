// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { ComponentProps } from "react";
import { lazy, Suspense } from "react";

// Lazy: the server loads every integration's config to read the registry, and
// this would load @carbon/react with it.
const WebhookUrlInput = lazy(() => import("./webhook-url-input"));

/** The webhook URL to paste into the provider, with a copy button. */
export function WebhookUrl(props: ComponentProps<typeof WebhookUrlInput>) {
  return (
    <Suspense fallback={<div className="h-10 mb-8" />}>
      <WebhookUrlInput {...props} />
    </Suspense>
  );
}
