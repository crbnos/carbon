# @carbon/react

The shared UI components of every app: primitives, layout, overlays, the nav rail, shortcuts and the error screens. Built on Radix, Base UI, React Aria and Tailwind.

## The rules are the test titles

```bash
# Unit tests beside the code
cd packages/react && pnpm exec vitest list
```

- No database test covers this package.
- Browser flows that use these components are in `tests/e2e/`. They run in CI only on demand (a `/e2e` comment), not on every pull request, so a rule proven only there can break unseen.
- The dialog and outlet rules are also enforced: `no-unmounting-dialog` and `no-bare-outlet` in `ci/checks/src/conformance/`, and the `carbon/no-noop-open-change` lint rule.

## Rules no test proves yet

- On a phone every modal and drawer renders as a bottom sheet (`DialogSheetContent`).
- A link prefetches on pointer down, not on hover or a predicted click (`PrefetchLink`).
- A dismissed announcement stays dismissed per user and announcement id (`AnnouncementBar`).
- An error screen for a lost connection reloads the data when the browser is back online or the tab is shown again (`useNetworkRetry`).
- A keyboard click or reduced motion gets no icon pulse (`pulseNavIcon`).
- A control focused after a create modal keeps focus only when it waits for the dialog to leave (`afterDialogCloses`).
- A theme preview replaces the saved theme until it ends (`useThemePreview`).
- A pane follows its splitter by mouse, pen or finger (`usePaneResize`).
- The sidebar's shortcut changes its width with no transition; a click animates it (`SidebarProvider`).
- The first tooltip waits before it opens, and the next one under the same provider opens at once (`TooltipProvider`).

## Where to start reading

- A route that renders as a modal or drawer: `useRouteDialog` (`packages/react/src/hooks/useRouteDialog.ts`).
- How a dialog decides to stay open (toast, drag, outside press): `packages/react/src/utils/dialog.ts`.
- The outlet of every record page: `RecordOutlet` (`packages/react/src/RecordOutlet.tsx`).
- A value the server cannot know (a client cache, storage): `useHydratedValue`, or `useIsHydrating` for a first state (`packages/react/src/hooks/useIsHydrating.ts`). It switches in a transition, so a Suspense boundary still hydrating keeps its server HTML.
- Binding a key: `useShortcutKeys` (`packages/react/src/hooks/useShortcutKeys.ts`), with the combos in `SHORTCUTS` (`packages/react/src/shortcuts.ts`).
- What a shortcut opens skips its animation: `openedByShortcut` (`packages/react/src/utils/shortcutOpen.ts`), read by `DialogRoot`.
- The shell's left nav: `NavRail` (`packages/react/src/NavRail.tsx`).
- A refusal's second line and the access grid's level words: `ErrorReason` (`packages/react/src/ErrorReason.tsx`), `useLevelWord` (`packages/react/src/useLevelWord.ts`).
- A failed loader inside the shell, and the root screen: `RouteErrorBoundary` (`packages/react/src/ErrorBoundary/RouteErrorBoundary.tsx`), `RootErrorBoundary` (`packages/react/src/ErrorBoundary/RootErrorBoundary.tsx`).

## Domain terms

- Dialog — a `Modal`, `Drawer` or `BottomSheet`. All three share `DialogRoot`. It animates closed only while it stays mounted and its `open` prop goes false.
- Route dialog — a route whose page is a dialog. It closes with `useRouteDialog`, never by navigating: navigation removes it before it can animate.
- Per-open state — state that must start fresh on each open. It lives in a body component inside `ModalContent` or `DrawerContent`, which Radix unmounts on close. When it cannot move there, key the dialog on `openCount` from `useDisclosure`.
- Sheet — the phone form of a dialog. The call site does not change. A drawer's `position` and `overlay` do not apply there.
- Record outlet key — the params of the route in the outlet, not of a drawer below it. A change of key remounts the page.
- Shared and app shortcuts — `SHORTCUTS` holds the combos of shared components. App combos are in `apps/erp/app/shortcuts.ts` and `apps/mes/app/shortcuts.ts`.
- Generated avatar value — a `dicebear:` string in place of an image URL. Each app serves its SVG with `generatedAvatarLoader`. Bump `GENERATED_AVATAR_RENDER_VERSION` when the same value would draw differently.
- Tooltip text is in the tree while closed — `TooltipContent` renders a hidden copy to name its trigger. Keep effects and ids out of tooltip content.
- Row drag and handle drag — a whole row or card that drags uses dnd-kit's `MouseSensor` and `TouchSensor` with a delay, so a swipe still scrolls. A small handle uses `PointerSensor` with `touch-none`.
- New Radix dialog content — wrap its `onInteractOutside` in `keepOpenOnToast`, or a click on a toast closes it.

## Never

- Render a dialog only while it is open (a condition before the element, or an early return of null). Pass the condition as `open` or `isOpen`.
- Pass an `onOpenChange` that does nothing. Leave it out: the dialog then cannot be dismissed and shows no close button.
- Render a plain `<Outlet>` under `/x`, or `RecordOutlet` beside a component with an outlet of its own.
- Add a hand-rolled keydown listener or a combo string at a call site. `useShortcutSequence` is the one exception.
- Import a file under `packages/react/src` by its path. Use the barrel or a sub-export in `package.json`.
- Import a heavy library statically in a component every page renders (`Avatar`, app-shell parts). Load it with `import()` at first use, as `loadGeneratedAvatarStyle` does.

## How it connects

- apps — the ERP, MES, academy and starter render these components. Each mounts `RouteAnnouncer` and `DocumentHiddenMotion` once in its root.
- @carbon/form — wraps these inputs as form fields. Apps import fields from `~/components/Form`. This package never imports `@carbon/form`.
- @carbon/utils — themes, avatar values and `prefetchCacheMiddleware`, which `PrefetchLink` needs in each app's root `middleware`.
- @carbon/tiptap — the editor behind the `Editor` and `RichText` exports.
- @carbon/content — the glossary definitions `LabelWithHelp` shows.
- Never import an app, `@carbon/auth`, `@carbon/query`, `@carbon/ee` or `@carbon/jobs`. They depend on this package or run only on the server.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/react
```

## Design records

- Dialogs, shortcuts, motion scale and polish: `.claude/rules/conventions-ui.md`
