// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readFileSync } from "node:fs";
import * as path from "node:path";
import { type CallExpression, isObjectLiteralExpression } from "typescript/ast";
import { propertyOf } from "./program";

const genericFilterCache = new Map<string, Set<string>>();

/** The functions of a service file that call `setGenericQueryFilters`. */
function genericFilterFunctions(serviceFile: string): Set<string> {
  let names = genericFilterCache.get(serviceFile);
  if (names) return names;
  names = new Set();
  let text = "";
  try {
    text = readFileSync(serviceFile, "utf8");
  } catch {
    genericFilterCache.set(serviceFile, names);
    return names;
  }
  const starts = [...text.matchAll(/^export (?:async )?function (\w+)\(/gm)];
  starts.forEach((match, index) => {
    const end = starts[index + 1]?.index ?? text.length;
    if (text.slice(match.index, end).includes("setGenericQueryFilters(")) {
      names.add(match[1]!);
    }
  });
  genericFilterCache.set(serviceFile, names);
  return names;
}

/**
 * Whether a service function's `run` calls a building block of its module's
 * `.service.ts` that applies the generic list filters.
 */
export function appliesGenericFilters(call: CallExpression): boolean {
  const serverFile = call.getSourceFile().fileName;
  const serviceFile = path.join(
    path.dirname(serverFile),
    path.basename(serverFile).replace(/\.server\.ts$/, ".service.ts")
  );
  const filtered = genericFilterFunctions(serviceFile);
  if (filtered.size === 0) return false;
  const definition = call.arguments[0];
  const run =
    definition && isObjectLiteralExpression(definition)
      ? propertyOf(definition, "run")
      : undefined;
  const text = run?.getText() ?? "";
  return [...text.matchAll(/\bservice\.(\w+)\(/g)].some((match) =>
    filtered.has(match[1]!)
  );
}
