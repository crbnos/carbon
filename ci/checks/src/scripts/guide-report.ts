// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Print what the agent guides cost: their sizes, what one source file loads,
 * and which rule or guide costs the most across the repo.
 *
 *   pnpm --filter @carbon/checks guide-report
 *
 * It reports; it fails nothing. The limits it prints are enforced by the
 * `guide-size-budget` and `file-load-budget` checks.
 */

import { FILE_LOAD_LIMIT } from "../conformance/guides/file-load-budget";
import {
  FEATURE_DOCS_PER_GUIDE_LIMIT,
  GUIDE_LIMITS
} from "../conformance/guides/guide-size-budget";
import { guideReport } from "../guide-report";
import {
  isContractDoc,
  isFeatureDoc,
  isRule,
  loadFileLoads,
  loadGuides
} from "../sources/guides";
import { repoRoot } from "../sources/migrations";

const root = repoRoot();
const kb = (bytes: number) => `${(bytes / 1000).toFixed(1)} KB`;
const size = (text: string) => Buffer.byteLength(text, "utf8");

const { guides } = loadGuides(root);
const kinds: [string, (file: string) => boolean][] = [
  ["AGENTS.md guides", (file) => /(?:^|\/)AGENTS\.md$/.test(file)],
  ["Feature guides", isFeatureDoc],
  ["Rules", (file) => /^\.claude\/rules\/[^/]+\.md$/.test(file)],
  [
    "Pointer rules",
    (file) => isRule(file) && /^\.claude\/rules\/.+\//.test(file)
  ]
];
console.log("Sizes");
for (const [label, is] of kinds) {
  const of = guides.filter(({ file }) => is(file));
  const bytes = of.reduce((sum, { contents }) => sum + size(contents), 0);
  console.log(
    `  ${label.padEnd(18)} ${String(of.length).padStart(3)} files  ${kb(bytes)}`
  );
}

const limitOf = (file: string) =>
  file === "AGENTS.md"
    ? GUIDE_LIMITS.root
    : file.endsWith("/AGENTS.md")
      ? GUIDE_LIMITS.guide
      : isRule(file) || isFeatureDoc(file) || isContractDoc(file)
        ? GUIDE_LIMITS.rule
        : undefined;
const near = guides
  .map(({ file, contents }) => ({
    file,
    bytes: size(contents),
    limit: limitOf(file)
  }))
  .filter(({ bytes, limit }) => limit !== undefined && bytes >= limit * 0.9)
  .sort((a, b) => b.bytes / (b.limit ?? 1) - a.bytes / (a.limit ?? 1));
console.log(`\nWithin 10% of their size limit (${near.length})`);
for (const { file, bytes, limit } of near) {
  console.log(`  ${kb(bytes).padStart(8)} of ${kb(limit ?? 0)}  ${file}`);
}

const report = guideReport(loadFileLoads(root));
console.log(
  `\nWhat one source file loads (${report.files} files, limit ${kb(FILE_LOAD_LIMIT)})`
);
console.log(`  heaviest  ${kb(report.max.bytes)}  ${report.max.file}`);
console.log(
  `  9 in 10 load at most ${kb(report.p90)}; the typical file loads ${kb(report.median)}`
);

console.log("\nWhat loads for the heaviest file, largest first");
for (const { file, bytes } of report.heaviest) {
  console.log(`  ${kb(bytes).padStart(8)}  ${file}`);
}

console.log("\nCostliest guides and rules (size x files it loads for)");
for (const { file, bytes, loadsFor } of report.costliest) {
  console.log(
    `  ${kb(bytes).padStart(8)} x ${String(loadsFor).padStart(5)} files  ${file}`
  );
}
console.log(
  `\nA guide may own ${kb(FEATURE_DOCS_PER_GUIDE_LIMIT)} of feature guides (guide-size-budget).`
);
