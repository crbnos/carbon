// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** An operation's name split for display: `getJobs` → `get` + `Jobs`. */
export function splitOperationName(label: string): {
  verb: string;
  entity: string;
} {
  const at = label.search(/[A-Z]/);
  return at <= 0
    ? { verb: label, entity: "" }
    : { verb: label.slice(0, at), entity: label.slice(at) };
}

/**
 * Display name for an operation: the callable name minus its `{module}_` prefix.
 * Every surface that shows an operation already states its module — the sidebar
 * groups by it, the detail page breadcrumbs it — so the prefix is redundant noise on
 * an already-long identifier. The FULL name stays wherever it is callable (the
 * MCP call tool snippet, the page title) since that is the string you actually send.
 */
export function operationLabel(name: string, moduleSlug: string): string {
  return name.startsWith(`${moduleSlug}_`)
    ? name.slice(moduleSlug.length + 1)
    : name;
}
