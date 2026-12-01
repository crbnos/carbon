# @carbon/tiptap

The rich text editor's parts: the TipTap extensions, the editor, bubble and
slash-command components, image upload and mentions.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

This package has no tests.

Write a title as the rule ("a line of another company is not found"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- The slash-command query and the range it replaces are in one store for the
  page (`useCommandStore`), because the command list renders outside the
  editor's subtree.
- `MergeTokenHighlight` only decorates. The document keeps the plain token
  text, so merge-field interpolation is unaffected.

## Where to start reading

- The editor: `EditorRoot` and `EditorContent` in `src/components/editor.tsx`.
- The slash command: `src/extensions/slash-command.tsx` and
  `src/components/editor-command.tsx`.
- Mentions: `createMentionExtension`, `createMentionSuggestion`.
- Image upload on paste and drop: `src/plugins/upload-images.tsx`.
- How the app composes these: `packages/react/src/Editor/`.

## Domain terms

- **Root and content** — `EditorRoot` wraps `EditorContent`, which takes the
  extensions. `EditorBubble` is the floating toolbar; `EditorCommand` is the
  slash-command list.
- **Command store** — a zustand store (`useCommandStore`, `setCommandQuery`,
  `setCommandRange`). It is one per page, not one per editor.
- **Merge token** — a `{token}` merge field in the text. The highlight is
  told which tokens are known.
- **Mention** — a chip that points at a record. `createMentionExtension` makes
  one extension per trigger character.
- **Text conversion** — a document to or from Markdown or plain text is not
  here. It is `TiptapText` in `@carbon/files/markdown`, which runs with no DOM.

## Never

- Import a `@tiptap` package at runtime in app code. Use the re-exports here.
  A type-only import is the one exception in use.
- Reach into `@tiptap/core` or `@tiptap/pm` internals. Use the extension API.
- Add a TipTap extension dependency, or change `EditorRoot`, `EditorContent`
  or the mention and slash-command behaviour, without asking.

## How it connects

- **@carbon/react** — the only importer. Its `Editor` and `RichText` folders
  wrap this package for the apps.
- **@carbon/files** — converts documents to text, with its own TipTap imports.
- This package imports no workspace package at runtime.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/tiptap
```

## Design records

None.
