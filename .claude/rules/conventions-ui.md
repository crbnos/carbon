---
paths:
  - "apps/erp/app/components/**"
  - "apps/mes/app/components/**"
  - "packages/react/**"
---

# UI Conventions

Applies when you build or review UI in the apps or in `@carbon/react`: components, keyboard shortcuts, accessibility, test ids, dialogs and motion.

## Do

- Before you write UI, grep `packages/react/src/` and `apps/erp/app/components/`. Use the existing component and its variants. Prefer a built-in variant to ad-hoc `bg-*` and `text-*` classes.
- Import primitives from `@carbon/react`. Its components sit flat in `packages/react/src/` (no `components/` folder).
- Import ERP form fields from `~/components/Form`. Reach for `apps/erp/app/components/` and `apps/mes/app/components/` before writing cross-feature UI.
- Compose classes with `cn` from `@carbon/react`.
- Use `Button` with a built-in `variant` and `size`. Use `IconButton` with an `aria-label` for an icon-only button.
- Pair `Submit` with a plain `Button` for cancel.
- Lay out with `VStack` and `HStack` and their `spacing` prop, or `grid grid-cols-1 lg:grid-cols-3 gap-x-8 gap-y-4`.
- Build cards from `Card` and its parts (`CardHeader`, `CardContent`, `CardAttributes`, …). Add no border or radius: `Card` has them.

### Keyboard shortcuts

- Bind a button's hotkey with its `shortcut` prop. Use `shortcutGuard` to add a guard.
- Name every combo as a constant: shared ones in `SHORTCUTS` (`packages/react/src/shortcuts.ts`), app ones in `apps/erp/app/shortcuts.ts` and `apps/mes/app/shortcuts.ts`.
- Bind many keys to many actions with `useShortcutKeyMap(entries)`, and a two-key sequence with `useShortcutSequence`.
- When you bind a bare Enter or Space with `useShortcutKeys` directly, check `isBareKeyForAnotherControl` in its guard.
- List an app's shortcuts in its `ShortcutHelp.tsx` from the central files.
- `Submit` binds `SHORTCUTS.save` (⌘/Ctrl+Enter). Pass `shortcut={false}` to drop the binding, or `hideShortcutKey` to hide the badge.
- Give a menu item its key with `shortcut={MENU_ITEM_SHORTCUTS.<verb>}`. Give a Delete item the key only when it opens a confirmation first. Give a menu with keycaps a `min-w-*`, not a fixed `w-*`.
- Use Enter when a screen has one obvious action, and ⌘/Ctrl+Enter for a form with several fields.
- Hide the badge (`hideShortcutKey`) on a trivial screen: a login email, an OTP, a single-input dialog.
- Make a choice screen a radio group (`ChoiceCardGroup` or `RadioGroupButton`): one tab stop, arrows move and select, Enter continues. Give initial focus to the selected option.

## Accessibility tree

- Give each action one control. Make a clickable row a link stretched over the row (`after:absolute after:inset-0` on the name's `Link`). Put its buttons and menus beside it, and anything else that needs the pointer, at `relative z-10`.
- Never put a link, a button or a field inside a `role="button"` element. When a row toggles and holds controls, make the row a pointer-only target (an `oxlint-disable-next-line` with the reason, and a click handler that ignores `a, button`) and the chevron a `<button aria-expanded>`.
- A `role="button"` element that handles Enter or Space checks `e.target === e.currentTarget` first.
- Name every control. Give decorative SVGs `aria-hidden`. When many controls share a page, name what each acts on ("Actions for SO000001", `getRowLabel`).
- A custom `onCloseAutoFocus` that refocuses the trigger skips a close caused by an outside interaction.
- Give every page a `meta` title (`recordMeta`, `newRecordMeta`, `moduleMeta`; MES `apps/mes/app/utils/meta.ts`) and one `<h1>` (`RecordHeader`'s title on a record page).

## Test ids

- Find elements in end-to-end tests by `data-testid`, never by label, text or CSS.
- Take every id from `getTestId(kind, name)` (`@carbon/testing`). The names are in `TestRegistry` (`packages/testing/src/registry.ts`).
- `field:<name>`: a form field's group, automatic (`conventions-forms.md`, Test ids).
- `action:<record>.<verb>`: the button or menu item that starts an action (`action:purchaseOrder.finalize`).
- `action:submit`: a form's or a dialog's go-ahead button, whatever its label. Automatic on `Submit`; a hand-written `<Button type="submit">` passes it.
- `dialog:<record>.<verb>`: a modal's or drawer's content (`dialog:receipt.post`). Name a shared dialog for what it is (`dialog:approval.decide`).
- `form:<record>`: a `ValidatedForm` a test fills, named beside its validator.
- Write `<record>` singular in camel case and `<verb>` as what the user does (`addLine`, `requestApproval`).
- Add a name to `TestRegistry` together with the test that uses it. A test presses a button by its accessible name (`ui.press("Finalize")`); a button gets an `action` id only when its name cannot single it out.
- A shared component that swallows unknown props takes the id as a prop for its main element (`SplitButton`).
- One id is one element on a screen. When an action shows twice, the one that is always there gets the id.
- Find record data (a name in a list, a combobox option) by its text inside a container that has an id.

## Modals and Drawers

1. Keep hooks, fetchers and effects in a body component inside `ModalContent` or `DrawerContent`. The exported component is a thin shell. No `key`, no guard, no `if (open)` effect.
2. A dialog that shows a record keeps it until the next open: `{item && <D open={isOpen} item={item} />}`. Do not clear `item` on close (`useDrawerItem`).
3. A route rendered as a dialog uses `useRouteDialog()` and passes `open={dialog.open}` and `onClose={dialog.close}`.
4. Use `key` for record identity. A `key` that counts opens is the fallback only for state that cannot move into the content (a `ModalCard` form, or `Modal` props that read that state).
5. A dialog that closes as it submits keeps its fetcher in the shell when the action redirects. Prefer closing from the fetcher's result.
6. Write a plain `Modal` or `Drawer`; on phones they render a bottom sheet. Use `BottomSheet` directly only for UI that exists on phones alone.
7. Add no timers, DOM lookups or counters to get what Radix and React Router already give.

## Popovers inside Drawers and Dialogs

A popover-based dropdown with a scroll area, used in a drawer or dialog, stops `onWheel` and `onTouchMove` propagation on its `PopoverContent` and gives the list a visible scrollbar. Otherwise the drawer's scroll lock eats the wheel and the list shows about 6 options.

## Polish and motion

- Make an outer radius equal the inner radius plus the padding.
- Prefer layered shadows to solid borders.
- Give dynamic numbers `tabular-nums`.
- Reuse `Button` for press feedback. A hand-rolled pressable scales to `0.98`, never below `0.95`.
- Give every interactive element a hit area of about 40×40px; extend a small one with a pseudo-element.
- Use CSS transitions for interactive states and keyframes for staged sequences. Scope a transition to its properties (`transition-transform`) rather than `transition-all`.
- In a transition list, name the property the utility sets: `scale-*` sets `scale`, `translate-*` sets `translate`, `rotate-*` sets `rotate` (`transition-[color,scale]`). `transform` in the list animates none of them; `transition-transform` covers all four.
- Stagger enter animations by about 100ms; keep exits subtle.
- Take easing from the theme tokens in `packages/config/tailwind/theme.css`: `ease-out`, `ease-in-out`, `ease-drawer`. In motion props use the array form (`ease: [0.23, 1, 0.32, 1]`).
- Button press or small toggle: 100–150ms, `ease-out`. Tooltip, dropdown, select, popover, menu, hover card: 150ms, `ease-out`, scaling from the trigger. Modal: 200ms in, 150ms out, `ease-out`, `zoom-in-95` with a fade. Drawer or bottom sheet: 300ms in, 200ms out, `ease-drawer`, sliding from one edge. Moving something already on screen: 200–300ms, `ease-in-out`.
- Make an exit faster than its enter. Keep UI motion under 300ms, drawers aside.
- Do not animate what a keyboard shortcut opens. A `Modal` or `Drawer` does this itself (`data-instant`, set by `DialogRoot`); any other surface reads `openedByShortcut()` when it opens.
- Leave a tooltip its default delay: the first one waits, its neighbours open at once. Give one a `delayDuration` only when it must differ.
- Close all parts of a Radix dialog in the same time.
- Put a duration on its state variant (`data-[state=open]:duration-300 data-[state=closed]:duration-200`). `animate-in` and `animate-out` set their own 150ms, which beats a plain `duration-*`.
- Import motion from `motion/react`. Pass `initial={false}` to `AnimatePresence` to skip animation on load.
- Take a collapsed panel out of the tab order: render it only while open, or end its collapsed variant with `transitionEnd: { display: "none" }` when its state must survive. Toggle it with a `<button aria-expanded>`.
- Smooth fonts with `antialiased`. Wrap headings with `text-balance` and body text with `text-pretty`.
- Load a component's data from an `api+` route with `useLoaderQuery` (`clientAction-patterns.md`).

## Never

- Never write a combo string literal at a call site, or give two items in one menu the same key.
- Never hand-roll a document keydown listener. `useShortcutKeys` and `useShortcutKeyMap` go through react-hotkeys-hook.
- Never start a scale at 0; start at 0.95 with opacity.
- Never give a card's list its own scroll region (`max-h-*` + `overflow-y-auto` in `CardContent`, BoM/BoP cards). The page is the one scroll surface; collapse or paginate a long list.
- Never put an @container element inside VStack/HStack or another items-start or w-fit parent without w-full: containment gives it no intrinsic width, so it renders zero wide.
- Never pass a bare useNumberFormatter() (or an inline options object) into a useMemo/useCallback dep list: react-aria memoizes on the options object, so every render rebuilds the columns.
- Never rebuild a `<Table editableComponents>` editor when its deps change: React remounts the open input and drops keys. Cache each column's editor by key; read changing state via a ref.

## Enforced by a check

- `no-unmounting-dialog`: a dialog stays mounted and closes through its `open` prop.
- `carbon/no-noop-open-change`: a dialog that cannot be dismissed omits `onOpenChange`.
- `carbon/banned-classes`: no `ease-in`, no hand-typed `ease-[cubic-bezier(...)]`, no `text-wrap-balance` or `text-wrap-pretty`.
- `carbon/no-literal-test-id`: a `data-testid` comes from `getTestId`.
- `unused-test-id`: every `TestRegistry` name is on an element and used by a browser test.
- `no-restricted-imports` (oxlint): motion comes from `motion/react`, never `framer-motion`.
- oxlint: `jsx-a11y/click-events-have-key-events`, `jsx-a11y/no-static-element-interactions`, `react/button-has-type`.

## Copy from

- Dialog shell and body: `apps/erp/app/components/Modals/ConfirmDelete/ConfirmDelete.tsx`, `apps/erp/app/modules/sales/ui/Contracts/ContractLineBuildModal.tsx`.
- Fetcher kept in the shell: `DocumentSwitchModal`; closing from the result: `ConfigurationEditor`.
- Popover scroll in a drawer: `packages/react/src/Combobox.tsx`.
- Stretched-link row: `apps/erp/app/components/ReportPin.tsx`.
- `AnimatePresence`: `apps/erp/app/components/SortableList.tsx`. Kept-mounted panel: `apps/erp/app/routes/share+/supplier-quote.$id.tsx`.
- `tabular-nums`: `packages/react/src/Count.tsx`.

## See also

- `packages/react/AGENTS.md`, `packages/testing/AGENTS.md`, `.ai/ds-rules.md`, `.claude/skills/carbon-design/SKILL.md`
