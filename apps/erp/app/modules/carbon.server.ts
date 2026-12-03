// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Registers the ERP's router, operation context, loader refusal and postings
// with `@carbon/auth` and `@carbon/api`. Imported once, by entry.server.

import { type Api, registerCarbon } from "@carbon/api/carbon.server";
import { registerPostings } from "@carbon/api/postings.server";
import { registerLoaderRefusal } from "@carbon/auth/auth.server";
import { postings } from "./postings.server";
import { type Router, router } from "./router.server";
import { serviceContext } from "./service-context.server";

declare module "@carbon/auth/auth.server" {
  interface Register {
    api: Api<Router>;
  }
}

registerCarbon({ router, context: serviceContext });
registerPostings(postings);
// A refused page link answers 403 in place; the shell's boundary shows why.
registerLoaderRefusal("in-place");
