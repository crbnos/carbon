// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cn,
  ScrollArea,
  Separator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  VStack
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { InstructionParameter, InstructionStep } from "../types";
import { ParameterRow } from "./ParameterRow";
import { StepProgress } from "./StepProgress";
import { StepRow } from "./StepRow";

export type InstructionStepsProps<
  TStep extends InstructionStep = InstructionStep
> = {
  steps: TStep[];
  parameters: InstructionParameter[];
  /** Beside the progress: the host's record set or unit controls. */
  controls?: ReactNode;
  /**
   * What the `lg` pivot of the side column measures. `viewport` (the MES);
   * `container`: the nearest `OPERATOR_SCREEN_CONTAINER`, for a screen drawn
   * inside a device frame narrower or wider than the viewport.
   */
  respondTo?: "viewport" | "container";
};

/** The class a host puts on its operator screen's root for `respondTo="container"`. */
export const OPERATOR_SCREEN_CONTAINER = "@container/operator-screen";

const SHOWN_FROM_LG = {
  viewport: "hidden lg:block",
  container: "hidden @min-[64rem]/operator-screen:block"
} as const;

const bySortOrder = (a: InstructionStep, b: InstructionStep) =>
  (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
const byKey = (a: InstructionParameter, b: InstructionParameter) =>
  (a.key ?? "").localeCompare(b.key ?? "");

/**
 * The Instructions tab's side column: Steps (progress, then the step rows)
 * and Parameters. From `lg` only; nothing when the operation has neither.
 */
export function InstructionSteps<TStep extends InstructionStep>({
  steps,
  parameters,
  controls,
  respondTo = "viewport"
}: InstructionStepsProps<TStep>) {
  if (steps.length === 0 && parameters.length === 0) return null;
  const sortedSteps = steps.toSorted(bySortOrder);
  const sortedParameters = parameters.toSorted(byKey);

  return (
    <ScrollArea
      className={cn(
        SHOWN_FROM_LG[respondTo],
        "w-1/3 border-r shrink-0 overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
      )}
    >
      <Tabs
        defaultValue="attributes"
        className="w-full flex-1 h-full flex flex-col"
      >
        <div className="w-full py-2 px-4 sticky top-0 z-10">
          <TabsList className="w-full grid grid-cols-2">
            <TabsTrigger value="attributes">
              <Trans>Steps</Trans>
            </TabsTrigger>
            <TabsTrigger value="parameters">
              <Trans>Parameters</Trans>
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent
          value="attributes"
          className="w-full flex-1 flex flex-col overflow-y-auto data-[state=inactive]:hidden"
        >
          <VStack
            className="w-full flex-1 overflow-y-auto scroll-fade scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
            spacing={0}
          >
            {sortedSteps.length > 0 && (
              <>
                <div className="flex flex-wrap items-end justify-between gap-1 w-full px-4 pb-2 border-b">
                  <div className="flex items-center gap-1">{controls}</div>
                  <StepProgress steps={sortedSteps} className="ml-auto" />
                </div>
                <div className="w-full">
                  {sortedSteps.map((step, index) => (
                    <StepRow
                      key={step.id}
                      step={step}
                      stepNumber={index + 1}
                      variant="compact"
                      className={
                        index === sortedSteps.length - 1 ? "border-none" : ""
                      }
                    />
                  ))}
                </div>
              </>
            )}
          </VStack>
        </TabsContent>
        <TabsContent
          value="parameters"
          className="w-full flex-1 flex flex-col overflow-y-auto data-[state=inactive]:hidden"
        >
          <VStack
            className="w-full flex-1 overflow-y-auto scroll-fade scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent"
            spacing={0}
          >
            {sortedParameters.length > 0 && (
              <>
                <Separator />
                <div className="w-full">
                  {sortedParameters.map((parameter, index) => (
                    <ParameterRow
                      key={parameter.id}
                      parameter={parameter}
                      className={
                        index === sortedParameters.length - 1
                          ? "border-none"
                          : ""
                      }
                    />
                  ))}
                </div>
              </>
            )}
          </VStack>
        </TabsContent>
      </Tabs>
    </ScrollArea>
  );
}
