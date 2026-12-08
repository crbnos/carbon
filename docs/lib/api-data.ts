// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import raw from "./api-data.generated";
import type { ApiData, ApiModule, ApiResource } from "./api-types";

export const apiData = raw as ApiData;
export const apiModules: ApiModule[] = apiData.modules;
export const apiBase: string = apiData.base;

export function getResource(
  moduleSlug: string,
  resourceSlug: string
): { module: ApiModule; resource: ApiResource } | null {
  const module = apiModules.find((m) => m.slug === moduleSlug);
  const resource = module?.resources.find((r) => r.slug === resourceSlug);
  if (!module || !resource) return null;
  return { module, resource };
}

export function allResourceParams(): { module: string; resource: string }[] {
  return apiModules.flatMap((m) =>
    m.resources.map((r) => ({ module: m.slug, resource: r.slug }))
  );
}

export const firstResourcePath: string = (() => {
  const m = apiModules[0];
  const r = m?.resources[0];
  return m && r ? `/api/data/${m.slug}/${r.slug}` : "/api/data";
})();
