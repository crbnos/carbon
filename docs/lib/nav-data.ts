// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import raw from "./nav-data.generated";
import type { ToolClass } from "./tools-data";

// The API sidebar's trees. They are a module, not props: a client component's props
// are serialized into every page, and the whole catalog cost 580 KB per API page.

export interface NavModule {
  name: string;
  slug: string;
  resources: {
    name: string;
    slug: string;
    module: string;
    kind: "table" | "view";
    endpoints: { id: string; method: string; title: string }[];
  }[];
}

export interface ToolNavModule {
  name: string;
  slug: string;
  tools: { name: string; slug: string; classification: ToolClass }[];
}

const navData = raw as { operations: ToolNavModule[]; resources: NavModule[] };

export const operationsNavTree = navData.operations;
export const resourcesNavTree = navData.resources;
