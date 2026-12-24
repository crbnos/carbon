// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import * as cookie from "cookie";
import {
  JOB_SORT_PARAM,
  jobSorts,
  parseJobSort,
  type JobSort
} from "#/utils/jobSort";

const COOKIE_NAME = "mes-jobs-sort";

/**
 * The URL's sort, else the last one picked in this browser, else the first.
 * `cookie` is set when the URL's pick has to be remembered.
 */
export function resolveJobSort(request: Request): {
  sort: JobSort;
  cookie: string | null;
} {
  const picked = parseJobSort(
    new URL(request.url).searchParams.get(JOB_SORT_PARAM)
  );
  const saved = parseJobSort(
    cookie.parse(request.headers.get("cookie") ?? "")[COOKIE_NAME]
  );
  return {
    sort: picked ?? saved ?? jobSorts[0],
    cookie:
      picked && picked !== saved
        ? cookie.serialize(COOKIE_NAME, picked, {
            path: "/",
            maxAge: 31536000,
            httpOnly: true,
            sameSite: "lax"
          })
        : null
  };
}
