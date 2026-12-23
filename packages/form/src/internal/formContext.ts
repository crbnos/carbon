// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createContext, useContext } from "react";
import type { FetcherWithComponents } from "react-router";
import type { z } from "zod";

export type InternalFormContextValue = {
  formId: string;
  action?: string;
  subaction?: string;
  fieldIdPrefix?: string;
  defaultValuesProp?: { [fieldName: string]: any };
  fetcher?: FetcherWithComponents<unknown>;
  validatorSchema?: z.ZodTypeAny;
  /** Registers a handler that focuses a field when it has an error on submit. */
  registerReceiveFocus: (fieldName: string, handler: () => void) => () => void;
};

export const InternalFormContext =
  createContext<InternalFormContextValue | null>(null);

export function useInternalFormContext(hookName: string) {
  const context = useContext(InternalFormContext);
  if (!context)
    throw new Error(`${hookName} must be used inside a ValidatedForm`);
  return context;
}
