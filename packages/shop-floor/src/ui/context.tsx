// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ReactNode } from "react";
import { createContext, useContext, useMemo } from "react";
import type { InstructionStep, StepRecord } from "../types";
import type { AssemblyRunKitPart } from "./assembly/AssemblyRun";
import type { RenderMention } from "./MentionLinks";

/**
 * What a host passes in. `TStep` is the host's own step type: the rows hand
 * back the step objects the host passed in, so its handlers get them whole.
 */
export type InstructionsConfig<
  TStep extends InstructionStep = InstructionStep
> = {
  /** The shown record set's records, by step id. */
  records: ReadonlyMap<string, StepRecord>;
  /** The shown record set (a unit's index for serial work). A change moves no focus. */
  recordIndex: number;
  /** The signed-in user: only the one who recorded a step may change its record. */
  userId: string | undefined;
  /** The operator may not record (an ability block or a hold). */
  disabled?: boolean;
  /** Task steps whose completion is being saved. */
  pendingStepIds?: ReadonlySet<string>;
  /** Opens the record window of a step that takes a value. */
  onRecord: (step: TStep) => void;
  /** Records a Task step as done. */
  onComplete: (step: TStep) => void;
  /** Asks to delete the step's record. */
  onDelete: (step: TStep) => void;
  /** A stored image path to a URL the browser can load. */
  resolveImageUrl: (path: string) => string;
  /** The items a step's description @-mentions. Nothing renders without it. */
  renderMentions?: (itemIds: string[]) => ReactNode;
  /** The card a hovered or pressed `@`-mention opens. Mentions are plain text without it. */
  renderMention?: RenderMention;
  /** The results beside an Inspection step that records results (`inspectionSpec`). */
  renderResults?: (step: TStep) => ReactNode;
  /**
   * By step id: the kit parts the step uses, issued with their kit at its own
   * operation. Listed under the step for reference; they never hold it.
   */
  kitParts?: ReadonlyMap<string, readonly AssemblyRunKitPart[]>;
};

type InstructionsContextValue = {
  state: Pick<
    InstructionsConfig,
    "records" | "recordIndex" | "userId" | "disabled" | "pendingStepIds"
  >;
  actions: Pick<InstructionsConfig, "onRecord" | "onComplete" | "onDelete">;
  meta: Pick<
    InstructionsConfig,
    | "resolveImageUrl"
    | "renderMentions"
    | "renderMention"
    | "renderResults"
    | "kitParts"
  >;
};

const InstructionsContext = createContext<InstructionsContextValue | null>(
  null
);

export function InstructionsProvider<TStep extends InstructionStep>({
  children,
  records,
  recordIndex,
  userId,
  disabled = false,
  pendingStepIds,
  onRecord,
  onComplete,
  onDelete,
  resolveImageUrl,
  renderMentions,
  renderMention,
  renderResults,
  kitParts
}: InstructionsConfig<TStep> & { children: ReactNode }) {
  const value = useMemo<InstructionsContextValue>(
    () => ({
      state: { records, recordIndex, userId, disabled, pendingStepIds },
      // The rows call these only with steps the host passed in (`TStep`).
      actions: {
        onRecord,
        onComplete,
        onDelete
      } as InstructionsContextValue["actions"],
      // The rows call it only with steps the host passed in (`TStep`).
      meta: {
        resolveImageUrl,
        renderMentions,
        renderMention,
        renderResults:
          renderResults as InstructionsContextValue["meta"]["renderResults"],
        kitParts
      }
    }),
    [
      records,
      recordIndex,
      userId,
      disabled,
      pendingStepIds,
      onRecord,
      onComplete,
      onDelete,
      resolveImageUrl,
      renderMentions,
      renderMention,
      renderResults,
      kitParts
    ]
  );
  return (
    <InstructionsContext.Provider value={value}>
      {children}
    </InstructionsContext.Provider>
  );
}

export function useInstructions() {
  const context = useContext(InstructionsContext);
  if (!context) {
    throw new Error("useInstructions must be used inside InstructionsProvider");
  }
  return context;
}
