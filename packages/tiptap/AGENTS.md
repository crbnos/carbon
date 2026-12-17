# @carbon/tiptap

The rich text editor's parts: the TipTap extensions, the editor, bubble and slash-command components, image upload and mentions.

## The rules are the test titles

```bash
# Unit tests beside the code (how a mention search ranks parts)
cd packages/tiptap && pnpm exec vitest list
```

## Rules no test proves yet

- The slash-command query and the range it replaces are in one store for the page (`useCommandStore`), because the command list renders outside the editor's subtree.
- `MergeTokenHighlight` only decorates. The document keeps the plain token text, so merge-field interpolation is unaffected.

## Where to start reading

- The editor: `EditorRoot` and `EditorContent` in `src/components/editor.tsx`.
- The slash command: `src/extensions/slash-command.tsx` and `src/components/editor-command.tsx`.
- Mentions: `createMentionExtension`, `createMentionSuggestion` (`packages/tiptap/src/extensions/mention.tsx`).
- Image upload on paste and drop: `src/plugins/upload-images.tsx`.
- How the app composes these: `packages/react/src/Editor/`.

## Domain terms

- Root and content — `EditorRoot` wraps `EditorContent`, which takes the extensions. `EditorBubble` is the floating toolbar; `EditorCommand` is the slash-command list.
- Command store — a zustand store (`useCommandStore`, `setCommandQuery`, `setCommandRange`). It is one per page, not one per editor.
- Merge token — a `{token}` merge field in the text. The highlight is told which tokens are known.
- Mention — a chip that points at a record. `createMentionExtension` makes one extension per trigger character.
- Text conversion — a document to or from Markdown or plain text is not here. It is `TiptapText` in `@carbon/files/markdown`, which runs with no DOM.

## Never

- Import a `@tiptap` package at runtime in app code. Use the re-exports here. A type-only import is the one exception in use.
- Reach into `@tiptap/core` or `@tiptap/pm` internals. Use the extension API.
- Add a TipTap extension dependency, or change `EditorRoot`, `EditorContent` or the mention and slash-command behaviour, without asking.

## How it connects

- @carbon/react — the only importer. Its `Editor` and `RichText` folders wrap this package for the apps.
- @carbon/files — converts documents to text, with its own TipTap imports.
- This package imports no workspace package at runtime.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/tiptap
```

## Design records

None.
