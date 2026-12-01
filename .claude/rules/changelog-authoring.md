---
paths:
  - "docs/content/changelog/**"
  - "docs/components/changelog-*.tsx"
  - "docs/lib/changelog*.ts*"
  - "docs/app/changelog/**"
---

# Authoring a changelog entry

Applies when you write or change an entry in `docs/content/changelog/`, its
thumbnail, or the feed, entry page and RSS code that render it. The end-to-end
workflow is the `changelog-entry` skill; this file is its rules.

An entry is read in four places: the `/changelog` feed (`title`, `description`,
the first three tags), the entry page (the body), `/changelog/rss.xml`
(`description` and the body as HTML) and the ERP "What's new" panel (`title`
and `description`, read by `getChangelogPanelEntry`).

## Do

- Name the file `YYYY-MM-DD-slug.mdx`. Its date must match the frontmatter
  `date`: Carbon has no versions, so `date` is the ordering key.
- Give `title` the names of the things that shipped, not a slogan.
- Write `description` in 15–20 words, one or two clauses. It is the whole feed
  row, the newsletter blurb and the in-app panel. Gather the tail with "Plus …".
- Order `tags` most important first; the feed shows only the first three.
- Generate the thumbnail with the script; it writes
  `docs/public/changelog/<slug>.svg` and stamps `image:` when it is missing.
- Lead the body with why, then what: one or two sentences before the first `##`.
- Give each feature one `##` of 1–3 sentences. Keep a paragraph under ~60 words;
  longer wants a bullet list.
- Link a feature to its page under `docs/content/docs/reference/` on first
  mention. Check for one before writing a bare noun.
- Say where the feature is in the app (`Automate → Workflows`) only when you
  verified the path.
- State plan gating inline ("available on the Business plan").
- Put `<Accordion title="Improvements">` and `"Fixes"` last, one line per bullet.
- When you add a component to the entry vocabulary, add its plain-HTML stand-in
  to `docs/lib/changelog-feed-components.tsx` in the same change. A missing one
  renders `undefined` and fails the build, on purpose.
- Use the Reference `Callout` (`type`, `title`), not the Guides one (`tone`, `badge`).
- Give a subject with no motif a new entry in `MOTIFS` plus a drawing function.
- Before you commit: `pnpm --filter docs typecheck`, check that
  `curl -s localhost:3002/changelog/rss.xml | grep -c '<item>'` counts every
  entry, and check every `/docs/...` link resolves (block below).

## Never

- Invent a product fact to fill the shape. Describe what merged; leave out what
  you cannot verify.
- Hand-draw a one-off SVG thumbnail: the set drifts out of style.
- Put text, logos, gradients, shadows or `fill-opacity` in a thumbnail, or more
  than one accent colour. Thumbnails render at ~56 % in the feed.
- Draw a third party's logo or use real tenant data in a thumbnail.
- Draw realistic app screens. For realism, screenshot the running app with the
  `satellite` dataset, like the images in `docs/public/screens/`.
- Leave a `/docs/...` link that has no file: it 404s silently in the feed and
  the newsletter.

## Enforced by a check

- A component with no stand-in in `docs/lib/changelog-feed-components.tsx`
  fails the docs build.
- The thumbnail house style (1200×675, the palette, solid fills) is fixed by
  the drawing primitives in `docs/scripts/generate-changelog-thumbnail.mjs`.

## Copy from

- Frontmatter and body: the newest file in `docs/content/changelog/`.
- Motif choice: `motifFor` in `docs/scripts/generate-changelog-thumbnail.mjs`
  (the earliest keyword in the title wins; tags only break a total miss).
- How the entry page expands accordions: `docs/components/changelog-section.tsx`.

```bash
cd docs && pnpm generate:changelog-thumbnails          # every entry
cd docs && pnpm generate:changelog-thumbnails <slug>   # one entry
# every internal link resolves
cd docs && for l in $(grep -oh "](/docs/[^)]*)" content/changelog/*.mdx \
  | sed 's|](/docs/||;s|)||' | sort -u); do
  [ -f "content/docs/$l.mdx" ] || [ -f "content/docs/$l/index.mdx" ] \
    || echo "MISSING $l"; done
```

## See also

- `.claude/skills/changelog-entry/SKILL.md` — the workflow, end to end.
- `docs/content/AGENTS.md` — the docs content package.
