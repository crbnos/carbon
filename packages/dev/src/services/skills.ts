// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { existsSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "pathe";

/**
 * Removes what the retired `install-skills.sh` copied into `.codex/`: the
 * skills folder and the Markdown rule copies. `.codex/` is gitignored, so no
 * pull removes them and Codex would keep reading the old text. A `.rules`
 * command-policy file a developer wrote stays. Returns how many entries went.
 *
 * Skills themselves need no install step: they are tracked in `.claude/skills`,
 * and `.agents/skills` is a tracked link to that folder for Codex.
 */
export function removeStaleSkillCopies(root: string): number {
  let removed = 0;
  const skills = join(root, ".codex", "skills");
  if (existsSync(skills)) {
    rmSync(skills, { recursive: true, force: true });
    removed += 1;
  }
  const rules = join(root, ".codex", "rules");
  if (existsSync(rules)) {
    for (const name of readdirSync(rules)) {
      if (!name.endsWith(".md")) continue;
      rmSync(join(rules, name), { force: true });
      removed += 1;
    }
    if (readdirSync(rules).length === 0) rmdirSync(rules);
  }
  return removed;
}
