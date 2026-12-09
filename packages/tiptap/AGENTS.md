# @carbon/tiptap

- The slash-command query and range share one page store (`useCommandStore`): the command list renders outside the editor's subtree.
- `MergeTokenHighlight` only decorates; the document keeps the plain token text.
- Markdown or text conversion is `TiptapText` in `@carbon/files/markdown`, not in `@carbon/tiptap`.
- Never reach into `@tiptap/core` or `@tiptap/pm` internals. Ask before adding a TipTap extension dependency.
