# Grill: move @carbon/form onto RVF 8 (spec in design)

Resolutions for the RVF swap spec. They move into the spec's Open Questions section when it is written.

- [x] After the swap, what do app forms call? — **Answer:** `@carbon/form`'s API, unchanged: `ValidatedForm`, the field components, `useField`, `useControlField` and the other hooks. `@carbon/form` implements them on RVF's current (non-compatibility) API inside the package. No app file changes for the engine swap, and RVF stays replaceable.
- [x] How do the 711 forms switch to the new engine? — **Answer:** all at once, in one change on the branch, with one engine in the package at any time. Behavior tests are written against today's engine first. The change merges only when the same behavior tests pass on RVF, the end-to-end suite passes, and a browser pass over one form of each kind shows no difference.
- [x] Does this spec also move the 56 lookup handlers onto the form? — **Answer:** yes, as phase 2. Phase 1 swaps the engine with no visible change. Phase 2 moves each lookup form's line state from React state into the form and fills it from the lookup with `resetField`, the purchase order line first.
- [x] Which branch holds the RVF swap? — **Answer:** `feat/carbon-testing`. One PR holds the tests and the fixes they need, and the behavior tests and the end-to-end suite verify the swap where it is written.
