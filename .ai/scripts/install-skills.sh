#!/usr/bin/env bash
# install-skills.sh — Copy skills into other AI tool harnesses
#
# Source of truth: .claude/skills/ (tracked in git)
# Targets: .codex/ (Codex/OpenAI) — regenerated copies, gitignored
#
# Rules are NOT copied. Codex reads AGENTS.md itself, and its .codex/rules/ folder
# holds command-policy `.rules` files, not Markdown. Copies made by an older version
# of this script are gitignored, so no pull removes them: this script deletes them.
#
# Runs automatically via `pnpm prepare` or manually: `pnpm install-skills`
#
# Usage:
#   install-skills.sh                     # install all skills
#   install-skills.sh --list              # show available skills
#   install-skills.sh --clean             # remove the copied skills
#   install-skills.sh --help              # show usage

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SOURCE_DIR="$REPO_ROOT/.claude"

# Harnesses to generate from the .claude/ source of truth.
TARGETS=("$REPO_ROOT/.codex")

CLEAN=false
LIST=false

# ── Parse args ───────────────────────────────────────────────────────────────

while [ $# -gt 0 ]; do
  case "$1" in
    --skills-only)  shift ;; # kept for old callers: skills are all it installs
    --clean)        CLEAN=true;           shift ;;
    --list)         LIST=true;            shift ;;
    --help|-h)
      sed -n '2,/^$/{ s/^# //; s/^#//; p; }' "$0"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

# ── Helpers ──────────────────────────────────────────────────────────────────

# Delete the Markdown rule copies an older version of this script made. Only
# `*.md` goes: a `.rules` command-policy file a developer wrote stays.
remove_stale_rule_copies() {
  local dir="$1/rules"
  [ -d "$dir" ] || return 0
  local removed=0
  for copy in "$dir"/*.md; do
    [ -f "$copy" ] || continue
    rm -f "$copy"
    removed=$((removed + 1))
  done
  rmdir "$dir" 2>/dev/null || true
  if [ "$removed" -gt 0 ]; then
    echo "  ✓ Removed $removed stale rule copies from $(basename "$1")/rules/"
  fi
}

copy_tree() {
  local src="$1"      # .claude/skills
  local dest="$2"     # .codex/skills
  local label="$3"    # "skills"
  local harness_name="$4"

  rm -rf "$dest"
  mkdir -p "$dest"

  local count=0
  for skill_dir in "$src"/*/; do
    [ -d "$skill_dir" ] || continue
    local name
    name=$(basename "$skill_dir")
    [ -f "$skill_dir/SKILL.md" ] || continue

    # Guard: frontmatter must start on line 1 and its name must match the dir.
    # (A comment above the frontmatter breaks description parsing in harnesses.)
    if [ "$(head -n 1 "$skill_dir/SKILL.md")" != "---" ]; then
      echo "  ⚠ $name: SKILL.md does not start with '---' frontmatter on line 1" >&2
    else
      local fm_name
      fm_name=$(sed -n '2,10s/^name:[[:space:]]*//p' "$skill_dir/SKILL.md" | head -n 1)
      if [ -n "$fm_name" ] && [ "$fm_name" != "$name" ]; then
        echo "  ⚠ $name: frontmatter name '$fm_name' does not match directory name" >&2
      fi
    fi

    cp -R "$skill_dir" "$dest/$name"
    count=$((count + 1))
  done

  echo "  ✓ $count $label → $harness_name/$label/"
}

# ── List mode ────────────────────────────────────────────────────────────────

if $LIST; then
  echo "Skills:"
  for s in "$SOURCE_DIR"/skills/*/; do
    [ -f "$s/SKILL.md" ] || continue
    echo "  $(basename "$s")"
  done
  exit 0
fi

# ── Clean mode ───────────────────────────────────────────────────────────────

if $CLEAN; then
  for harness in "${TARGETS[@]}"; do
    remove_stale_rule_copies "$harness"
    if [ -d "$harness/skills" ]; then
      rm -rf "$harness/skills"
      echo "  ✓ Cleaned $(basename "$harness")/skills/"
    fi
  done
  exit 0
fi

# ── Install ──────────────────────────────────────────────────────────────────

echo "Installing from .claude/ →"

for harness in "${TARGETS[@]}"; do
  harness_name=$(basename "$harness")
  remove_stale_rule_copies "$harness"
  copy_tree "$SOURCE_DIR/skills" "$harness/skills" "skills" "$harness_name"
done

echo "Done."
