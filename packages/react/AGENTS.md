# @carbon/react

## Rules no test proves yet

- A control focused after a create modal keeps focus only when it waits for the dialog to leave (`afterDialogCloses`).

## Domain terms

- Dialog — a `Modal`, `Drawer` or `BottomSheet`. All three share `DialogRoot`. It animates closed only while it stays mounted and its `open` prop goes false.
- Route dialog — a route whose page is a dialog. It closes with `useRouteDialog`, never by navigating: navigation removes it before it can animate.
- Per-open state — state that must start fresh on each open. It lives in a body component inside `ModalContent` or `DrawerContent`, which Radix unmounts on close. When it cannot move there, key the dialog on `openCount` from `useDisclosure`.
- Generated avatar value — a `dicebear:` string in place of an image URL. Each app serves its SVG with `generatedAvatarLoader`. Bump `GENERATED_AVATAR_RENDER_VERSION` when the same value would draw differently.
- Tooltip text is in the tree while closed — `TooltipContent` renders a hidden copy to name its trigger. Keep effects and ids out of tooltip content.
- Row drag and handle drag — a whole row or card that drags uses dnd-kit's `MouseSensor` and `TouchSensor` with a delay, so a swipe still scrolls. A small handle uses `PointerSensor` with `touch-none`.
- New Radix dialog content — wrap its `onInteractOutside` in `keepOpenOnToast`, or a click on a toast closes it.

## Never

- Add a hand-rolled keydown listener or a combo string at a call site. `useShortcutSequence` is the one exception.
- Import a heavy library statically in a component every page renders (`Avatar`, app-shell parts). Load it with `import()` at first use, as `loadGeneratedAvatarStyle` does.

## How it connects

- @carbon/utils — themes, avatar values and `prefetchCacheMiddleware`, which `PrefetchLink` needs in each app's root `middleware`.
