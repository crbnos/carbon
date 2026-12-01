// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, type Locator, type Screen } from "e2e";
import type { FieldValue, FieldValues, Form } from "./form.ts";
import {
  type ActionKey,
  getFieldId,
  getRegistryId,
  type ScopeKey
} from "./registry.ts";

/**
 * The app as a test sees it: actions, fields, forms and dialogs found by their
 * test ids. Every call waits until the app is idle before it acts, so a test
 * never sleeps and never types into a page that is not live yet.
 */
export interface Ui {
  /** A button or menu item. */
  action(key: ActionKey): Action;
  /** Fills the form's fields, in the order given, and saves it. A field given
   *  as undefined is left as it is. */
  save<Input extends FieldValues>(
    form: Form<Input>,
    input: NoInfer<Input>
  ): Promise<void>;
  /** Taps this scope's submit button and waits for the app to answer. */
  submit(): Promise<void>;
  /** The same calls, inside a dialog or a form. */
  within(key: ScopeKey): Ui;
  /** Waits until the page is hydrated and no navigation or request runs. */
  idle(): Promise<void>;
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
): Ui {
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

  const within = (key: ScopeKey) =>
    createUi(screen, page, scope.getByTestId(getRegistryId(key)));

  const action = (key: ActionKey): Action => {
    const id = getRegistryId(key);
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
    const id = getFieldId(name);
    const group = scope.getByTestId(id);
    const type = await group.getAttribute("data-field-type");
    await fillField(page, group, type, String(value), `${id} (${type})`);
  };

  return {
    action,
    within,
    submit,
    async save({ within: key, ...form }, input) {
      if (key) return within(key).save(form, input);
      for (const [name, value] of Object.entries(input)) {
        if (value !== undefined) await fill(name, value);
      }
      await submit();
    },
    idle: () => idle()
  };
}

/** Fills one field group by the widget its `data-field-type` names. */
async function fillField(
  page: Page,
  group: Locator,
  type: string | null,
  value: string,
  label: string
) {
  switch (type) {
    case "text":
    case "number": {
      const input = group.getByRole("textbox");
      await input.fill(value);
      // A number field formats and keeps its value when it loses focus.
      await input.press("Tab");
      return;
    }
    case "boolean": {
      const toggle = group.getByRole("switch");
      if ((await toggle.isChecked()) !== (value === "true")) await toggle.tap();
      return;
    }
    case "select":
    case "combobox": {
      // The list opens in a popover outside the field; the trigger names it.
      // Read the name first: an open popover hides the rest of the page.
      const trigger = group.getByRole("combobox");
      const popoverId = await trigger.getAttribute("aria-controls");
      if (!popoverId) throw new Error(`${label}: its trigger names no popover`);
      await trigger.tap();
      const popover = page.locator(`[id="${popoverId}"]`);
      if (type === "select") {
        await popover.getByRole("option", value).tap();
      } else {
        // A searchable list names an option by more than its key ("P-100 Bracket"),
        // so after the search, pick the option that starts with what was typed.
        await popover.getByRole("combobox").fill(value);
        await popover.getByRole("option", startsWith(value)).tap();
      }
      // A pick can look up data that fills other fields (an item's price).
      // The trigger is busy until that answer lands.
      await expect
        .poll(() => trigger.getAttribute("aria-busy"), {
          message: `${label} never finished looking up its data`,
          timeout: ANSWER_TIMEOUT
        })
        .toBeNull();
      return;
    }
    default:
      throw new Error(`${label}: filling this kind of field is not built yet`);
  }
}

/** Matches a name that is `text`, or `text` followed by a space and more. */
function startsWith(text: string) {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}(\\s|$)`);
}
