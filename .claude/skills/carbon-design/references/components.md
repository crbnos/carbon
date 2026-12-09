# Components — what exists, when to use it, how to extend

Primitives: `@carbon/react` (`packages/react/src/`, flat files, barrel `index.tsx`, subpath exports `@carbon/react/{Chart,Editor,ErrorBoundary,…}`). Form fields: `~/components/Form` (`apps/erp/app/components/Form/index.ts` — `@carbon/form` fields + ~60 domain selectors). App-level: `~/components` (`apps/erp/app/components/index.ts`) and `apps/mes/app/components`.

## Contents

1. Never force a component
2. Choosing between overlapping components
3. Variant semantics (Button, IconButton, Badge, others)
4. Do-not-use list
5. Gaps — patterns that are hand-rolled today
6. Building a new component the Carbon way

---

## 1. Never force a component

**Never force** a component into a job it wasn't made for (a `Status` pill for a category, a `Table` for 3 config rows, a `Card` as a list row, `Badge` as a button, `Alert` for routine info). A forced fit reads as "almost Carbon", which is worse than a clean new piece.

## 2. Choosing between overlapping components

### Overlays

| Need | Use |
| --- | --- |
| Confirm a destructive action | `ConfirmDelete` (or `Confirm` with `confirmVariant`) |
| Lifecycle transition needing confirmation or a few inputs (Post, Void, Release, Finalize) | `Modal` (`medium`; `large`/`xxlarge` if it lists lines) |
| Create/edit a config row from its list | `ModalDrawer` (default drawer `md`; `lg` if complex) |
| Create any entity from inside a selector | that entity's form with `type="modal"` |
| Record or line form that lives on the page | `ModalCard` (`xxlarge` modal for lines) |
| Read-only detail / drill-down beside a list, multi-step overlay, comparison | `Drawer` `lg`/`xl`/`full` (setting up an agreement is Archetype J) |
| Pick a value / explain a number without committing | `Popover` |
| MES action list | `BottomSheet` |

### Menus

| Need | Use |
| --- | --- |
| Row actions in a list | `Table renderContextMenu` → `MenuItem` + `MenuIcon` |
| Record overflow | `DropdownMenu` + `IconButton variant="secondary" size="sm"` ⋮ |
| Button that opens choices (Preview ▾, Ship ▾) | `DropdownMenu` + `Button rightIcon={<LuChevronDown/>}` |
| Main action with alternates | `SplitButton` |
| Tool strip | `Menubar` |

### Selects

| Situation | Use |
| --- | --- |
| Short fixed enum (≤ ~10), no search | `Select` |
| Long / DB-backed list | `Combobox` or a domain selector (`Customer`, `Item`, `Employee`, `Location`…) |
| User may add the value | `CreatableCombobox` (domain selectors already open the entity form as a modal) |
| Many values | `MultiSelect` / `CreatableMultiSelect` |
| 2–5 modes that each need a sentence of explanation, with room | `ChoiceCardGroup` |
| Same, compact (toolbar/filter row) | `ChoiceSelect` |
| Keyboard choice screen with button-looking options | `RadioGroup` + `RadioGroupButton` |
| Boolean in a form | `Boolean` (Switch; `bordered` = toggle card with description) |
| Boolean in a table cell / row selection | read-only `Checkbox` |
| Switch a _view/mode_ of the same content (date range, list/kanban) | `ToggleGroup` |
| Switch between content panels inside a card/panel | `Tabs` |
| Toolbar on/off state | `Button`/`IconButton variant={on ? "active" : "ghost"}` |

### Chips

| Meaning | Use |
| --- | --- |
| Workflow state of a record | `Status` via `{Entity}Status.tsx` |
| User-defined lookup value (type, group, location, UoM) | `Enumerable` |
| Neutral tag / typed metadata (with domain icon) | `Badge variant="secondary"` |
| Identifier / version / code ("V3", "JSON") | `Badge variant="outline"` |
| Ad-hoc positive/negative fact ("Expired", "+12%", "Error") | `Badge variant="green" | "red" | "yellow" | "blue"` |
| Count | `Count` |

### Loading

`Button isLoading` (actions) · `Skeleton` blocks (known shape) · `Loading` (unknown shape region) · `Spinner` (inline) · `CarbonPulse` (full-screen brand) · `PulsingDot` (live, not loading).

### Titles

Page title → `Heading` (serif sizes) / `Table title`; record ID → `Heading size="h4"`; card title → `CardTitle`; eyebrow → `Subheading`; settings group → `SettingsSectionHeader`.

## 3. Variant semantics

### Button (1,300 call sites)

| Variant | Meaning | Typical labels |
| --- | --- | --- |
| `primary` (default) | the **single** forward action on this surface | Save, Confirm, Release, Post, Send, Add X |
| `secondary` | every other real button (46% of all) | Cancel in **Modals**, Close, Preview ▾, Add Line Item, Download |
| `solid` | Cancel/Close in **Drawer** footers; buttons on already-tinted surfaces | Cancel |
| `ghost` | low-emphasis inline/toolbar actions, icon-as-child buttons in panels | copy, link, panel actions |
| `destructive` | irreversible or data-removing commit | Delete, Void, Reject, Deactivate, Cancel Job |
| `active` | pressed state of a toolbar toggle | `{isActive ? "active" : "ghost"}` |
| `link` | text links styled as buttons | Edit Shipping |
| `outline` | rare; MES week nav, topbar utility buttons | — |

Status-driven primary: `variant={status === "Draft" ? "primary" : "secondary"}`. Sizes: `md` default in ERP, `sm` in dense rows/panels, `lg` in MES.

### IconButton

Always set `variant`: `ghost` for icons sitting on a surface or row (panel toggles, chevrons, close, drag handle, row ⋮); `secondary` for standalone controls that must look like buttons (header ⋮, Copy, pagination, refresh); `solid` on tinted surfaces (⋮ in explorer trees). Header ⋮ is `size="sm"`. aria-label for ⋮: "More options".

### Badge

`secondary` neutral tags · `outline` identifiers/versions · color names for ad-hoc semantic facts. Prefer color names (`red`) over `destructive`; `default` (primary-filled) is almost unused.

### Others

- `Alert`: `destructive` (blocking error), `warning` (needs attention), `info` (context). Use inside modals/forms for conditions, not for action results (those are toasts).
- `Heading` sizes: `h3` screens/sections, `h4` record header, `h2` via Table.
- `Subheading`: `heavy` reports, `light` Properties/sidebars.
- `ModalContent size`: default `medium`; `small` confirm-ish; `large/xlarge/xxlarge` when listing lines. `DrawerContent size`: default `md` (1/3), `lg` (1/2), `xl`, `full`.
- `Switch`: `small` in dense lists, default elsewhere.
- `DateTime variant`: `date` (default for business dates), `absolute`, `relative`, `time`.

## 4. Do-not-use list

| Don't | Use instead |
| --- | --- |
| `ActionBar`, `Toggle` (standalone), `TVColorBars`, `Brackets`, `TextShimmer`, `AutodeskViewer` | — (dead) |
| `Progress` | `BarProgress` |
| `Paragraph` | `text-sm text-muted-foreground` |
| `Kbd` for shortcuts | Button `shortcut` / `ShortcutKey` |
| `TabsTrigger variant` | (prop is ignored) |
| `useKeyboardShortcuts`, `LoadingBars` | deleted — `shortcut`/`useShortcutKeyMap`; `CarbonPulse` |
| `Spinner className="size-8"` | `Spinner size={32}` (inline style wins over classes) |
| `IconButton` without `variant` | explicit variant |
| Raw `<button>` styled by hand | `Button`/`IconButton` (a bare `<button>` is OK only as an unstyled full-row hit target, e.g. a tree row, with focus-visible styles) |
| Hand-rolled delete confirm, `window.confirm` | `ConfirmDelete` |
| Hand-rolled `animate-spin` icons | `Spinner` / `isLoading` |
| `Badge` for lifecycle status | `Status` |
| `FormLabel`/`FormError` outside `FormControl` (throws → 500) | plain `<label>` / heading |

## 5. Gaps — patterns that are hand-rolled today

Carbon has no shared component yet for these; match the existing hand-rolled shape exactly (copy from the named exemplar) rather than inventing a variant:

- **Record header strip** — ~38 copies of the same container (exemplar `modules/sales/ui/SalesReturnOrders/SalesReturnOrderHeader.tsx`). Posting documents use the shared `DocumentPageHeader` (`components/DocumentPage/`) instead.
- **Properties panel** — 24 copies (`modules/quality/ui/Issue/IssueProperties.tsx`).
- **`*Status.tsx` wrappers** — one per entity (`modules/sales/ui/Quotes/QuoteStatus.tsx`).
- **Hover-revealed row action** and **dashed "add" row** — raw buttons in trees/lists.
- **Label/value lists** in panels (CardAttributes exists but is rarely used).

If your feature would create the _third_ copy of a gap pattern, consider proposing the shared component — but ask first (`packages/react/AGENTS.md` "Ask First" covers changing the barrel or widely used APIs).

## 6. Building a new component the Carbon way

Checklist for anything new:

1. **Place it right.** Generic, domain-free → `packages/react/src/{Name}.tsx` (flat, exported from the barrel — ask first). Knows about Carbon data (items, people, storage, company TZ) → `apps/erp/app/components/` (or the module's `ui/`). MES-only → `apps/mes/app/components/`.
2. **Compose primitives** (Radix-based parts, `Button`, `Popover`, `Badge`, `Card`) — don't re-implement focus, portals, keyboard handling or loading.
3. **Variants via `cva`** with _semantic_ names (`secondary`, `destructive`, `heavy`) — not `blue`, `big`. Merge classes with `cn()`. `forwardRef` + `displayName`; `asChild` where a Link may need to be the element. Compound parts (`XHeader/XBody`) over config objects, unless the content is data-driven.
4. **Tokens only.** Colors from §1 of `foundations.md`; radius `rounded-md` (controls) or `rounded-lg` (boxes); sizes on the control scale (h-6/8/10/11/12); spacing 1/2/4.
5. **States:** hover `bg-accent` or `bg-muted`; selected `bg-accent/60`; focus `focus-visible:` ring (reuse `focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50` for fields/cards); disabled `opacity-50` + `cursor-not-allowed`/`pointer-events-none`; loading via `isLoading`; invalid `border-destructive`. Pair every hover-reveal with `focus-visible`/`group-focus-within`.
6. **Motion:** property-scoped transition 150–200ms ease-out; press `active:scale-[0.96]`; `motion-reduce:` fallback; `AnimatePresence initial={false}`.
7. **Copy:** all strings via Lingui; aria-labels translated.
8. **Dark mode + a non-zinc theme** checked.
9. **MES variant?** If operators will use it, give it a touch size (`lg`, ≥44px) rather than a separate component.
10. **One concept, one component:** if it replaces ad-hoc markup elsewhere, say so in your summary and offer to sweep the call sites (don't do it unasked).
