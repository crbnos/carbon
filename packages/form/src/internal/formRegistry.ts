// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { FormApi, FormScope } from "@rvf/react";
import { useEffect, useRef, useSyncExternalStore } from "react";

// Each ValidatedForm with an `id` is listed here by that id. A component that
// must sit outside its form (a drawer footer's Submit, beside a grid with
// forms of its own) finds the form's state through it. Only the lookup is
// shared: every form instance keeps its own store.
const scopes = new Map<string, FormScope<unknown>>();
// The same forms' APIs, for a component that renders the form and so sits
// outside it (`useFieldOfForm`). A ref: the API object is new on each render.
const forms = new Map<string, { current: FormApi<any> }>();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Lists a form's scope and API under its id while the form is mounted. */
export function useRegisterFormScope(
  id: string | undefined,
  scope: FormScope<unknown>,
  form: FormApi<any>
) {
  const latest = useRef(form);
  latest.current = form;
  useEffect(() => {
    if (!id) return;
    scopes.set(id, scope);
    forms.set(id, latest);
    notify();
    return () => {
      if (scopes.get(id) !== scope) return;
      scopes.delete(id);
      forms.delete(id);
      notify();
    };
  }, [id, scope]);
}

/** The API of the mounted form with this id, as it is now, or `undefined`. */
export const formById = (id: string) => forms.get(id)?.current;

/** The scope of the mounted form with this id, or `undefined`. */
export function useFormScopeById(id: string | undefined) {
  return useSyncExternalStore(
    subscribe,
    () => (id ? scopes.get(id) : undefined),
    () => undefined
  );
}
