// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readFile } from "node:fs/promises";
import { formatDate } from "@carbon/utils/date";
import { faker } from "@faker-js/faker/locale/en";
import {
  errors,
  expect,
  type Locator,
  type Page,
  type Request
} from "@playwright/test";
import { any, type FieldValue, type FieldValues, type Form } from "./form.ts";
import { getTestId, type TestIdName } from "./registry.ts";

/**
 * The app as a test uses it: actions, fields, forms and dialogs are found by
 * their test ids; what a page shows is read as a person reads it, by its text
 * and the names of its parts. Every call waits until the app is idle before it acts, so a test
 * never sleeps and never types into a page that is not live yet.
 */
export interface Ui {
  /** A button or menu item. */
  action(name: TestIdName<"action">): Action;
  /** The same calls, inside a dialog. */
  dialog(name: TestIdName<"dialog">): Ui;
  /** The same calls, inside a form. */
  form(name: TestIdName<"form">): Ui;
  /**
   * The same calls, inside a part of the page as a reader would name it:
   * `in("group", "Status")`, or the one `holding` a text that starts so:
   * `in("listitem", { holding: "Deburr" })`.
   */
  in(role: Role, name?: string | { holding: string }): Ui;
  /** The record's status, beside its title: `status().sees("Posted")`. */
  status(): Ui;
  /** The record's properties panel. */
  properties(): Ui;
  /** The line of a list that holds a text starting with `text`: a journal
   *  line by its account number, an operation by its description. */
  line(text: string): Ui;
  /** Passes once each `text` is on the page here, exactly. A date is given as
   *  YYYY-MM-DD and read as the app writes it; undefined is skipped. */
  sees(...texts: (string | RegExp | undefined)[]): Promise<void>;
  /** Passes when none of `texts` is on the page here once it is idle: a test
   *  that checks something did not happen pairs it with a `sees` of when it does. */
  lacks(...texts: (string | RegExp)[]): Promise<void>;
  /** The page's title: its first heading. */
  title(): Promise<string>;
  /** What the page gives for a term of a list, for a test that must act on
   *  what the app says: `read("Period End")` is "Nov 30, 2026". */
  read(label: string): Promise<string>;
  /** A link or button that names a record, by what it starts with: "T-100" for
   *  "T-100 Bracket", "JE-" for the one journal a search found. */
  named(record: string | RegExp): Locator;
  /** The switch that reads `name`, for a test that checks whether it is on:
   *  a setting's label stays the same either way. */
  switch(name: string): Locator;
  /**
   * Taps the button, link, choice, switch, menu item or list option that reads `name`. With `saves`, also
   * waits for the save it starts. An open dialog hides the page behind it, so
   * this is then the dialog's own.
   */
  press(name: string, options?: { saves?: boolean }): Promise<void>;
  /** Gives `file` to the file picker the button reading `name` opens, as a
   *  person picks a file from their computer. */
  attach(
    name: string,
    file: { name: string; mimeType: string; buffer: Buffer }
  ): Promise<void>;
  /** Types into the box labelled so, for one that is in no form of its own. A
   *  date is given as YYYY-MM-DD. */
  type(label: string, value: string | number): Promise<void>;
  /** What the list labelled so shows picked, for a test that puts back
   *  what it changed. */
  chosen(label: string): Promise<string>;
  /** Picks `value` from the list labelled so, for one that is in no form of
   *  its own or that saves when it is picked; `any` picks one it lists. */
  choose(label: string, value: string | typeof any): Promise<void>;
  /** Picks `file` in the file box labelled so, from the chooser it opens. */
  upload(label: string, file: UploadFile): Promise<void>;
  /** Taps the link or menu item that reads `name` and returns the file it
   *  downloads, as the person gets it. Fails when the download does. */
  download(name: string): Promise<{ name: string; text: string }>;
  /** Taps the button or link that reads `name`, which opens a file in a new
   *  tab (a PDF), and returns that file's type and bytes, as the signed-in
   *  person gets them; the tab is closed again. */
  openFile(name: string): Promise<{ type: string; body: Buffer }>;
  /** Types into the list labelled so to look for `text`, as a person does
   *  in a picker that lists nothing they want until searched (the people
   *  pickers). The list stays open; `press` picks from it. */
  search(label: string, text: string): Promise<void>;
  /** Types into a cell of a grid, found as a reader finds it: the row that
   *  holds `row`, under the heading `column`. */
  enter(row: string, column: string, value: string | number): Promise<void>;
  /** Fills the form's fields, in the order given, saves it, and returns what
   *  it entered. A field given as undefined is left as it is. */
  save<Input extends FieldValues>(
    form: Form<Input>,
    input: Filling<NoInfer<Input>>
  ): Promise<Input>;
  /** Passes once the fields here show these values. */
  shows(values: FieldValues): Promise<void>;
  /** Taps this scope's submit button and waits for the app to answer. */
  submit(): Promise<void>;
  /** The id of the record a save made and opened, from the page's address:
   *  `recordId("customer")` on `/x/customer/<id>/details`. */
  recordId(page: string): Promise<string>;
  /** Waits until the page is hydrated and no navigation or request runs. */
  idle(): Promise<void>;
}

/** A text file a person picks to upload: `{ name: "wbs.csv", mimeType: "text/csv", text }`. */
export type UploadFile = { name: string; mimeType: string; text: string };

/** What a form is filled with: any field may be one of those its picker lists. */
type Filling<Input extends FieldValues> = {
  [Key in keyof Input]: Input[Key] | typeof any;
};

/** Where `save` fills: no test calls `fill`, whose names no form checks. */
interface Scope extends Ui {
  fill(name: string, value: FieldValue | typeof any): Promise<FieldValue>;
}

type Role = Parameters<Page["getByRole"]>[0];

export interface Action {
  locator: Locator;
  /**
   * Checks the action has an accessible name, then taps it. With
   * `waitForSubmission`, also waits for the save the tap starts to finish,
   * the reload after it included. The save shows as `aria-busy` on the
   * action or on its form. With `waitForPage`, for a control that opens
   * another page, waits until that page is up: a link that leaves the app
   * (the ERP's link to the MES), or a button whose page's loader makes the
   * record and redirects to it (a purchase order's Invoice), which posts
   * nothing and can end before the button is drawn busy.
   */
  tap(options?: {
    waitForSubmission?: boolean;
    waitForPage?: boolean;
  }): Promise<void>;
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
    // The control itself, which a press finds by its name and which has no
    // test id, and the part with the test id around it, if any.
    const control =
      event.target.closest(
        'button, a, [role="button"], [role="menuitem"], [role="tab"], [role="radio"], [role="checkbox"], [data-testid]'
      ) ?? event.target;
    const named = control.closest("[data-testid]");
    const form =
      (control instanceof HTMLButtonElement && control.form) ||
      control.closest("form");
    watch.watched = [
      ...new Set([control, named, form].filter((el) => el !== null))
    ];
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
    // shows the save started too. Opening a page is not a save: a button that
    // makes its record by opening one is tapped with `waitForPage`.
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
 * Runs in the page. True once the page is hydrated, React Router has no
 * navigation, reload or fetcher in flight, React has put the router's
 * location on screen, the query cache (`window.clientCache`) loads and saves
 * nothing, and no part of the page says it is busy. Else false, with what
 * keeps the app busy on `window.__carbonTestBusy`, which a wait that runs
 * out reports. The framework puts its router
 * on `window.__reactRouterDataRouter`. A held revalidation (`useRevalidator`
 * in @carbon/react) starts in a microtask, so this never reads the gap before
 * it.
 *
 * React Router changes the URL and goes idle first, then renders the page in a
 * transition: until React commits it, the page shows the last location, whose
 * links still point where they did. `AppState` sets `data-app-location` to the
 * key of the location it commits.
 */
function appIdle(): boolean {
  // Inside: the function runs in the page, without this module.
  function appBusyWith(): string {
    const html = document.documentElement;
    if (!html.hasAttribute("data-app-hydrated")) return "hydrating";
    const router = Reflect.get(window, "__reactRouterDataRouter");
    if (!router) return "no router on the page";
    const { navigation, revalidation, fetchers, location } = router.state;
    if (navigation.state !== "idle")
      return `navigation ${navigation.state} to ${navigation.location?.pathname}`;
    if (revalidation !== "idle") return `revalidation ${revalidation}`;
    if (html.getAttribute("data-app-location") !== location.key)
      return `React has not shown ${location.pathname} yet`;
    for (const [key, fetcher] of fetchers) {
      if (fetcher.state !== "idle")
        return `fetcher ${key} ${fetcher.state} ${fetcher.formMethod ?? ""} ${fetcher.formAction ?? ""}`;
    }
    // What a page reads after it renders (a picker's options, the batches a
    // field checks a number against) goes through the apps' query cache. A
    // field left before its list arrived turned a valid batch down.
    const cache = Reflect.get(window, "clientCache");
    const [query] =
      cache?.getQueryCache().findAll({ fetchStatus: "fetching" }) ?? [];
    if (query) return `query ${JSON.stringify(query.queryKey)} loading`;
    if (cache?.isMutating()) return "a mutation saving";
    // A part that saves without the router says so itself.
    const busy = document.querySelector('[aria-busy="true"]');
    if (!busy) return "";
    const testId = busy.getAttribute("data-testid");
    return `${busy.tagName.toLowerCase()}${testId ? ` ${testId}` : ""} is busy`;
  }
  const busy = appBusyWith();
  Reflect.set(window, "__carbonTestBusy", busy);
  return busy === "";
}

/**
 * Runs in the page, on a control about to be tapped. Resolves with "" once
 * it can take the click, or with what stops it when `timeout` runs out. It
 * looks every frame; Playwright's click looks again only after a back-off.
 * A toast over it is closed, as a person closes one in their way. What else
 * covers it, or a control drawn again, is left to the click to wait out.
 */
function untilTappable(control: Element, timeout: number): Promise<string> {
  const end = performance.now() + timeout;
  const blocker = (): string => {
    if (!control.isConnected) return "";
    if (
      (control instanceof HTMLButtonElement && control.disabled) ||
      control.getAttribute("aria-disabled") === "true"
    )
      return "it is disabled";
    const box = control.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    // Off the screen: the click scrolls to it, then checks.
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return "";
    const top = document.elementFromPoint(x, y);
    const toast = top?.closest("[data-sonner-toast]");
    if (!toast || control.contains(top)) return "";
    toast.querySelector<HTMLElement>("[data-close-button]")?.click();
    return "a toast lies over it";
  };
  return new Promise((resolve) => {
    const look = () => {
      const why = blocker();
      if (!why || performance.now() > end) resolve(why);
      else requestAnimationFrame(look);
    };
    look();
  });
}

/**
 * Runs in the page. True once nothing the app saves is in flight: no
 * navigation, no fetcher posting, no query-cache mutation. A page that is not
 * the app yet has nothing to wait for. Opening a page through the router
 * while a fetcher posts leaves that fetcher "submitting" for good, where a
 * full page load dropped it, so `idle` would never pass after.
 */
function nothingSaving(): boolean {
  // Inside: the function runs in the page, without this module.
  function savingNow(): string {
    const router = Reflect.get(window, "__reactRouterDataRouter");
    const html = document.documentElement;
    if (!router || !html.hasAttribute("data-app-hydrated")) return "";
    const { navigation, fetchers } = router.state;
    if (navigation.state !== "idle")
      return `navigation ${navigation.state} to ${navigation.location?.pathname}`;
    for (const [key, fetcher] of fetchers) {
      if (fetcher.state === "submitting")
        return `fetcher ${key} posting to ${fetcher.formAction ?? ""}`;
    }
    const cache = Reflect.get(window, "clientCache");
    return cache?.isMutating() ? "a mutation saving" : "";
  }
  const busy = savingNow();
  Reflect.set(window, "__carbonTestBusy", busy);
  return busy === "";
}

/**
 * Runs in the page. Opens `to` (a path with its query) through the app's own
 * router, as a link a person follows would, and says whether that stands for
 * a page load: "loaded", or "reload" when the router went nowhere (no
 * hydrated app, a navigation held back, a redirect to another document), or
 * showed the route already open for another record, whose forms could still
 * hold what they took from the last one.
 *
 * The page already open would stay mounted and keep what the last visit left:
 * an open dialog, a form's values, a wizard's step. Record actions open their
 * record's page before each step, mostly the page already open. It is left
 * for the app's home first, as a person would, and then mounted afresh.
 */
async function openInApp(to: string): Promise<"loaded" | "reload"> {
  // A literal: the function runs in the page, without this module.
  const router = Reflect.get(window, "__reactRouterDataRouter");
  if (!router || !document.documentElement.hasAttribute("data-app-hydrated"))
    return "reload";
  const leaf = () => router.state.matches.at(-1)?.route.id;
  // Every navigation the router makes, to the same path too, is a new key:
  // false when it went nowhere. Each is drawn before the next starts
  // (`flushSync`): the router draws a navigation as a React transition, which
  // React drops when the next one overtakes it, so on a slow computer the
  // home was never drawn and the page already open kept its dialog.
  const go = async (path: string) => {
    const { key } = router.state.location;
    await router.navigate(path, { flushSync: true });
    return router.state.location.key !== key;
  };
  const from = leaf();
  const { pathname, search } = router.state.location;
  const want = new URL(to, location.origin);
  // A page load starts with no toasts; the last page's would stay over this
  // one (one the mouse rests on never times out). Closed as a person closes
  // them, before the new page shows its own.
  for (const close of document.querySelectorAll<HTMLElement>(
    "[data-sonner-toast] [data-close-button]"
  ))
    close.click();
  const again = pathname + search === want.pathname + want.search;
  if (again && (!(await go("/x")) || leaf() === from)) return "reload";
  if (!(await go(to))) return "reload";
  return !again && leaf() === from ? "reload" : "loaded";
}

/** Opens the app's pages: `app.goto("/x/part/new")`. */
export interface App {
  goto(path: string): Promise<void>;
  /**
   * Follows a link from the open page to `path` through the app's own
   * router, even to the same page of another record, which `goto` loads in
   * full. A page that changes only its record stays mounted: what it took
   * from the last record must still give way to the new one's.
   */
  follow(path: string): Promise<void>;
}

/**
 * The app's pages, opened as a person moves between them: through the app's
 * own navigation, at a quarter of a full page load's cost. A full load, as
 * `page.goto` does, when the page is not yet the app, the path is another
 * app's than the page's (a path is the ERP's, `baseURL`), or `openInApp` says
 * so. Either way it returns once the page is live, as every `ui` call waits
 * for: a page rendered on the server shows its links before they work.
 */
class PageApp implements App {
  constructor(
    private readonly page: Page,
    private readonly baseURL: string
  ) {}

  async goto(path: string) {
    await this.open(path);
    await createUi(this.page).idle();
  }

  async follow(path: string) {
    const { page } = this;
    const ui = createUi(page);
    await ui.idle();
    await page.evaluate(async (to) => {
      await Reflect.get(window, "__reactRouterDataRouter").navigate(to);
    }, path);
    await poll(() => new URL(page.url()).pathname, {
      message: `the app did not follow the link to ${path}`
    }).toBe(new URL(path, page.url()).pathname);
    await ui.idle();
  }

  private async open(path: string) {
    const { page } = this;
    const at = page.url();
    if (at.startsWith("http")) {
      // As `page.goto` reads it: a path is the ERP's, from any app's page.
      const target = new URL(path, this.baseURL);
      if (target.origin === new URL(at).origin) {
        // A save the last step started finishes first: a full page load
        // would cut it off too.
        await until(page, nothingSaving, {
          message: `a save was still running when opening ${path}`
        });
        const opened = await page.evaluate(
          openInApp,
          target.pathname + target.search
        );
        if (opened === "loaded") return;
      }
    }
    await page.goto(path);
  }
}

/** The app's pages in `page`; paths are `baseURL`'s. */
export function createApp(page: Page, baseURL: string): App {
  return new PageApp(page, baseURL);
}

/**
 * How long the app may take to answer a submit or settle a page. The dev
 * server compiles a route the first time it opens, which can take seconds.
 */
const ANSWER_TIMEOUT = 30_000;

/**
 * Waits as `expect.poll` does, looking again within 100 ms: most waits end in
 * a moment, and Playwright's own steps grow to a second between looks.
 *
 * A read that runs in the page while a full page load replaces it (the ERP's
 * link to the MES, a save that reloads) reads nothing, and the poll looks
 * again: Playwright's `expect.poll` gives up on a read that throws.
 */
const poll = <T>(
  read: () => T | Promise<T>,
  options: { message: string; timeout?: number }
) =>
  expect.poll(
    async () => {
      try {
        return await read();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/Execution context was destroyed|Cannot find context/.test(message))
          return undefined;
        throw error;
      }
    },
    { intervals: [25, 50, 100], ...options }
  );

/**
 * Waits until `check`, run in the page on every frame, returns true: the next
 * step starts within a frame of the app being ready. A full page load runs it
 * again in the new page. A wait that runs out says what `check` left on
 * `window.__carbonTestBusy`, if anything.
 */
async function until(
  page: Page,
  check: () => boolean,
  { message, timeout = ANSWER_TIMEOUT }: { message: string; timeout?: number }
) {
  try {
    await page.waitForFunction(check, undefined, { timeout });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    const busy = await page
      .evaluate(() => Reflect.get(window, "__carbonTestBusy"))
      .catch(() => undefined);
    throw new Error(busy ? `${message}: ${busy}` : message, { cause: error });
  }
}

/** Clicks `control` once it can take the click. */
async function tap(control: Locator) {
  await tappable(control);
  await control.click();
}

/** Waits until `control` can take a click (`untilTappable`). */
async function tappable(control: Locator) {
  const blocker = await control
    .evaluate(untilTappable, ANSWER_TIMEOUT)
    // A page that loads anew mid-wait: the click finds the control in it.
    .catch((error: unknown) => {
      if (error instanceof errors.TimeoutError) throw error;
      return "";
    });
  if (blocker) throw new Error(`${control} cannot be tapped: ${blocker}`);
}

/** The app as a test uses it in `page`; `scope` narrows every lookup to a
 *  dialog or form. */
export function createUi(page: Page, scope: Page | Locator = page): Scope {
  return new PageUi(page, scope);
}

/**
 * `Ui` on one page, within `scope`. A narrower part of the page (a dialog, a
 * form, a line) is another `PageUi` on the same page.
 */
class PageUi implements Scope {
  // A page's introduction, shown to a user until they dismiss it, lies over
  // the page's corner and what is under it. A person closes it and goes on.
  private readonly introduction: Locator;

  constructor(
    private readonly page: Page,
    private readonly scope: Page | Locator = page
  ) {
    this.introduction = page
      .getByRole("complementary", byName("Introduction"))
      .getByRole("button", byName("Dismiss"));
  }

  async idle(timeout = ANSWER_TIMEOUT) {
    const { page, introduction } = this;
    await this.settled(timeout);
    if ((await introduction.count()) === 0) return;
    // A toast can lie over its Dismiss, and one the mouse rests on never
    // times out: close them first, as a person would.
    await page.evaluate(() => {
      for (const close of document.querySelectorAll<HTMLElement>(
        "[data-sonner-toast] [data-close-button]"
      ))
        close.click();
    });
    // The panel can be leaving on its own: the last page's, fading out after
    // a move to a page with none. A click on it then waits for a button that
    // never comes back, so each click is short and the panel's absence ends it.
    await poll(
      async () => {
        if ((await introduction.count()) === 0) return true;
        await introduction.click({ timeout: 1000 }).catch(() => undefined);
        return (await introduction.count()) === 0;
      },
      { message: "the page's introduction would not close", timeout }
    ).toBe(true);
    await this.settled(timeout);
  }

  action(name: TestIdName<"action">): Action {
    const { page } = this;
    const id = getTestId("action", name);
    const locator = this.scope.getByTestId(id);
    return {
      locator,
      tap: async (options = {}) => {
        await this.idle();
        await expect(
          locator,
          `${id} needs an accessible name`
        ).toHaveAccessibleName(/\S/);
        if (options.waitForSubmission) return this.answered(id, locator);
        const leaving = page.url();
        await tap(locator);
        if (!options.waitForPage) return;
        await poll(() => page.url(), {
          message: `${id} opened no other page`,
          timeout: ANSWER_TIMEOUT
        }).not.toBe(leaving);
        await this.idle();
      }
    };
  }

  dialog(name: TestIdName<"dialog">) {
    return this.within(getTestId("dialog", name));
  }

  form(name: TestIdName<"form">) {
    return this.within(getTestId("form", name));
  }

  in(role: Role, name?: string | { holding: string }) {
    const { page, scope } = this;
    return createUi(
      page,
      name === undefined
        ? scope.getByRole(role)
        : typeof name === "string"
          ? scope.getByRole(role, byName(name))
          : scope
              .getByRole(role)
              .filter({ has: page.getByText(startsWith(name.holding)) })
    );
  }

  status() {
    return createUi(this.page, this.scope.getByRole("group", byName("Status")));
  }

  properties() {
    return createUi(
      this.page,
      this.scope.getByRole("region", byName("Properties"))
    );
  }

  line(text: string) {
    const { page, scope } = this;
    return createUi(
      page,
      scope
        .getByRole("listitem")
        .or(scope.getByRole("group"))
        .filter({ has: page.getByText(startsWith(text)) })
    );
  }

  async press(name: string, { saves = false } = {}) {
    const { page, scope } = this;
    await this.idle();
    const read = withShortcut(name);
    const control = scope
      .getByRole("button", byName(read))
      .or(scope.getByRole("link", byName(read)))
      .or(scope.getByRole("menuitem", byName(read)))
      // A menu item that switches a setting (the MES's Console Mode).
      .or(scope.getByRole("menuitemcheckbox", byName(read)))
      .or(scope.getByRole("tab", byName(read)))
      .or(scope.getByRole("radio", byName(read)))
      .or(scope.getByRole("checkbox", byName(read)))
      // A choice in an open list that adds it where it is pressed.
      .or(scope.getByRole("option", byName(read)))
      // A setting that saves as it is switched.
      .or(scope.getByRole("switch", byName(read)))
      // A field that opens a list, and an item of a tree list (the people pickers).
      .or(scope.getByRole("combobox", byName(read)))
      .or(scope.getByRole("treeitem", byName(read)))
      // Two that read the same are the same to a reader, such as an empty
      // list's "Add Line Item" and the one below every list.
      .first();
    // A link that leads to another page: the next step waits until this
    // one is left, or it could press the same control again on it. The
    // link's own address can lag a step behind as the page redraws.
    const leaving = new URL(page.url()).pathname;
    const href = await control.getAttribute("href");
    const leaves =
      href !== null && new URL(href, page.url()).pathname !== leaving;
    if (saves) await this.answered(name, control);
    else await tap(control);
    if (leaves) {
      await poll(() => new URL(page.url()).pathname, {
        message: `${name} did not leave ${leaving}`,
        timeout: ANSWER_TIMEOUT
      }).not.toBe(leaving);
      await this.idle();
    }
  }

  async attach(
    name: string,
    file: { name: string; mimeType: string; buffer: Buffer }
  ) {
    await this.idle();
    const chooser = this.page.waitForEvent("filechooser");
    await tap(
      this.scope.getByRole("button", byName(withShortcut(name))).first()
    );
    await (await chooser).setFiles(file);
    await this.idle();
  }

  async type(label: string, value: string | number) {
    const { scope } = this;
    await this.idle();
    if (isDate(String(value)))
      return fillDate(
        scope.getByRole("group", byName(label)),
        String(value),
        label
      );
    const box = scope.getByRole("textbox", byName(labelled(label)));
    await box.fill(String(value));
    await box.press("Tab");
    // One that saves as it is left is busy until the answer lands.
    await this.idle();
  }

  async chosen(label: string) {
    await this.idle();
    const trigger = this.scope.getByRole("combobox", byName(labelled(label)));
    const popoverId = await trigger.getAttribute("aria-controls");
    return popoverId ? this.page.evaluate(labelOf, popoverId) : textOf(trigger);
  }

  async choose(label: string, value: string | typeof any) {
    const { page } = this;
    await this.idle();
    const trigger = this.scope.getByRole("combobox", byName(labelled(label)));
    await pick(page, trigger, value, label);
    // A list that takes several stays open.
    if ((await trigger.getAttribute("aria-expanded")) === "true") {
      const listed = await trigger.getAttribute("aria-controls");
      await page
        .locator(`[id="${listed}"]`)
        .getByRole("combobox")
        .press("Escape");
    }
    await this.idle();
  }

  async upload(label: string, file: UploadFile) {
    await this.idle();
    const choosing = this.page.waitForEvent("filechooser");
    await tap(this.scope.getByLabel(labelled(label)));
    await (
      await choosing
    ).setFiles({
      name: file.name,
      mimeType: file.mimeType,
      buffer: Buffer.from(file.text)
    });
    await this.idle();
  }

  async download(name: string) {
    const { page, scope } = this;
    await this.idle();
    const control = scope
      .getByRole("link", byName(name))
      .or(scope.getByRole("menuitem", byName(name)))
      .first();
    const downloading = page.waitForEvent("download", {
      timeout: ANSWER_TIMEOUT
    });
    await tap(control);
    const file = await downloading;
    const failure = await file.failure();
    if (failure) throw new Error(`${name} downloaded nothing: ${failure}`);
    return {
      name: file.suggestedFilename(),
      text: await readFile(await file.path(), "utf8")
    };
  }

  async openFile(name: string) {
    const { page, scope } = this;
    await this.idle();
    const control = scope
      .getByRole("button", byName(name))
      .or(scope.getByRole("link", byName(name)))
      .or(scope.getByRole("menuitem", byName(name)))
      .first();
    // The new tab's first request is the file: a headless browser
    // downloads a PDF, so the tab itself never shows an address. A popup's
    // first request comes before its frame does.
    const fromTab = (request: Request) => {
      try {
        return request.frame().page() !== page;
      } catch {
        return true;
      }
    };
    const requested = page.context().waitForEvent("request", {
      predicate: (request) => request.isNavigationRequest() && fromTab(request),
      timeout: ANSWER_TIMEOUT
    });
    const opening = page.context().waitForEvent("page", {
      timeout: ANSWER_TIMEOUT
    });
    await tap(control);
    const at = (await requested).url();
    const response = await page.request.get(at);
    await (await opening).close();
    if (!response.ok())
      throw new Error(`${name} opened ${at}: ${response.status()}`);
    return {
      type: response.headers()["content-type"] ?? "",
      body: await response.body()
    };
  }

  async search(label: string, text: string) {
    await this.idle();
    const box = this.scope.getByRole("combobox", byName(labelled(label)));
    await tap(box);
    await box.pressSequentially(text);
  }

  async enter(row: string, column: string, value: string | number) {
    const { page, scope } = this;
    await this.idle();
    const headings = scope.getByRole("columnheader");
    const at = async () => {
      const texts = await headings.allInnerTexts();
      return texts.findIndex((text) => text.trim() === column);
    };
    await poll(at, {
      message: `no grid here has a column ${column}`
    }).toBeGreaterThanOrEqual(0);
    const cell = scope
      .getByRole("row")
      .filter({ has: page.getByText(startsWith(row)) })
      .getByRole("gridcell")
      .or(
        scope
          .getByRole("row")
          .filter({ has: page.getByText(startsWith(row)) })
          .getByRole("cell")
      )
      .nth(await at());
    await tap(cell);
    const box = cell.getByRole("textbox");
    await box.fill(String(value));
    await box.press("Tab");
    await this.idle();
  }

  async sees(...texts: (string | RegExp | undefined)[]) {
    await this.idle();
    for (const text of texts) {
      if (text === undefined) continue;
      const read = typeof text === "string" ? written(text) : text;
      await expect(
        this.scope.getByText(read, { exact: true }).first(),
        `the page does not show ${text}`
      ).toBeVisible();
    }
  }

  async lacks(...texts: (string | RegExp)[]) {
    await this.idle();
    for (const text of texts) {
      const read = typeof text === "string" ? written(text) : text;
      await expect(
        this.scope.getByText(read, { exact: true }),
        `the page shows ${text}`
      ).toHaveCount(0);
    }
  }

  async read(label: string) {
    await this.idle();
    let value = "";
    await poll(
      async () => {
        value = await this.page.evaluate(definitionOf, label);
        return value;
      },
      { message: `the page gives no ${label}` }
    ).not.toBe("");
    return value;
  }

  async title() {
    const { page, scope } = this;
    await this.idle();
    // A dialog that saved a record and led to its page can still be closing
    // over it, and its heading ("Build") would be read as the record's.
    if (scope === page) await expect(page.getByRole("dialog")).toHaveCount(0);
    return textOf(scope.getByRole("heading").first());
  }

  named(record: string | RegExp) {
    const name = typeof record === "string" ? startsWith(record) : record;
    return this.scope
      .getByRole("link", byName(name))
      .or(this.scope.getByRole("button", byName(name)));
  }

  switch(name: string) {
    return this.scope.getByRole("switch", byName(name));
  }

  async fill(name: string, value: FieldValue | typeof any) {
    await this.idle();
    return fillField(
      this.page,
      this.field(name),
      value,
      getTestId("field", name)
    );
  }

  submit() {
    return this.action("submit").tap({ waitForSubmission: true });
  }

  async save<Input extends FieldValues>(
    { name: form }: Form<Input>,
    input: Filling<NoInfer<Input>>
  ) {
    const inForm = this.within(getTestId("form", form));
    const entered: FieldValues = {};
    for (const [name, value] of Object.entries(input)) {
      if (value !== undefined) entered[name] = await inForm.fill(name, value);
    }
    await inForm.submit();
    const refusal = await this.page.evaluate(
      fieldError,
      getTestId("form", form)
    );
    if (refusal) throw new Error(`${form} was not saved: ${refusal}`);
    return entered as Input;
  }

  async shows(values: FieldValues) {
    await this.idle();
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) continue;
      await poll(() => readField(this.page, this.field(name), value), {
        message: `${getTestId("field", name)} shows something else`
      }).toEqual(value);
    }
  }

  async recordId(name: string) {
    await this.idle();
    const { pathname } = new URL(this.page.url());
    const opened = `/x/${name}/`;
    const [id] = pathname.slice(opened.length).split("/");
    if (!pathname.startsWith(opened) || !id || id === "new") {
      throw new Error(`no ${name} was made: the page is ${pathname}`);
    }
    return id;
  }

  // A loaded machine can take seconds to settle a page; waiting costs nothing
  // once it has.
  private async settled(timeout = ANSWER_TIMEOUT) {
    await until(this.page, appIdle, {
      message: "the app never became idle",
      timeout
    });
  }

  /** Taps `control`, then waits for the save it starts and the reload after. */
  private async answered(what: string, control: Locator) {
    const { page } = this;
    // First: closing a toast over the control is a click too.
    await tappable(control);
    // Set in the page before the tap, so it sees the tap's click first.
    await page.evaluate(watchSave);
    await control.click();
    await until(page, saveEnded, {
      message: `${what} saved nothing (a field error?)`
    });
    await this.idle();
  }

  private within(id: string) {
    return createUi(this.page, this.scope.getByTestId(id));
  }

  private field(name: string) {
    return this.scope.getByTestId(getTestId("field", name));
  }
}

/** The roles a field is filled through: what the person using it finds. */
const FILLABLE = ["switch", "combobox", "textbox", "spinbutton"] as const;

/** The roles in a field's group it is filled, and read, through. */
async function rolesIn(group: Locator) {
  const counts = await Promise.all(
    FILLABLE.map((role) => group.getByRole(role).count())
  );
  return FILLABLE.filter((_, at) => (counts[at] ?? 0) > 0);
}

/** Fills a field by the role of what is in its group; returns what it entered. */
async function fillField(
  page: Page,
  group: Locator,
  value: FieldValue | typeof any,
  label: string
): Promise<FieldValue> {
  await expect(group, `${label} is not on the page`).toBeVisible();
  const found = await rolesIn(group);
  const [role] = found;
  if (!role || found.length > 1) {
    throw new Error(
      `${label} must hold one of ${FILLABLE.join(", ")} to be filled; it holds ${found.join(" and ") || "none"}`
    );
  }
  const control = group.getByRole(role);
  // An address is typed, with suggestions below it; a picker is opened.
  const isPicker =
    role === "combobox" &&
    (await control.getAttribute("aria-autocomplete")) !== "list";
  if (isPicker) return pick(page, control, value, label);
  if (value === any) throw new Error(`${label} is not a picker`);
  switch (role) {
    case "switch":
      if ((await control.isChecked()) !== value) await tap(control);
      break;
    case "spinbutton":
      await fillDate(group, String(value), label);
      break;
    default:
      await control.fill(String(value));
      // A number field formats and keeps its value when it loses focus.
      await control.press("Tab");
  }
  return value;
}

/** What a field shows, as a value like `like`: a formatted number as the number. */
async function readField(page: Page, group: Locator, like: FieldValue) {
  const [role] = await rolesIn(group);
  if (!role) {
    // Text beside its label, not a control: a date is as the app writes it.
    // The value as a whole, after the label: 1 is not the 1 of "10".
    const text = await textOf(group);
    const shown = new RegExp(`(^| )${escaped(written(String(like)))}( |$)`);
    return shown.test(text) ? like : text;
  }
  const control = group.getByRole(role);
  if (role === "switch") return control.isChecked();
  if (role === "spinbutton") {
    const part = async (name: string) =>
      (
        await textOf(group.getByRole(role, byName(new RegExp(`^${name}`))))
      ).padStart(2, "0");
    return `${await part("year")}-${await part("month")}-${await part("day")}`;
  }
  const popoverId =
    role === "combobox" ? await control.getAttribute("aria-controls") : null;
  const isTyped =
    role === "textbox" ||
    (await control.getAttribute("aria-autocomplete")) === "list";
  const text = isTyped
    ? await control.inputValue()
    : popoverId
      ? await page.evaluate(labelOf, popoverId)
      : await textOf(control);
  return typeof like === "number" ? Number(text.replace(/[^\d.-]/g, "")) : text;
}

/** Runs in the page. The message of the first field the form marks invalid. */
function fieldError(formId: string): string {
  const invalid = document.querySelector(
    `[data-testid="${formId}"] [role="group"][data-invalid]`
  );
  return invalid?.textContent ?? "";
}

/** Types a date, given as YYYY-MM-DD, into its year, month and day. */
async function fillDate(group: Locator, date: string, label: string) {
  const [year, month, day] = date.split("-");
  if (!year || !month || !day)
    throw new Error(`${label} takes a YYYY-MM-DD date, not "${date}"`);
  // A picker filled just before gives focus back to its own field a moment
  // after its list has gone (13 ms in a measured run), and a key typed then
  // lands there: "12" typed into the month read 01. A person who sees the
  // wrong date types it again. The date the form posts is the field's hidden
  // input; a date and time posts a UTC instant, whose day can differ, and is
  // not checked.
  const posted = group.locator('input[type="hidden"]');
  await poll(
    async () => {
      for (const [part, value] of Object.entries({ month, day, year })) {
        await group
          .getByRole("spinbutton", byName(new RegExp(`^${part}`)))
          .pressSequentially(value);
      }
      if ((await posted.count()) === 0) return true;
      const value = await posted.first().inputValue();
      return !isDate(value) || value === date;
    },
    { message: `${label} does not take ${date}` }
  ).toBe(true);
}

/** Picks the option a picker lists as `value`, searching where it can be;
 *  returns what the field then shows. */
async function pick(
  page: Page,
  trigger: Locator,
  value: FieldValue | typeof any,
  label: string
) {
  // The list opens in a popover outside the field; the trigger names it.
  // Read the name first: an open popover hides the rest of the page.
  const popoverId = await trigger.getAttribute("aria-controls");
  if (!popoverId) throw new Error(`${label}: its trigger names no popover`);
  await tap(trigger);
  let clickedAt = Date.now();
  const popover = page.locator(`[id="${popoverId}"]`);
  const search = popover.getByRole("combobox");
  const options = popover.getByRole("option");
  // Some lists show nothing until searched (the people pickers): a person
  // types the name they are after first.
  await poll(
    async () => {
      // A click while the page still draws itself (a field taking focus) can
      // leave the list shut: a person who sees it still shut a moment later
      // clicks it again. Sooner, the list may only be opening.
      if (
        Date.now() - clickedAt > 1000 &&
        (await trigger.getAttribute("aria-expanded")) === "false"
      ) {
        await trigger.click();
        clickedAt = Date.now();
      }
      return (await options.count()) + (await search.count());
    },
    { message: `${label} lists nothing` }
  ).toBeGreaterThan(0);
  if (value !== any && (await search.count()) > 0) {
    await search.fill(String(value));
  }
  await poll(() => options.count(), {
    message: `${label} lists nothing`
  }).toBeGreaterThan(0);
  if (value === any) {
    // The list can draw itself again while it loads, and an option's place
    // in it changes: choose one by what it reads, which stays.
    // Read in one look at the page: asking each option in turn waits for
    // one that has just been redrawn.
    const listed = async () => {
      const options: { text: string; checkable: boolean }[] = JSON.parse(
        await page.evaluate(optionsOf, popoverId)
      );
      return options;
    };
    let names: string[] = [];
    await poll(
      async () => {
        names = pickable(await listed());
        return names.length;
      },
      { message: `${label} lists nothing to pick` }
    ).toBeGreaterThan(0);
    const name = faker.helpers.arrayElement(names);
    await poll(
      async () => {
        const at = (await listed()).findIndex(({ text }) => text === name);
        if (at < 0) return false;
        return clicked(options.nth(at));
      },
      { message: `${label} no longer lists ${name}` }
    ).toBe(true);
  } else {
    // A searchable list names an option by more than its key ("P-100
    // Bracket"): after the search, the option that starts with what was typed.
    // Any other: by its text, as an icon beside it (a deadline's priority) is
    // in its name; or by its name, as a line of help below it is in its text.
    const read = exactly(String(value));
    const option = popover
      .getByRole("option", byName(startsWith(String(value))))
      .or(options.filter({ hasText: read }))
      .or(popover.getByRole("option", byName(read)))
      .first();
    // A list can close itself while the field's options load (a supplier's
    // contacts). A person opens it again.
    await poll(
      async () => {
        if ((await popover.count()) === 0) await trigger.click();
        if ((await search.count()) > 0) await search.fill(String(value));
        if ((await option.count()) === 0) return false;
        return clicked(option);
      },
      { message: `${label} does not list ${value}` }
    ).toBe(true);
  }
  // A pick can look up data that fills other fields (an item's price).
  // The trigger is busy until that answer lands.
  await poll(() => trigger.getAttribute("aria-busy"), {
    message: `${label} never finished looking up its data`,
    timeout: ANSWER_TIMEOUT
  }).toBeNull();
  return page.evaluate(labelOf, popoverId);
}

/** Clicks a picker's option; false when it is gone before the click lands.
 *  A list draws itself again while it loads, or closes itself: the option
 *  found a moment ago is no longer on the page, and a click with no bound
 *  waits for it past the test's own timeout. Short, so the caller looks again:
 *  it opens the list once more and finds the option anew, as a person does. */
async function clicked(option: Locator) {
  try {
    await option.click({ timeout: 1000 });
    return true;
  } catch (error) {
    if (error instanceof errors.TimeoutError) return false;
    throw error;
  }
}

/** Runs in the page. What a list of terms gives for one: the `dd` of a `dt`. */
function definitionOf(label: string): string {
  const term = [...document.querySelectorAll("dt")].find(
    (candidate) => candidate.textContent.trim() === label
  );
  return term?.nextElementSibling?.textContent.trim() ?? "";
}

/** Runs in the page. What each option of a picker reads, pictures beside it
 *  included, and whether it can be checked. */
function optionsOf(popoverId: string): string {
  const options = document.querySelectorAll(
    `[id="${popoverId}"] [role="option"]`
  );
  return JSON.stringify(
    [...options].map((option) => ({
      text: (option.textContent ?? "").trim(),
      checkable: option.hasAttribute("aria-checked")
    }))
  );
}

/** What the options a person could pick read: a picker that can create one
 *  lists a "Create …" row too, the one with no checked state. */
function pickable(options: { text: string; checkable: boolean }[]) {
  const named = options.filter(({ text }) => text !== "");
  const checkable = named.filter((option) => option.checkable);
  // Sorted: what faker picks does not depend on the order they loaded in.
  return (checkable.length > 0 ? checkable : named)
    .map(({ text }) => text)
    .toSorted();
}

/** Runs in the page. What a picker's trigger reads, without the pictures beside
 *  it: an avatar's initials, an icon. */
function labelOf(popoverId: string): string {
  const trigger = document.querySelector(`[aria-controls="${popoverId}"]`);
  const label = trigger?.cloneNode(true);
  if (!(label instanceof Element)) return "";
  for (const picture of label.querySelectorAll(
    '[aria-hidden="true"], [role="presentation"]'
  ))
    picture.remove();
  return label.textContent.trim();
}

/** Whitespace, or an icon font's glyph (a private-use code point). */
const GLYPH_OR_SPACE = "[\\s\\p{Co}]";

/**
 * A control's name as a reader names it: a string matches the whole name,
 * case-sensitively, with an icon's glyph allowed wherever the name has a
 * space, begins or ends ("Login" names the button " Login").
 * Playwright otherwise matches a string anywhere in the name. A quote or
 * `>>` is escaped: under the `u` flag Playwright writes the pattern into its
 * selector as it is.
 */
function byName(name: string | RegExp) {
  if (name instanceof RegExp) return { name };
  const body = name
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"))
    .join(`${GLYPH_OR_SPACE}+`)
    .replace(/["'`]/g, (quote) => `\\x${quote.charCodeAt(0).toString(16)}`)
    .replace(/>>/g, ">\\x3e");
  return {
    name: new RegExp(`^${GLYPH_OR_SPACE}*${body}${GLYPH_OR_SPACE}*$`, "u")
  };
}

/** A part's text as it is drawn (hidden placeholders left out), its spaces collapsed. */
async function textOf(locator: Locator) {
  return (await locator.innerText()).replace(/\s+/g, " ").trim();
}

/** A date as a form posts it. */
const isDate = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text);

/** How the app writes what a test has: a date of a form, as a reader sees it. */
const written = (text: string) => (isDate(text) ? formatDate(text) : text);

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matches `text` and nothing more. */
const exactly = (text: string) => new RegExp(`^${escaped(text)}$`);

/** A shortcut as a control's name ends with it (`ShortcutKey` in
 *  @carbon/react): keys joined by "+", or one key alone. */
const SHORTCUT = `(?:[A-Za-z0-9⌘⌃⇧⌥]+(?:\\+\\S+)+|[A-Za-z0-9]|${[
  "ENTER",
  "ESC",
  "ESCAPE",
  "SPACE",
  "BACKSPACE",
  "DELETE",
  "TAB",
  "HOME",
  "END",
  "PAGEUP",
  "PAGEDOWN",
  "ARROWUP",
  "ARROWDOWN",
  "ARROWLEFT",
  "ARROWRIGHT"
]
  .flatMap((key) => [key, key.toLowerCase()])
  .join("|")}|[Ff]\\d{1,2})`;

/** Matches a control's name, with the keys it lists after it: "Save MOD+ENTER".
 *  Not a longer name: "New" is not "New RFQ". */
const withShortcut = (text: string) =>
  new RegExp(`^${escaped(text)}( ${SHORTCUT})?$`);

/** Matches a field's name: its label, with the "Optional" a field that may be
 *  left empty shows after it. */
function labelled(label: string) {
  return new RegExp(`^${escaped(label)}( Optional)?$`);
}

/** Matches a name that is `text`, or `text` followed by a space or colon and more. */
function startsWith(text: string) {
  return new RegExp(`^${escaped(text)}(${/\w$/.test(text) ? "[\\s:]|$" : ""})`);
}
