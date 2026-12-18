// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useFetcher } from "react-router";
import { actionOutcome, serviceErrorMessage } from "./action-outcome";
import { toastServiceFailure } from "./toastServiceError";

export { actionOutcome, serviceErrorMessage };

type ActionData<T> = NonNullable<ReturnType<typeof useFetcher<T>>["data"]>;
/** What `onSuccess` / `onError` can receive: never a 422 with field errors
 *  or a refused save (`respond`'s `{ formError }`), which the form shows itself. */
type ActionResult<T> = Exclude<
  ActionData<T>,
  { fieldErrors: unknown } | { formError: unknown }
>;

/**
 * A fetcher for a mutation, with the result delivered to a callback instead of
 * an effect that watches `fetcher.data`. The mutation is still a router action:
 * submit it with `.submit(...)` or `<action.Form>`, exactly as with `useFetcher`.
 *
 * `onSettled` runs once each time a submission finishes, with or without data:
 * an action that redirects (most deletes) returns none. `onSuccess` /
 * `onError` run only when there is data. `onError` is for a result with
 * `success: false` or an `error`; everything else is a success. A 422 with
 * field errors (`validationError`) is neither: the form shows them itself.
 *
 * Without `onError`, a service function's error is shown as a toast. Other
 * error shapes are left to the action's own flash.
 *
 * The cache needs nothing from the caller: the root middleware marks every
 * loader entry stale after the action.
 */
export function useAction<T = any>(
  options: {
    key?: string;
    onSuccess?: (data: ActionResult<T>) => void;
    onError?: (data: ActionResult<T>) => void;
    /** Runs whenever a submission finishes, before `onSuccess` / `onError`. */
    onSettled?: (data: ActionData<T> | undefined) => void;
  } = {}
) {
  const fetcher = useFetcher<T>(options.key ? { key: options.key } : undefined);
  // The latest callbacks, so a new closure each render re-runs nothing.
  const callbacks = useRef(options);
  callbacks.current = options;
  const submitted = useRef(false);
  // The router renders its states in transitions, so React may never render
  // the busy one (a fast answer, a busy page): the submit's own promise then
  // says it is over, rendered in a transition after the router's own.
  const [settled, setSettled] = useState(0);
  const routerSubmit = fetcher.submit;
  const submit = useCallback<typeof routerSubmit>(
    (...args) => {
      submitted.current = true;
      const answered = routerSubmit(...args);
      void Promise.resolve(answered).finally(() =>
        startTransition(() => setSettled((n) => n + 1))
      );
      return answered;
    },
    [routerSubmit]
  );

  const { state, data } = fetcher;
  useEffect(() => {
    if (state !== "idle") {
      submitted.current = true;
      return;
    }
    if (!submitted.current) return;
    submitted.current = false;
    const outcome = actionOutcome(data);
    callbacks.current.onSettled?.((data ?? undefined) as ActionData<T>);
    if (outcome === "success") {
      callbacks.current.onSuccess?.(data as ActionResult<T>);
    } else if (outcome === "error") {
      if (callbacks.current.onError) {
        callbacks.current.onError(data as ActionResult<T>);
      } else {
        toastServiceFailure(data);
      }
    }
  }, [state, data, settled]);

  // A copy: React Router hands back the same object while nothing changes,
  // so writing `submit` onto it would wrap the wrapper.
  return useMemo(
    () => ({
      ...fetcher,
      submit,
      /** A submission is in flight (submitting, or reloading after it). */
      isPending: state !== "idle",
      /** The values being submitted, for showing them before the server answers. */
      pending: fetcher.formData
    }),
    [fetcher, submit, state]
  );
}
