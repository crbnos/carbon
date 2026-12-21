// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  OperatingSystemContextProvider,
  TooltipProvider,
  ViewportProvider
} from "@carbon/react";
import { setupI18n } from "@lingui/core";
import { I18nProvider as LinguiProvider } from "@lingui/react";
import { I18nProvider } from "@react-aria/i18n";
import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import {
  type ActionFunction,
  createMemoryRouter,
  RouterProvider
} from "react-router";

const doNothing = () => undefined;

// No catalog: a message shows its source text.
const i18n = setupI18n({ locale: "en", messages: { en: {} } });

// jsdom has no matchMedia, which Carbon's viewport hook reads: no media query matches.
if (typeof window !== "undefined" && !window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: doNothing,
    removeListener: doNothing,
    addEventListener: doNothing,
    removeEventListener: doNothing,
    dispatchEvent: () => false
  });
}

// jsdom has no elementFromPoint, which input-otp calls on a timer.
if (typeof document !== "undefined" && !document.elementFromPoint) {
  document.elementFromPoint = () => null;
}

// jsdom has no scrollIntoView, which focusing an invalid field calls.
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = doNothing;
}

// jsdom has no ResizeObserver, which Radix popovers and selects create.
if (typeof window !== "undefined" && !window.ResizeObserver) {
  window.ResizeObserver = class {
    observe = doNothing;
    unobserve = doNothing;
    disconnect = doNothing;
  };
}

/**
 * A route action that answers after 50 ms, as a request over the network does.
 * An action that answers at once lets React Router skip its "submitting" state,
 * which the form waits for before it runs its after-submit work.
 */
export function answerLater<T>(result: T): ActionFunction {
  return () => new Promise((resolve) => setTimeout(() => resolve(result), 50));
}

/**
 * Waits out a submit: longer than `answerLater`'s 50 ms and the render after
 * the answer, so what a test reads next is what the user sees once it is over.
 */
export const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 150)));

/**
 * Renders a form as the page of one React Router route, so `ValidatedForm`
 * submits to a real route action. `action` defaults to one that answers null after 50 ms.
 * `/elsewhere` is a second page to navigate to.
 * The providers are the ones the ERP root gives every page (`apps/erp/app/root.tsx`).
 */
export function renderForm(
  ui: ReactElement,
  options: { action?: ActionFunction } = {}
) {
  const router = createMemoryRouter(
    [
      { path: "/", element: ui, action: options.action ?? answerLater(null) },
      // A second page, so a test can navigate away from the form.
      { path: "/elsewhere", element: <p>Elsewhere</p> }
    ],
    { initialEntries: ["/"] }
  );
  return {
    router,
    ...render(
      <OperatingSystemContextProvider platform="mac">
        <ViewportProvider initialViewport="desktop">
          <LinguiProvider i18n={i18n}>
            <I18nProvider locale="en-US">
              <TooltipProvider>
                <RouterProvider router={router} />
              </TooltipProvider>
            </I18nProvider>
          </LinguiProvider>
        </ViewportProvider>
      </OperatingSystemContextProvider>
    )
  };
}
