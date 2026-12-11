// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { InstructionStep } from "../types";
import type { InstructionsConfig } from "./context";
import { InstructionsProvider } from "./context";
import type { InstructionStepsProps } from "./InstructionSteps";
import { InstructionSteps } from "./InstructionSteps";
import { WorkInstruction } from "./WorkInstruction";

export type OperationInstructionsProps<
  TStep extends InstructionStep = InstructionStep
> = InstructionsConfig<TStep> &
  InstructionStepsProps<TStep> & {
    /** The operation's work instruction, tiptap JSON. */
    workInstruction: InstructionStep["description"];
  };

/**
 * The MES operator screen's Instructions tab: the steps and parameters column
 * beside the work instruction. Data and callbacks in; it records nothing itself.
 */
export function OperationInstructions<TStep extends InstructionStep>({
  steps,
  parameters,
  controls,
  workInstruction,
  ...config
}: OperationInstructionsProps<TStep>) {
  return (
    <InstructionsProvider {...config}>
      <div className="flex h-full w-full">
        <InstructionSteps
          steps={steps}
          parameters={parameters}
          controls={controls}
        />
        <WorkInstruction
          content={workInstruction}
          renderMention={config.renderMention}
        />
      </div>
    </InstructionsProvider>
  );
}
