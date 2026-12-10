// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComponentType, PropsWithChildren } from "react";
import { createContext, useContext, useRef } from "react";
import type { StoreApi } from "zustand";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { MethodRow } from "../../items.utils";
import type { MethodEditorState } from "./store";
import { createMethodEditorStore } from "./store";

// One store per editor, held in a ref: the workflow builder's idiom.
const MethodEditorContext = createContext<StoreApi<MethodEditorState> | null>(
  null
);

/** The store itself, for a handler that reads state when it runs. */
export function useMethodEditorApi(): StoreApi<MethodEditorState> {
  const store = useContext(MethodEditorContext);
  if (!store) {
    throw new Error(
      "Method editor hooks must be used within a MethodEditorProvider"
    );
  }
  return store;
}

export function useMethodEditor<T>(
  selector: (state: MethodEditorState) => T
): T {
  return useStore(useMethodEditorApi(), selector);
}

/** For a selector that builds a new array or object each call: compares element by element. */
export function useMethodEditorShallow<T>(
  selector: (state: MethodEditorState) => T
): T {
  return useMethodEditor(useShallow(selector));
}

export function MethodEditorProvider({
  children,
  ...props
}: PropsWithChildren<Parameters<typeof createMethodEditorStore>[0]>) {
  const storeRef = useRef<StoreApi<MethodEditorState> | null>(null);
  if (!storeRef.current) storeRef.current = createMethodEditorStore(props);
  return (
    <MethodEditorContext.Provider value={storeRef.current}>
      {children}
    </MethodEditorContext.Provider>
  );
}

/** Panels a root type adds under a saved row: a job's activity and records. */
export type MethodEditorPanels = {
  /** Under a saved operation's title, open or not. */
  operationSummary?: ComponentType<{ row: MethodRow }>;
  operation?: ComponentType<{ row: MethodRow }>;
  step?: ComponentType<{ row: MethodRow }>;
};

export const NO_PANELS: MethodEditorPanels = {};
const PanelsContext = createContext<MethodEditorPanels>(NO_PANELS);

export const MethodEditorPanelsProvider = PanelsContext.Provider;

export function useMethodEditorPanels(): MethodEditorPanels {
  return useContext(PanelsContext);
}
