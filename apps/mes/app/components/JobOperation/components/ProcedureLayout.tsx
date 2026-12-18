// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { JSONContent } from "@carbon/react";
import {
  Button,
  cn,
  generateHTML,
  isRichTextEmpty,
  useDisclosure
} from "@carbon/react";
import { stepHasMedia } from "@carbon/shop-floor";
import {
  MentionLinks,
  type RenderMention,
  StepFocus,
  StepRow
} from "@carbon/shop-floor/ui";
import { documentHasImages, richTextToPlainText } from "@carbon/utils/tiptap";
import { Trans } from "@lingui/react/macro";
import { type ReactNode, useMemo, useState } from "react";
import {
  LuArrowLeft,
  LuArrowRight,
  LuBookOpen,
  LuChevronDown
} from "react-icons/lu";
import type { JobOperationStep } from "#/services/types";
import { PreviewStepRecord } from "./Step";

const scroll =
  "scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent";

/**
 * The Instructions tab of a process. The layout follows the content:
 * - steps with images (focus): from md the selected step fills the main pane
 *   at full size and the checklist is a side panel that selects it;
 * - a rich operation instruction (reader): it fills the main pane, the
 *   checklist beside it;
 * - otherwise one reading column, instruction above the checklist.
 * Phones always lead with the checklist; a rich instruction folds above it.
 * The step rows record through the `InstructionsProvider` around it.
 */
export function ProcedureLayout({
  instruction,
  steps,
  activeStep,
  header,
  parameters,
  renderMention
}: {
  instruction: JSONContent | null;
  /** In display order, with their slides (`InstructionStep`). */
  steps: (JobOperationStep & {
    slides?: JobOperationStep["jobOperationStepSlide"];
  })[];
  activeStep: number;
  /** Unit, record-set navigation and progress, above the checklist. */
  header: ReactNode;
  parameters: ReactNode;
  /** The card a part mention in the instruction opens. */
  renderMention?: RenderMention;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const fold = useDisclosure();

  const hasInstruction = !isRichTextEmpty(instruction);
  const instructionText = richTextToPlainText(instruction);
  const richInstruction =
    documentHasImages(instruction) || instructionText.length > 600;
  const instructionHtml = useMemo(
    () => (hasInstruction ? generateHTML(instruction as JSONContent) : ""),
    [hasInstruction, instruction]
  );
  const mode = steps.some(stepHasMedia)
    ? "focus"
    : richInstruction
      ? "reader"
      : "single";

  const isDone = (step: JobOperationStep) =>
    step.jobOperationStepRecord.some((r) => r.index === activeStep);
  const nextIndex = steps.findIndex((step) => !isDone(step));
  // The focus follows the next step until the operator picks one.
  const selectedIndex = selectedId
    ? steps.findIndex((step) => step.id === selectedId)
    : -1;
  const focusIndex =
    selectedIndex >= 0 ? selectedIndex : Math.max(nextIndex, 0);

  // Its part mentions open the part's card (`renderMention`).
  const instructionView = (className?: string) =>
    hasInstruction ? (
      <MentionLinks
        html={instructionHtml}
        renderMention={renderMention}
        className={cn(
          "prose dark:prose-invert [&_img]:w-full [&_img]:rounded-lg [&_img]:object-contain",
          className
        )}
      />
    ) : null;

  // One row that opens the instruction in place; the preview line says what
  // is inside so the row earns its tap.
  const instructionFold = (className?: string) =>
    hasInstruction ? (
      <div className={cn("flex flex-col", className)}>
        <button
          type="button"
          aria-expanded={fold.isOpen}
          onClick={fold.onToggle}
          className="flex min-h-12 w-full items-center gap-3 text-left text-sm font-medium"
        >
          <LuBookOpen className="size-4 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-col py-2">
            {fold.isOpen ? (
              <Trans>Hide instructions</Trans>
            ) : (
              <>
                <Trans>Show instructions</Trans>
                <span className="truncate text-xs font-normal text-muted-foreground">
                  {instructionText}
                </span>
              </>
            )}
          </span>
          <LuChevronDown
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform",
              fold.isOpen && "rotate-180"
            )}
          />
        </button>
        {fold.isOpen &&
          instructionView("pb-4 [&_img]:max-h-[50vh] md:[&_img]:max-h-[60vh]")}
      </div>
    ) : null;

  const checklist = (
    <>
      {steps.length > 0 && (
        <section className="flex flex-col gap-3">
          {header}
          <div className="@container overflow-hidden rounded-xl border bg-card">
            {steps.map((step, index) => (
              <StepRow
                key={step.id}
                step={step}
                stepNumber={index + 1}
                isNext={index === nextIndex}
                focusPane={mode === "focus"}
                isSelected={mode === "focus" && index === focusIndex}
                onSelect={
                  mode === "focus" ? () => setSelectedId(step.id) : undefined
                }
                className={index === steps.length - 1 ? "border-none" : ""}
              >
                {/* What was recorded, under the step it answers. */}
                <PreviewStepRecord
                  step={step}
                  activeStep={activeStep}
                  className="min-w-0 text-left text-foreground"
                />
              </StepRow>
            ))}
          </div>
        </section>
      )}
      {parameters}
    </>
  );

  if (mode === "single") {
    return (
      <div className={cn("h-full w-full overflow-y-auto", scroll)}>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-5 lg:px-8 lg:py-8">
          {hasInstruction && instructionView("[&_img]:max-h-[65vh]")}
          {checklist}
          {!hasInstruction && steps.length === 0 && !parameters && (
            <p className="text-sm text-muted-foreground">
              <Trans>No instructions for this operation.</Trans>
            </p>
          )}
        </div>
      </div>
    );
  }

  const focusStep = steps[focusIndex];
  return (
    <div
      className={cn(
        "h-full w-full overflow-y-auto md:flex md:overflow-hidden",
        scroll
      )}
    >
      {/* Main pane, md+. */}
      <div
        className={cn(
          "max-md:hidden md:min-w-0 md:flex-1 md:overflow-y-auto",
          scroll
        )}
      >
        {mode === "reader" ? (
          instructionView(
            "mx-auto w-full max-w-4xl px-4 py-5 lg:px-8 lg:py-8 [&_img]:max-h-[75vh]"
          )
        ) : (
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-5 lg:px-8 lg:py-6">
            {richInstruction
              ? instructionFold("border-b")
              : hasInstruction && (
                  <div className="border-b pb-5">{instructionView()}</div>
                )}
            {focusStep && (
              <>
                <StepFocus
                  step={focusStep}
                  stepNumber={focusIndex + 1}
                  isNext={focusIndex === nextIndex}
                >
                  <PreviewStepRecord
                    step={focusStep}
                    activeStep={activeStep}
                    className="min-w-0 text-left"
                  />
                </StepFocus>
                <div className="flex justify-between gap-2 border-t pt-4">
                  <Button
                    variant="ghost"
                    size="lg"
                    leftIcon={<LuArrowLeft />}
                    isDisabled={focusIndex === 0}
                    onClick={() => setSelectedId(steps[focusIndex - 1].id)}
                  >
                    <Trans>Previous step</Trans>
                  </Button>
                  <Button
                    variant="ghost"
                    size="lg"
                    rightIcon={<LuArrowRight />}
                    isDisabled={focusIndex === steps.length - 1}
                    onClick={() => setSelectedId(steps[focusIndex + 1].id)}
                  >
                    <Trans>Next step</Trans>
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Side panel from md; the whole page on phones. */}
      <div
        className={cn(
          "flex w-full flex-col gap-8 px-4 py-5 md:w-[min(480px,45%)] md:shrink-0 md:overflow-y-auto md:border-l md:bg-muted/20 md:px-5",
          scroll
        )}
      >
        {/* Phones fold a rich instruction so the checklist leads. */}
        {richInstruction
          ? instructionFold("-mt-2 border-b md:hidden")
          : hasInstruction && instructionView("md:hidden [&_img]:max-h-[50vh]")}
        {checklist}
      </div>
    </div>
  );
}
