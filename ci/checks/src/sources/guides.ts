// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { globSync } from "tinyglobby";
import type { SourceFile } from "../check";

export type Guides = {
  /**
   * Every tracked `AGENTS.md`, `CLAUDE.md`, rule (see `isRule`) and feature
   * doc (see `isFeatureDoc`), with its text. A `CLAUDE.md` is loaded so
   * `no-claude-md` can see it.
   */
  guides: SourceFile[];
  /** Every tracked file, repo-relative and sorted. */
  tracked: string[];
  /** The paths the root `.gitignore` names literally: files a build generates. */
  generated: string[];
};

/**
 * A rule: any `.md` under `.claude/rules/`, at any depth. A top-level rule
 * (`.claude/rules/<name>.md`) is a convention for code anywhere; one in a
 * subfolder, such as `.claude/rules/feature-guides/<name>.md`, is a pointer:
 * `paths:` frontmatter and a sentence naming the guide to read.
 */
export function isRule(path: string): boolean {
  return /^\.claude\/rules\/.+\.md$/.test(path);
}

/**
 * The contract doc at the repository root. It is read on demand, like a
 * feature doc, and the same checks keep its paths, names and commands real.
 */
export function isContractDoc(path: string): boolean {
  return path === "BACKWARD_COMPATIBILITY.md";
}

/**
 * A README beside code, or one of `.ai`'s own docs. Nothing loads one into
 * an agent's context, but people and agents read them for commands and
 * paths, so the path, name and command checks cover them too. A README in an
 * example app or a deployment recipe is written for outside readers, with
 * paths relative to itself, and is left out.
 */
export function isReadme(path: string): boolean {
  return (
    /^(?:apps|packages|tests|ci)\/(?:.+\/)?README\.md$/.test(path) ||
    /^\.ai\/(?:docs\/[^/]+|README)\.md$/.test(path)
  );
}

/**
 * A feature doc: `<folder>/docs/<name>.md` under `apps/`, `packages/`,
 * `contrib/` or `crates/`. It holds what one feature needs, beside its code,
 * and is read on demand: the nearest `AGENTS.md` at or above `<folder>` names
 * it. The top-level `docs/` site and `.ai/docs/` are not feature docs.
 */
export function isFeatureDoc(path: string): boolean {
  return /^(?:apps|packages|contrib|crates)\/(?:.+\/)?docs\/[^/]+\.md$/.test(
    path
  );
}

/**
 * The agent guides, rules and feature docs, and every git-tracked file they may name. One
 * `git ls-files` lists both. Tracked only, so a local plan never counts as a
 * file that exists; a tracked file deleted from the working tree is skipped.
 * A generated file counts when the root `.gitignore` names it.
 */
export function loadGuides(root: string): Guides {
  const tracked = trackedFiles(root);
  const guides = tracked
    .filter(
      (path) =>
        /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/.test(path) ||
        isRule(path) ||
        isFeatureDoc(path) ||
        isContractDoc(path) ||
        isReadme(path)
    )
    .map((path) => ({
      file: path,
      contents: readFileSync(join(root, path), "utf8")
    }));
  const gitignore = join(root, ".gitignore");
  const generated = (
    existsSync(gitignore) ? readFileSync(gitignore, "utf8") : ""
  )
    .split("\n")
    .map((line) => line.trim().replace(/^\//, "").replace(/\/$/, ""))
    .filter((line) => line && !/^[#!]|[*?[\]]/.test(line));
  return { guides, tracked, generated };
}

/** One glob of a rule's `paths:` frontmatter. */
export type RuleGlob = {
  /** The rule file, repo-relative. */
  file: string;
  /** The 1-based line the glob is on. */
  line: number;
  glob: string;
  /** How many tracked files the glob matches. */
  matched: number;
};

/**
 * Every glob in the `paths:` frontmatter of a rule (see `isRule`), block list
 * or inline `[...]` list, with how many tracked files it matches. tinyglobby
 * globs the disk; an untracked or gitignored file it finds does not count.
 */
export function loadRuleGlobs(root: string): RuleGlob[] {
  const tracked = trackedFiles(root);
  const isTracked = new Set(tracked);
  return tracked.filter(isRule).flatMap((file) =>
    frontmatterPaths(readFileSync(join(root, file), "utf8")).map(
      ({ glob, line }) => ({
        file,
        line,
        glob,
        matched: globSync(glob, {
          cwd: root,
          dot: true,
          ignore: ["**/node_modules/**", "**/.git/**"]
        }).filter((path) => isTracked.has(path)).length
      })
    )
  );
}

/** A code name a guide mentions: a backticked camelCase identifier. */
export type GuideName = { file: string; line: number; name: string };

export type GuideNames = {
  mentions: GuideName[];
  /** The mentioned names that appear as a word in some tracked source file. */
  found: Set<string>;
};

/**
 * The code names in the guides, rules and feature docs, and which of them
 * still exist. A name is a code span that is exactly one camelCase identifier,
 * `amendPurchaseOrder` or `amendPurchaseOrder()`. It exists when any tracked
 * file that is not Markdown has it as a whole word: a function, a column, a
 * key. Each source file is read once and only the mentioned names are kept.
 */
export function loadGuideNames(root: string): GuideNames {
  const tracked = trackedFiles(root);
  const isGuide = (path: string) =>
    /(?:^|\/)AGENTS\.md$/.test(path) ||
    isRule(path) ||
    isFeatureDoc(path) ||
    isContractDoc(path) ||
    isReadme(path);
  const mentions: GuideName[] = [];
  for (const file of tracked.filter(isGuide)) {
    const lines = readFileSync(join(root, file), "utf8").split("\n");
    lines.forEach((text, index) => {
      for (const match of text.matchAll(
        /`([a-z][a-z0-9]*[A-Z][A-Za-z0-9]*)(?:\(\))?`/g
      )) {
        mentions.push({ file, line: index + 1, name: match[1] ?? "" });
      }
    });
  }
  const wanted = new Set(mentions.map(({ name }) => name));
  const found = new Set<string>();
  for (const file of tracked) {
    if (found.size === wanted.size) break;
    if (!/\.(?:tsx?|mjs|cjs|js|sql|rs|json|jsonc|toml|ya?ml|sh)$/.test(file)) {
      continue;
    }
    for (const word of readFileSync(join(root, file), "utf8").match(
      /[A-Za-z_$][\w$]*/g
    ) ?? []) {
      if (wanted.has(word)) found.add(word);
    }
  }
  return { mentions, found };
}

/** A shell command in a guide that changes folder: `cd <folder> && …`. */
export type GuideCommand = {
  file: string;
  line: number;
  folder: string;
  /** False when no tracked file is under `folder`. */
  folderExists: boolean;
  /**
   * For `pnpm exec vitest list|run <filter>…`: the filters that match no
   * tracked file under `folder`. Vitest matches a filter anywhere in a file's
   * path, so `kanbanValidator` and `integration/purchasing` are both filters.
   */
  unmatched: string[];
};

/**
 * Every `cd <folder> && …` line in a guide, rule, feature doc or skill, with
 * what in it no longer exists. A command spread over lines with a trailing
 * backslash is read as one. A filter with a placeholder (`{module}`,
 * `<name>`) is skipped.
 */
export function loadGuideCommands(root: string): GuideCommand[] {
  const tracked = trackedFiles(root);
  const isGuide = (path: string) =>
    /(?:^|\/)AGENTS\.md$/.test(path) ||
    isRule(path) ||
    isFeatureDoc(path) ||
    isContractDoc(path) ||
    isReadme(path) ||
    /^\.claude\/skills\/.+\.md$/.test(path);
  const out: GuideCommand[] = [];
  for (const file of tracked.filter(isGuide)) {
    const lines = readFileSync(join(root, file), "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const command = /^\s*cd (\S+) && (.*)$/.exec(lines[i] ?? "");
      if (!command) continue;
      const line = i + 1;
      const folder = (command[1] ?? "").replace(/\/$/, "");
      let rest = command[2] ?? "";
      while (rest.trimEnd().endsWith("\\") && i + 1 < lines.length) {
        i++;
        rest = `${rest.trimEnd().slice(0, -1)} ${lines[i] ?? ""}`;
      }
      if (/[{<$]/.test(folder)) continue;
      const inFolder = tracked.filter((path) => path.startsWith(`${folder}/`));
      const vitest = /^pnpm exec vitest (?:list|run)\b(.*)$/.exec(rest);
      const filters = (vitest?.[1] ?? "")
        .replace(/\s#.*$/, "")
        .replace(/-t\s+("[^"]*"|'[^']*'|\S+)/g, "")
        .split(/\s+/)
        .filter((word) => word && !word.startsWith("-") && !/[{<]/.test(word));
      out.push({
        file,
        line,
        folder,
        folderExists: inFolder.length > 0,
        unmatched: filters.filter(
          (filter) => !inFolder.some((path) => path.includes(filter))
        )
      });
    }
  }
  return out;
}

/** What an agent loads when it opens one source file. */
export type FileLoad = {
  /** The source file, repo-relative. */
  file: string;
  /** The guides and rules that load for it, with the bytes of each. */
  sources: { file: string; bytes: number }[];
};

/**
 * For every tracked source file (`.ts`, `.tsx`, `.sql`, `.rs`) under `apps/`
 * and `packages/`: the root `AGENTS.md`, each `AGENTS.md` in a folder above
 * the file, and each rule whose `paths:` matches it. This is what Claude Code
 * puts in context when the file is read. tinyglobby globs the disk, as in
 * `loadRuleGlobs`.
 */
export function loadFileLoads(root: string): FileLoad[] {
  const tracked = trackedFiles(root);
  const bytesOf = (file: string) =>
    Buffer.byteLength(readFileSync(join(root, file), "utf8"), "utf8");

  const guideAt = new Map<string, { file: string; bytes: number }>();
  for (const file of tracked) {
    if (!/(?:^|\/)AGENTS\.md$/.test(file)) continue;
    guideAt.set(file.slice(0, -"AGENTS.md".length), {
      file,
      bytes: bytesOf(file)
    });
  }

  const rulesFor = new Map<string, { file: string; bytes: number }[]>();
  for (const file of tracked.filter(isRule)) {
    const globs = frontmatterPaths(readFileSync(join(root, file), "utf8"));
    if (globs.length === 0) continue;
    const rule = { file, bytes: bytesOf(file) };
    const matched = globSync(
      globs.map(({ glob }) => glob),
      { cwd: root, dot: true, ignore: ["**/node_modules/**", "**/.git/**"] }
    );
    for (const path of matched) {
      const rules = rulesFor.get(path);
      if (rules) rules.push(rule);
      else rulesFor.set(path, [rule]);
    }
  }

  return tracked
    .filter((file) => /^(?:apps|packages)\/.+\.(?:tsx?|sql|rs)$/.test(file))
    .map((file) => {
      const sources: { file: string; bytes: number }[] = [];
      const folders = file.split("/").slice(0, -1);
      for (let depth = 0; depth <= folders.length; depth++) {
        const prefix = folders
          .slice(0, depth)
          .map((f) => `${f}/`)
          .join("");
        const guide = guideAt.get(prefix);
        if (guide) sources.push(guide);
      }
      sources.push(...(rulesFor.get(file) ?? []));
      return { file, sources };
    });
}

/**
 * Every `CLAUDE.md` and `CLAUDE.local.md` on disk, tracked or not, at any
 * depth, `.claude/CLAUDE.md` included. Git removes a tracked file on a pull but
 * never an untracked or ignored one, so a developer's own copy is found only
 * here. Other worktrees (`.claude/worktrees/`) are their own repos and are
 * skipped.
 */
export function loadLocalClaudeMd(root: string): string[] {
  return globSync(["**/CLAUDE.md", "**/CLAUDE.local.md"], {
    cwd: root,
    dot: true,
    ignore: ["**/node_modules/**", "**/.git/**", ".claude/worktrees/**"]
  }).sort();
}

/** Each glob of a markdown file's `paths:` frontmatter, with its 1-based line. */
export function frontmatterPaths(
  contents: string
): { glob: string; line: number }[] {
  const unquote = (value: string) =>
    value.trim().replace(/^(["'])(.*)\1$/, "$2");
  const lines = contents.split("\n");
  if (lines[0]?.trim() !== "---") return [];
  const out: { glob: string; line: number }[] = [];
  for (let i = 1; i < lines.length && lines[i]?.trim() !== "---"; i++) {
    const paths = /^paths:\s*(.*)$/.exec(lines[i] ?? "");
    if (!paths) continue;
    const inline = /^\[(.*)\]\s*$/.exec(paths[1] ?? "");
    if (inline) {
      for (const item of (inline[1] ?? "").split(",")) {
        if (item.trim()) out.push({ glob: unquote(item), line: i + 1 });
      }
      continue;
    }
    for (let j = i + 1; j < lines.length; j++) {
      const item = /^\s*-\s+(.+)$/.exec(lines[j] ?? "");
      if (!item) break;
      out.push({ glob: unquote(item[1] ?? ""), line: j + 1 });
    }
  }
  return out;
}

/** Every git-tracked file that is in the working tree, repo-relative and sorted. */
function trackedFiles(root: string): string[] {
  return execFileSync("git", ["ls-files", "--cached", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024
  })
    .split("\0")
    .filter((path) => path.length > 0 && existsSync(join(root, path)))
    .sort();
}

/** A kebab-case id a guide says a check or an oxlint rule enforces. */
export type EnforcedClaim = { file: string; line: number; id: string };

export type EnforcedClaims = {
  claims: EnforcedClaim[];
  /** Every registered check id and every oxlint rule key in the root config. */
  known: Set<string>;
};

/**
 * The ids a guide claims are enforced: each backticked kebab-case name under an
 * `Enforced by a check` heading, up to the next heading. A name that is no
 * registered check id and no oxlint rule key is a claim the repo does not keep.
 */
export function loadEnforcedClaims(root: string): EnforcedClaims {
  const tracked = trackedFiles(root);
  const claims: EnforcedClaim[] = [];
  for (const file of tracked.filter(
    (path) =>
      /(?:^|\/)AGENTS\.md$/.test(path) ||
      isRule(path) ||
      isFeatureDoc(path) ||
      isContractDoc(path) ||
      isReadme(path)
  )) {
    let inSection = false;
    readFileSync(join(root, file), "utf8")
      .split("\n")
      .forEach((text, index) => {
        if (/^#{1,6}\s/.test(text)) {
          inSection = /^#{1,6}\s+Enforced by a check\s*$/i.test(text);
          return;
        }
        if (!inSection) return;
        for (const match of text.matchAll(/`([a-z0-9]+(?:-[a-z0-9]+)+)`/g)) {
          claims.push({ file, line: index + 1, id: match[1] ?? "" });
        }
      });
  }
  const known = new Set<string>();
  for (const file of tracked.filter(
    (path) =>
      /^ci\/checks\/src\/conformance\/.+\.ts$/.test(path) &&
      !/\.test\.ts$/.test(path)
  )) {
    for (const match of readFileSync(join(root, file), "utf8").matchAll(
      /^\s*id: "([a-z0-9-]+)"/gm
    )) {
      known.add(match[1] ?? "");
    }
  }
  // Enforcers that are not check ids: an invariant file, a script run by CI,
  // a workflow job. A guide names any of them the same way.
  for (const file of tracked) {
    const invariant =
      /^ci\/checks\/src\/(?:invariants|scripts)\/([a-z0-9-]+)\.(?:sql|ts)$/.exec(
        file
      );
    if (invariant) known.add(invariant[1] ?? "");
    const workflow = /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file);
    if (workflow) {
      for (const match of readFileSync(join(root, file), "utf8").matchAll(
        /^ {2}([a-z0-9-]+):\s*$/gm
      )) {
        known.add(match[1] ?? "");
      }
    }
  }
  const oxlintConfig = join(root, "oxlint.config.ts");
  if (existsSync(oxlintConfig)) {
    for (const match of readFileSync(oxlintConfig, "utf8").matchAll(
      /"([a-z][a-z0-9-]*)"\s*:/g
    )) {
      known.add(match[1] ?? "");
    }
  }
  return { claims, known };
}
