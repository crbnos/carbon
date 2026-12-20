// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The ERP's router, bound to a caller: `registerCarbon` hands it to
// `registerApi` (`@carbon/auth/auth.server`), so `authorize(request)` returns
// `api`. Plus `respond(request, result)` for a form that navigates. The app
// passes its router in, so this package never imports app code.

import { error, staysOnForm, success } from "@carbon/auth";
import { type CallerAuth, registerApi } from "@carbon/auth/auth.server";
import { flash, flashData } from "@carbon/auth/session.server";
import type { FailureReason } from "@carbon/utils/error-reason";
import type { FormError } from "@carbon/utils/form-error";
import { redirect } from "@carbon/utils/redirect";
import type { z } from "zod";
import {
  type RouteResult,
  type ServiceContext,
  type ServiceFn,
  toResult
} from "./service-fn.server";

export { dataOrThrow } from "./service-fn.server";

/** A tree of service functions, each bound to one caller. */
export type Api<T> = {
  [K in keyof T]: T[K] extends ServiceFn<infer I, infer _R>
    ? (input: z.input<I>) => Promise<RouteResult<Awaited<ReturnType<T[K]>>>>
    : Api<T[K]>;
};

/**
 * Called once at server start: the app's router, its context for a caller,
 * and `loadersRefuseInPlace` (`ApiRegistration`). The app states `api`'s type
 * on `Register` (`@carbon/auth/auth.server`).
 */
export function registerCarbon<R extends object>({
  router,
  context,
  loadersRefuseInPlace
}: {
  router: R;
  context: (auth: CallerAuth) => ServiceContext;
  loadersRefuseInPlace?: boolean;
}) {
  registerApi({
    bind: (auth) => bindServiceFns(router, context(auth)),
    loadersRefuseInPlace
  });
}

// ponytail: a Proxy per namespace read; bind eagerly if a hot path ever shows it.
/** Every service function under `node`, called with `ctx` and returned as a route sends it. */
export function bindServiceFns<T extends object>(
  node: T,
  ctx: ServiceContext
): Api<T> {
  return new Proxy(node, {
    get(target, key) {
      const child = Reflect.get(target, key);
      if (typeof child === "function") {
        const fn = child as unknown as ServiceFn<z.ZodType, unknown>;
        return (input: unknown) => fn(ctx, input).then(toResult);
      }
      if (child !== null && typeof child === "object") {
        return bindServiceFns(child, ctx);
      }
      return child;
    }
  }) as Api<T>;
}

type Refusal = { message: string; title?: string; reason?: FailureReason };
type RedirectOptions = {
  message?: string;
  description?: string;
  onError?: string;
};
/** What a refused POST that stays on its form returns instead of redirecting. */
type FormErrorData = Awaited<
  ReturnType<typeof flashData<{ formError: FormError }>>
>;
type Responder<Stay> = {
  /** With `onError`, a refusal redirects there: nothing stays on the form. */
  redirect(
    to: string,
    options: RedirectOptions & { onError: string }
  ): Promise<never>;
  redirect(to: string, options?: RedirectOptions): Promise<Stay>;
};

/**
 * The response to a form that NAVIGATES (no fetcher, so no `useAction` to
 * toast the result): `respond(request, result).redirect(to, { message })`
 * redirects with `message` as the flash. A refused POST from the page that
 * owns the action stays on its form, with the error as the flash and as
 * `{ formError }` (shown by `ValidatedForm`), so what was typed is kept. It
 * goes to `onError` instead when given; a loader, or a post from another page
 * to an action-only route, still redirects (`staysOnForm`). A form submitted through a
 * fetcher returns the result instead.
 */
export function respond(
  request: Request,
  result: { error: null }
): Responder<never>;
export function respond(
  request: Request,
  result: { error: Refusal | null }
): Responder<FormErrorData>;
export function respond(
  request: Request,
  result: { error: Refusal | null }
): Responder<FormErrorData> {
  function redirectTo(
    to: string,
    options: RedirectOptions & { onError: string }
  ): Promise<never>;
  function redirectTo(
    to: string,
    options?: RedirectOptions
  ): Promise<FormErrorData>;
  async function redirectTo(
    to: string,
    { message, description, onError }: RedirectOptions = {}
  ) {
    if (result.error) {
      const failure = {
        ...error(null, result.error.title ?? result.error.message),
        ...(result.error.reason && { reason: result.error.reason })
      };
      if (onError || !staysOnForm(request)) {
        throw redirect(onError ?? to, await flash(request, failure));
      }
      const formError: FormError = {
        message: failure.message ?? result.error.message,
        reason: result.error.reason ?? null
      };
      return flashData(request, failure, { formError });
    }
    if (message) {
      throw redirect(
        to,
        await flash(request, {
          ...success(message),
          ...(description && { description })
        })
      );
    }
    throw redirect(to);
  }
  return { redirect: redirectTo };
}
