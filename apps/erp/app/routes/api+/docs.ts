// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Ratelimit, redis } from "@carbon/kv";
import { cachedClientLoader, RefreshRate } from "@carbon/query/cache";
import { getClientIp } from "@carbon/utils/headers";
import { data, type LoaderFunctionArgs } from "react-router";

import { DAY_CACHE_HEADERS } from "~/modules/shared/shared.service";

export async function loader({ request }: LoaderFunctionArgs) {
  const ip = getClientIp(request) ?? "127.0.0.1";
  const ratelimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(20, "1 h"),
    analytics: true
  });
  const { success } = await ratelimit.limit(`docs:${ip}`);

  if (!success) {
    throw data({ error: "Rate limit exceeded" }, { status: 429 });
  }

  // Fixed until the next deploy, and the limit above is 20 an hour. Loaded
  // here rather than at module scope: the schema is ~6 MB of source, and the
  // dev server evaluates every route module up front.
  const { default: swaggerDocsSchema } =
    await import("@carbon/database/swagger-docs-schema");
  return data(swaggerDocsSchema, { headers: DAY_CACHE_HEADERS });
}

export const clientLoader = cachedClientLoader<typeof loader>({
  staleTime: RefreshRate.Never
});
