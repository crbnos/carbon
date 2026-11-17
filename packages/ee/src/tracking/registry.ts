// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { shippoTrackingProvider } from "../shippo/provider";
import type { TrackingProvider } from "./types";

/**
 * Integration id → tracking provider. The one place a tracking provider is
 * named: the webhook route (`/api/webhook/tracking/<id>/<companyId>`) and the
 * registration after posting find providers here. A new provider is an
 * adapter, an integration card and an entry here.
 */
export const TRACKING_PROVIDERS = {
  shippo: shippoTrackingProvider
} satisfies Record<string, TrackingProvider>;

export type TrackingProviderId = keyof typeof TRACKING_PROVIDERS;

export const TRACKING_PROVIDER_IDS = Object.keys(
  TRACKING_PROVIDERS
) as TrackingProviderId[];

export function isTrackingProviderId(id: string): id is TrackingProviderId {
  return Object.hasOwn(TRACKING_PROVIDERS, id);
}

export function getTrackingProvider(id: string): TrackingProvider | null {
  return isTrackingProviderId(id) ? TRACKING_PROVIDERS[id] : null;
}
