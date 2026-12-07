// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Provider + selector hooks for the hub store. The provider owns one store
// instance and re-hydrates it from loader data on every change; everything below
// it reads via hooks, so no view needs `states`/`fieldValues`/`canEdit` props.

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef
} from "react";
import { useStore } from "zustand";
import type {
  GateValue,
  HubContacts,
  HubExclusions,
  HubStatus,
  Source,
  StateKind,
  Tier
} from "../../types";
import {
  createHubStore,
  type HubData,
  type HubFlags,
  type HubState,
  type HubStore,
  type ResolveScreenUrl
} from "./hubStore";
import type { HubMutation } from "./mutations";

const noScreenUrl: ResolveScreenUrl = () => undefined;

const HubContext = createContext<HubStore | null>(null);

export function HubProvider({
  data,
  flags,
  dispatch,
  resolveScreenUrl = noScreenUrl,
  resolveVideoUrl = noScreenUrl,
  refused,
  children
}: {
  data: HubData;
  flags: HubFlags;
  dispatch: (m: HubMutation) => void;
  resolveScreenUrl?: ResolveScreenUrl;
  resolveVideoUrl?: ResolveScreenUrl;
  // The server's answer to a refused write; a new value for each refusal.
  refused?: unknown;
  children: ReactNode;
}) {
  const storeRef = useRef<HubStore | null>(null);
  if (storeRef.current === null) {
    storeRef.current = createHubStore({ ...data, ...flags });
    storeRef.current
      .getState()
      .setData(data, flags, dispatch, resolveScreenUrl, resolveVideoUrl);
  }

  // Re-hydrate from the loader whenever it revalidates (e.g. after a mutation or
  // a realtime ping). The store mirrors the server; it never diverges from it.
  useEffect(() => {
    storeRef.current
      ?.getState()
      .setData(data, flags, dispatch, resolveScreenUrl, resolveVideoUrl);
  }, [data, flags, dispatch, resolveScreenUrl, resolveVideoUrl]);

  // A refused write never lands, so its pending tick or answer would wait for
  // the loader forever. Runs after the re-hydration above.
  useEffect(() => {
    if (refused) storeRef.current?.getState().discardPending();
  }, [refused]);

  return (
    <HubContext.Provider value={storeRef.current}>
      {children}
    </HubContext.Provider>
  );
}

function useHubStoreApi(): HubStore {
  const store = useContext(HubContext);
  if (!store) {
    throw new Error("Hub hooks must be used within <HubProvider>");
  }
  return store;
}

/**
 * Generic selector hook. Prefer the named hooks below; reach for this for ad-hoc
 * slices. Keep selectors returning primitives or stable refs (see useRows).
 */
export function useHub<T>(selector: (s: HubState) => T): T {
  return useStore(useHubStoreApi(), selector);
}

export const useCanEdit = () => useHub((s) => s.canEdit);
export const usePreviewing = () => useHub((s) => s.previewing);
export const useIsInternal = () => useHub((s) => s.isInternal);
/**
 * Carbon staff not previewing the customer's view: what only staff see, such
 * as where a row came from.
 */
export const useShowsStaffDetail = () =>
  useHub((s) => s.isInternal && !s.previewing);
export const useTier = () => useHub((s) => s.tier);
export const useHubStatus = () => useHub((s) => s.status);
/** The staff-editable exclusions every view filters by. */
export const useExclusions = () => useHub((s) => s.exclusions);
export const useContacts = () => useHub((s) => s.contacts);
export const useSignals = () => useHub((s) => s.signals);
/**
 * Setup counts: evidence next to steps. A missing or null count shows nothing.
 */
export const useCounts = () => useHub((s) => s.counts);
/** itemKey -> the full check-state row (source, updatedBy, verification). */
export const useCheckRowMap = () => useHub((s) => s.checkRowMap);
export const useAssignmentMap = () => useHub((s) => s.assignmentMap);
export const useHubPeople = () => useHub((s) => s.people);
export const usePeopleById = () => useHub((s) => s.peopleById);
export const useUserId = () => useHub((s) => s.userId);
export const useCheckMap = () => useHub((s) => s.checkMap);
export const useFieldMap = () => useHub((s) => s.fieldMap);
/**
 * Resolve a deep link to the ERP screen for a stable screen key (or undefined).
 */
export const useResolveScreenUrl = () => useHub((s) => s.resolveScreenUrl);
/** Resolve a training video key to a watch URL (or undefined). */
export const useResolveVideoUrl = () => useHub((s) => s.resolveVideoUrl);

/**
 * Custom rows for one collection. Selects the stable `rows` ref and filters in a
 * memo so the selector never returns a fresh array (which would thrash useStore).
 */
export function useRows(collection: string) {
  const rows = useHub((s) => s.rows);
  return useMemo(
    () => rows.filter((r) => r.collection === collection),
    [rows, collection]
  );
}

/**
 * Typed write helpers over the raw dispatch. Every call is a server round-trip.
 */
export function useHubActions() {
  const dispatch = useHub((s) => s.dispatch);
  return useMemo(
    () => ({
      setCheck: (itemKey: string, kind: StateKind, value: string) =>
        dispatch({ intent: "setCheck", itemKey, kind, value }),
      // Boolean flag toggles (scopeFlag / check) persist as "1" | "0".
      toggleFlag: (itemKey: string, kind: StateKind, on: boolean) =>
        dispatch({ intent: "setCheck", itemKey, kind, value: on ? "1" : "0" }),
      // Batch flag toggle (e.g. a Setup Map group's "mark all as configured").
      // One round-trip: rapid sequential dispatches on the shared fetcher would
      // cancel each other in flight.
      toggleFlags: (itemKeys: string[], kind: StateKind, on: boolean) =>
        dispatch({
          intent: "setChecks",
          itemKeys,
          kind,
          value: on ? "1" : "0"
        }),
      setGate: (itemKey: string, value: GateValue) =>
        dispatch({ intent: "setCheck", itemKey, kind: "gate", value }),
      setField: (fieldKey: string, value: string) =>
        dispatch({ intent: "setField", fieldKey, value }),
      addRow: (
        collection: string,
        payload: Record<string, unknown>,
        origin?: { source?: Source; sourceRef?: string }
      ) => dispatch({ intent: "addRow", collection, payload, ...origin }),
      updateRow: (rowId: string, payload: Record<string, unknown>) =>
        dispatch({ intent: "updateRow", rowId, payload }),
      // Saves the answer and sets the question's tick in one write.
      answerQuestion: (
        rowId: string,
        change: { answer: string } | { selected: string[] }
      ) => dispatch({ intent: "answerQuestion", rowId, change }),
      deleteRow: (rowId: string) => dispatch({ intent: "deleteRow", rowId }),
      setExclusions: (exclusions: HubExclusions) =>
        dispatch({ intent: "setExclusions", exclusions }),
      setTier: (tier: Tier) => dispatch({ intent: "setTier", tier }),
      setStatus: (status: HubStatus) =>
        dispatch({ intent: "setStatus", status }),
      setContacts: (contacts: HubContacts) =>
        dispatch({ intent: "setContacts", contacts }),
      // Staff verify every tick of a gate (the gate key plus its items).
      verifyGate: (gateKey: string, itemKeys: string[]) =>
        dispatch({ intent: "verifyGate", gateKey, itemKeys }),
      unverifyGate: (gateKey: string, itemKeys: string[]) =>
        dispatch({ intent: "unverifyGate", gateKey, itemKeys }),
      // One assignee per item; null removes the assignment.
      setAssignee: (itemKey: string, assigneeId: string | null) =>
        dispatch({ intent: "setAssignee", itemKey, assigneeId }),
      // Staff copy the sales handover's answers into the hub, once each.
      applyHandover: () => dispatch({ intent: "applyHandover" }),
      // Staff load or remove a person's page.
      setMemberPage: (page: string) =>
        dispatch({ intent: "setMemberPage", page }),
      deleteMemberPage: (userId: string) =>
        dispatch({ intent: "deleteMemberPage", userId })
    }),
    [dispatch]
  );
}
