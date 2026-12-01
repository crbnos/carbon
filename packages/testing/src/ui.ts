// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, type Locator, type Screen } from "e2e";
import type { FieldValue, FieldValues, Form } from "./form.ts";
import { getTestId, type TestIdName } from "./registry.ts";

/**
 * The app as a test sees it: actions, fields, forms and dialogs found by their
 * test ids. Every call waits until the app is idle before it acts, so a test
 * never sleeps and never types into a page that is not live yet.
 */
export interface Ui {
  /** A button or menu item. */
  action(name: TestIdName<"action">): Action;
  /** The same calls, inside a dialog. */
  dialog(name: TestIdName<"dialog">): Ui;
  /** Fills the form's fields, in the order given, and saves it. A field given
   *  as undefined is left as it is. */
  save<Input extends FieldValues>(
    form: Form<Input>,
    input: NoInfer<Input>
  ): Promise<void>;
  /** Taps this scope's submit button and waits for the app to answer. */
  submit(): Promise<void>;
  /** Waits until the page is hydrated and no navigation or request runs. */
  idle(): Promise<void>;
}

/** Where `save` fills: no test calls `fill`, whose names no form checks. */
interface Scope extends Ui {
  fill(name: string, value: FieldValue): Promise<void>;
}

export interface Action {
  locator: Locator;
  /**
   * Checks the action has an accessible name, then taps it. With
   * `waitForSubmission`, also waits for the save the tap starts to finish,
   * the reload after it included. The save shows as `aria-busy` on the
   * action or on its form.
   */
  tap(options?: { waitForSubmission?: boolean }): Promise<void>;
}

/**
 * What `ui` needs from e2e's `browser`: an element found by a CSS selector,
 * and a function run in the page.
 */
export interface Page {
  locator(selector: string): Locator;
  evaluate(fn: () => boolean): Promise<boolean>;
}

/**
 * Runs in the page before a tap. The tap's click names the control; from
 * then on this watches it and its form for `aria-busy`, to see that the tap
 * started a save. A `Button` is busy while `isLoading`, a `ValidatedForm`
 * while its post runs. Both functions run in the page, without this module,
 * so they share `window.__carbonTestSave` by name.
 */
function watchSave(): boolean {
  const watch: { watched: Element[]; started: boolean } = {
    watched: [],
    started: false
  };
  // Capture: this runs before the app's own click handler marks anything busy.
  const onClick = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest("[data-testid]") ?? event.target;
    const form =
      (control instanceof HTMLButtonElement && control.form) ||
      control.closest("form");
    watch.watched = form ? [control, form] : [control];
    // Sees a busy state that clears before the next poll.
    const observer = new MutationObserver(() => {
      if (watch.watched.some((el) => el.getAttribute("aria-busy") === "true")) {
        watch.started = true;
        observer.disconnect();
      }
    });
    for (const el of watch.watched) {
      observer.observe(el, {
        attributes: true,
        attributeFilter: ["aria-busy"]
      });
    }
    // A dialog that closes in the same click (job release) can be gone before
    // its button renders busy. A submission the router starts after the click
    // shows the save started too.
    const router = Reflect.get(window, "__reactRouterDataRouter");
    const unsubscribe = router?.subscribe(
      (state: {
        navigation: { state: string };
        fetchers: Map<string, { state: string }>;
      }) => {
        const submitting =
          state.navigation.state === "submitting" ||
          [...state.fetchers.values()].some((f) => f.state === "submitting");
        if (!submitting) return;
        watch.started = true;
        unsubscribe?.();
      }
    );
  };
  document.addEventListener("click", onClick, { capture: true, once: true });
  Reflect.set(window, "__carbonTestSave", watch);
  return true;
}

/**
 * Runs in the page. True once the watched save started and nothing watched
 * is busy now. A `ValidatedForm` is busy from the click, through its own
 * validation, until the router finished its post, so this never passes in
 * the moment before the router has the post. A dialog may close as soon as
 * its save starts, so a removed element counts as no longer busy; `idle`
 * then waits for the router to finish that save.
 */
function saveEnded(): boolean {
  const watch = Reflect.get(window, "__carbonTestSave");
  // Set before the tap, so it is gone only when a new document replaced the
  // page: the save answered with a full load.
  if (!watch) return true;
  const busy = watch.watched.some(
    (el: Element) => el.isConnected && el.getAttribute("aria-busy") === "true"
  );
  if (busy) watch.started = true;
  return watch.started && !busy;
}

/**
 * Runs in the page. True once the page is hydrated and React Router has no
 * navigation, reload or fetcher in flight. The framework puts its router on
 * `window.__reactRouterDataRouter`. A held revalidation (`useRevalidator` in
 * @carbon/react) starts in a microtask, so this never reads the gap before it.
 */
function isAppIdle(): boolean {
  // A literal: the function runs in the page, without this module.
  if (!document.documentElement.hasAttribute("data-app-hydrated")) return false;
  const router = Reflect.get(window, "__reactRouterDataRouter");
  if (!router) return false;
  const { navigation, revalidation, fetchers } = router.state;
  if (navigation.state !== "idle" || revalidation !== "idle") return false;
  for (const fetcher of fetchers.values()) {
    if (fetcher.state !== "idle") return false;
  }
  return true;
}

/**
 * How long a submit may take to answer. The dev server compiles a route the
 * first time it opens, which can take seconds.
 */
const ANSWER_TIMEOUT = 30_000;

/** `scope` narrows every lookup to a dialog or form. */
export function createUi(
  screen: Screen,
  page: Page,
  scope: Screen | Locator = screen
): Scope {
  const idle = async (timeout?: number) => {
    await expect
      .poll(() => page.evaluate(isAppIdle), {
        message: "the app never became idle",
        timeout
      })
      .toBe(true);
  };

  /** Taps `control`, then waits for the save it starts and the reload after. */
  const answered = async (what: string, control: Locator) => {
    // e2e's locator runs no code in the page, so the page finds the control
    // from the tap's click.
    await page.evaluate(watchSave);
    await control.tap();
    await expect
      .poll(() => page.evaluate(saveEnded), {
        message: `${what} saved nothing (a field error?)`,
        timeout: ANSWER_TIMEOUT
      })
      .toBe(true);
    await idle(ANSWER_TIMEOUT);
  };

  const within = (id: string) => createUi(screen, page, scope.getByTestId(id));

  const action = (name: TestIdName<"action">): Action => {
    const id = getTestId("action", name);
    const locator = scope.getByTestId(id);
    return {
      locator,
      async tap(options = {}) {
        await idle();
        await expect(
          locator,
          `${id} needs an accessible name`
        ).toHaveAccessibleName(/\S/);
        if (options.waitForSubmission) await answered(id, locator);
        else await locator.tap();
      }
    };
  };

  const submit = () => action("submit").tap({ waitForSubmission: true });

  const fill = async (name: string, value: FieldValue) => {
    await idle();
    const id = getTestId("field", name);
    await fillField(page, scope.getByTestId(id), value, id);
  };

  return {
    action,
    dialog: (name) => within(getTestId("dialog", name)),
    fill,
    submit,
    async save({ name: form }, input) {
      const scope = within(getTestId("form", form));
      for (const [name, value] of Object.entries(input)) {
        if (value !== undefined) await scope.fill(name, value);
      }
      await scope.submit();
    },
    idle: () => idle()
  };
}

/** The roles a field is filled through: what the person using it finds. */
const FILLABLE = ["switch", "combobox", "textbox", "spinbutton"] as const;

/** Fills a field by the role of what is in its group. */
async function fillField(
  page: Page,
  group: Locator,
  value: FieldValue,
  label: string
) {
  await expect(group, `${label} is not on the page`).toBeVisible();
  const found: (typeof FILLABLE)[number][] = [];
  for (const role of FILLABLE) {
    if ((await group.getByRole(role).count()) > 0) found.push(role);
  }
  const [role] = found;
  if (!role || found.length > 1) {
    throw new Error(
      `${label} must hold one of ${FILLABLE.join(", ")} to be filled; it holds ${found.join(" and ") || "none"}`
    );
  }
  const control = group.getByRole(role);
  switch (role) {
    case "textbox":
      await control.fill(String(value));
      // A number field formats and keeps its value when it loses focus.
      await control.press("Tab");
      return;
    case "switch":
      if ((await control.isChecked()) !== value) await control.tap();
      return;
    case "spinbutton":
      return fillDate(group, String(value), label);
    case "combobox":
      // An address is typed, with suggestions below it; a picker is opened.
      if ((await control.getAttribute("aria-autocomplete")) === "list") {
        await control.fill(String(value));
        await control.press("Tab");
        return;
      }
      return pick(page, control, String(value), label);
  }
}

/** Types a date, given as YYYY-MM-DD, into its year, month and day. */
async function fillDate(group: Locator, date: string, label: string) {
  const [year, month, day] = date.split("-");
  if (!year || !month || !day)
    throw new Error(`${label} takes a YYYY-MM-DD date, not "${date}"`);
  for (const [part, value] of Object.entries({ month, day, year })) {
    await group
      .getByRole("spinbutton", new RegExp(`^${part}`))
      .pressSequentially(value);
  }
}

/** Picks the option a picker lists as `value`, searching where it can be. */
async function pick(
  page: Page,
  trigger: Locator,
  value: string,
  label: string
) {
  // The list opens in a popover outside the field; the trigger names it.
  // Read the name first: an open popover hides the rest of the page.
  const popoverId = await trigger.getAttribute("aria-controls");
  if (!popoverId) throw new Error(`${label}: its trigger names no popover`);
  await trigger.tap();
  const popover = page.locator(`[id="${popoverId}"]`);
  const search = popover.getByRole("combobox");
  const options = popover.getByRole("option");
  await expect
    .poll(async () => (await search.count()) + (await options.count()), {
      message: `${label} opened no list`
    })
    .toBeGreaterThan(0);
  if ((await search.count()) > 0) {
    // A searchable list names an option by more than its key ("P-100 Bracket"),
    // so after the search, pick the option that starts with what was typed.
    await search.fill(value);
    await popover.getByRole("option", startsWith(value)).tap();
  } else {
    // By its text: an icon beside it (a deadline's priority) is in its name.
    await options.filter({ hasText: exactly(value) }).tap();
  }
  // A pick can look up data that fills other fields (an item's price).
  // The trigger is busy until that answer lands.
  await expect
    .poll(() => trigger.getAttribute("aria-busy"), {
      message: `${label} never finished looking up its data`,
      timeout: ANSWER_TIMEOUT
    })
    .toBeNull();
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matches `text` and nothing more. */
const exactly = (text: string) => new RegExp(`^${escaped(text)}$`);

/** Matches a name that is `text`, or `text` followed by a space and more. */
function startsWith(text: string) {
  return new RegExp(`^${escaped(text)}(\\s|$)`);
}
