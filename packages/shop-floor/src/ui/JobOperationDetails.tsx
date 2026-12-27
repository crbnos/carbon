// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  BarProgress,
  Button,
  Card,
  CardAttribute,
  CardAttributeLabel,
  CardAttributes,
  CardAttributeValue,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  Heading,
  HStack,
  IconButton,
  Separator,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  VStack
} from "@carbon/react";
import { formatDurationMilliseconds } from "@carbon/utils/duration";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { FaCheck, FaTrash } from "react-icons/fa6";
import {
  LuChevronLeft,
  LuChevronRight,
  LuCirclePlus,
  LuGitBranchPlus,
  LuSquareChartGantt
} from "react-icons/lu";
import type { InstructionParameter, InstructionStep } from "../types";
import { InstructionsProvider } from "./context";
import type {
  JobOperationDue,
  JobOperationProcedure,
  JobOperationRecordSet,
  JobOperationRunProps
} from "./JobOperationRun";
import { ParameterRow } from "./ParameterRow";
import { StepRow } from "./StepRow";

const section = "flex flex-col gap-4 p-4 op-lg:p-6 w-full";

/**
 * The Details tab of a job operation: the host's banners, then a batch's
 * overview, or the job's summary, counts and due date, its notices, steps,
 * parameters, materials, files and serial numbers.
 */
export function JobOperationDetails<TStep extends InstructionStep>({
  banners,
  batchOverview,
  summary,
  notices,
  procedure,
  renderRecordedValue,
  materials,
  files,
  serials
}: JobOperationRunProps<TStep>) {
  const { t } = useLingui();
  return (
    <>
      {banners}
      {batchOverview ?? (
        <>
          <div className="flex items-start justify-between gap-4 p-4 op-lg:p-6">
            <HStack className="min-w-0">
              {summary.thumbnail}
              <div className="flex flex-col flex-grow min-w-0">
                <HStack spacing={2}>
                  <Heading size="h3" className="line-clamp-1">
                    {summary.title}
                  </Heading>
                  {summary.badges}
                </HStack>
                <p className="text-muted-foreground line-clamp-1">
                  {summary.itemId}
                </p>
              </div>
            </HStack>
            <div className="flex flex-col shrink-0 items-end">
              {/* A stat, not a heading: name it before its value. */}
              <Heading
                as="p"
                size="h2"
                className="font-sans op-max-md:text-base op-max-md:text-muted-foreground"
              >
                <span className="sr-only">
                  {summary.unitOfMeasure
                    ? t`Time per ${summary.unitOfMeasure}:`
                    : t`Time per piece:`}{" "}
                </span>
                {formatDurationMilliseconds(summary.timePerPieceMs, {
                  style: "short"
                })}
              </Heading>
              <p aria-hidden className="text-muted-foreground line-clamp-1">
                {summary.unitOfMeasure}
              </p>
            </div>
          </div>
          <Separator />
          <SummaryCounts
            completed={summary.completed}
            target={summary.target}
            scrapped={summary.scrapped}
            due={summary.due}
          />

          {notices}

          {procedure(
            (resolved) => (
              <>
                {resolved.steps.length > 0 && (
                  <>
                    <Separator />
                    <div className={section}>
                      <HStack className="justify-between w-full">
                        <Heading size="h3">
                          <Trans>Steps</Trans>
                        </Heading>
                        <StepsProgress
                          recordSet={resolved.recordSet}
                          done={countDone(resolved)}
                          total={resolved.steps.length}
                        />
                      </HStack>
                      <InstructionsProvider {...resolved.instructions}>
                        <div className="border rounded-lg">
                          {resolved.steps.map((step, index) => (
                            <StepRow
                              key={step.id}
                              step={step}
                              stepNumber={index + 1}
                              className={
                                index === resolved.steps.length - 1
                                  ? "border-none"
                                  : ""
                              }
                            >
                              {renderRecordedValue?.(step, "")}
                            </StepRow>
                          ))}
                        </div>
                      </InstructionsProvider>
                    </div>
                  </>
                )}
                {resolved.parameters.length > 0 && (
                  <>
                    <Separator />
                    <div className={section}>
                      <Heading size="h3">
                        <Trans>Process Parameters</Trans>
                      </Heading>
                      <ParameterList parameters={resolved.parameters} />
                    </div>
                  </>
                )}
              </>
            ),
            null
          )}

          <Separator />
          <div className={section}>
            <HStack className="justify-between w-full">
              <Heading size="h3">
                <Trans>Materials</Trans>
              </Heading>
              {materials?.onIssue && (
                <Button
                  aria-label={t`Issue Material`}
                  leftIcon={<LuGitBranchPlus />}
                  variant="secondary"
                  size="lg"
                  isDisabled={materials.issueDisabled}
                  onClick={materials.onIssue}
                >
                  <Trans>Issue Material</Trans>
                </Button>
              )}
            </HStack>
            {materials ? (
              materials.content
            ) : (
              <EmptySection>
                <Trans>No materials</Trans>
              </EmptySection>
            )}
          </div>

          <Separator />
          <div className={section}>
            <Heading size="h3">
              <Trans>Files</Trans>
            </Heading>
            <p className="text-muted-foreground text-sm -mt-2">
              <Trans>Files related to the job and the opportunity line.</Trans>
            </p>
            {files ?? (
              <EmptySection>
                <Trans>No files</Trans>
              </EmptySection>
            )}
          </div>

          {serials && (
            <>
              <Separator />
              <div className={section}>
                <HStack className="justify-between w-full">
                  <Heading size="h3">
                    <Trans>Serial Numbers</Trans>
                  </Heading>
                  {serials.actions}
                </HStack>
                {serials.content}
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}

function EmptySection({ children }: { children: ReactNode }) {
  return (
    <div className="w-full rounded-lg border bg-card py-8 text-center text-muted-foreground">
      {children}
    </div>
  );
}

/** Completed, scrapped and due: cards from `op-md`, one card of rows on phones. */
function SummaryCounts({
  completed,
  target,
  scrapped,
  due
}: {
  completed: number;
  target: number;
  scrapped: number;
  due: JobOperationDue;
}) {
  const { t } = useLingui();
  const neededBy = due.neededBy;
  return (
    <div className="flex items-start p-4 op-lg:p-6">
      <div className="grid gap-4 grid-cols-2 op-xl:grid-cols-3 w-full min-w-0 op-max-md:hidden">
        <Card>
          <CardHeader className="flex flex-row items-center gap-2 justify-between">
            <CardTitle>
              <Trans>Completed</Trans>
            </CardTitle>
            <FaCheck className="h-3 w-3 text-emerald-500" />
          </CardHeader>
          <CardContent>
            <Heading as="p" size="h1" className="font-sans">
              <Trans>
                {completed} of {target}
              </Trans>
            </Heading>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center gap-2 justify-between">
            <CardTitle>
              <Trans>Scrapped</Trans>
            </CardTitle>
            <FaTrash className="h-3 w-3 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <Heading as="p" size="h1" className="font-sans">
              {scrapped}
            </Heading>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center gap-2 justify-between">
            <CardTitle>
              <Trans>Due Date</Trans>
            </CardTitle>
            {due.icon}
          </CardHeader>
          <CardContent>
            <VStack className="justify-start" spacing={0}>
              <Heading
                as="p"
                size="h3"
                className={cn(
                  "w-full truncate font-sans",
                  due.overdue ? "text-red-500" : ""
                )}
              >
                {due.label}
              </Heading>
              <span className="text-muted-foreground text-sm">{due.date}</span>
              {neededBy && (
                <span className="text-muted-foreground text-sm">
                  {t`Operation needed by ${neededBy}`}
                </span>
              )}
              <Projected projected={due.projected} srLabels />
            </VStack>
          </CardContent>
        </Card>
      </div>
      <Card className="op-md:hidden">
        <CardContent className="op-max-md:rounded-xl op-max-md:border-0 op-max-md:py-1">
          <CardAttributes className="divide-y divide-border">
            <CardAttribute>
              <CardAttributeLabel>
                <Trans>Completed</Trans>
              </CardAttributeLabel>
              <CardAttributeValue className="tabular-nums text-2xl font-semibold">
                <Trans>
                  {completed} of {target}
                </Trans>
              </CardAttributeValue>
            </CardAttribute>
            <CardAttribute>
              <CardAttributeLabel>
                <Trans>Scrapped</Trans>
              </CardAttributeLabel>
              <CardAttributeValue className="tabular-nums">
                {scrapped}
              </CardAttributeValue>
            </CardAttribute>
            <CardAttribute>
              <CardAttributeLabel>
                <Trans>Due Date</Trans>
              </CardAttributeLabel>
              <CardAttributeValue className="flex flex-col items-end gap-1 text-right">
                <span className="flex flex-wrap items-baseline justify-end gap-x-1 text-sm">
                  {due.date ? (
                    <>
                      <span className="text-muted-foreground">{due.date}</span>
                      <span aria-hidden className="text-muted-foreground">
                        ·
                      </span>
                    </>
                  ) : null}
                  <span
                    className={cn("font-medium", due.overdue && "text-red-500")}
                  >
                    {due.label}
                  </span>
                </span>
                {neededBy && (
                  <span className="text-muted-foreground text-sm">
                    {t`Operation needed by ${neededBy}`}
                  </span>
                )}
                <Projected projected={due.projected} />
              </CardAttributeValue>
            </CardAttribute>
          </CardAttributes>
        </CardContent>
      </Card>
    </div>
  );
}

/** The scheduler's projected completion: red, with why on hover, when it is late. */
function Projected({
  projected,
  srLabels = false
}: {
  projected: JobOperationDue["projected"];
  /** Names the date for assistive tech. */
  srLabels?: boolean;
}) {
  const { t } = useLingui();
  if (!projected) return null;
  const srLabel = srLabels ? (
    <span className="sr-only">{t`Projected completion:`}</span>
  ) : null;
  return projected.behind ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant="red" className="gap-1">
          <LuSquareChartGantt aria-hidden className="size-3.5 shrink-0" />
          {srLabel}
          {projected.date}
          {srLabels && (
            <span className="sr-only">
              {", "}
              {projected.behind}
            </span>
          )}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{projected.behind}</TooltipContent>
    </Tooltip>
  ) : (
    <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
      <LuSquareChartGantt aria-hidden className="size-3.5 shrink-0" />
      {srLabel}
      {projected.date}
    </span>
  );
}

/** Beside the Steps heading: the unit or record set, and how many are done. */
function StepsProgress({
  recordSet,
  done,
  total
}: {
  recordSet: JobOperationRecordSet;
  done: number;
  total: number;
}) {
  const { t } = useLingui();
  const { unit, index, paging, newRecord } = recordSet;
  const recordNumber = index + 1;
  return (
    <div className="flex flex-col items-end justify-center gap-2">
      <div className="flex items-center gap-1">
        {paging && (
          <>
            <IconButton
              aria-label={t`Previous record set`}
              variant="secondary"
              icon={<LuChevronLeft />}
              onClick={paging.onPrevious}
              isDisabled={index === 0}
            />
            <span className="text-sm font-medium px-2 min-w-[60px] text-center">
              <Trans>Record {recordNumber}</Trans>
            </span>
            <IconButton
              aria-label={t`Next record set`}
              variant="secondary"
              icon={<LuChevronRight />}
              onClick={paging.onNext}
              isDisabled={!paging.canNext}
            />
          </>
        )}
        {newRecord && !paging && (
          <Button
            aria-label={t`Add new record set`}
            variant="secondary"
            leftIcon={<LuCirclePlus />}
            onClick={newRecord.onClick}
            isDisabled={newRecord.disabled}
          >
            <Trans>New Record</Trans>
          </Button>
        )}
        {unit !== undefined && (
          <Heading size="h2" className="font-sans">
            {unit === null ? (
              <Trans>No unit selected</Trans>
            ) : (
              <UnitOf position={unit.position} count={unit.count} />
            )}
          </Heading>
        )}
      </div>
      <BarProgress
        className="w-40"
        label={t`Steps`}
        progress={total > 0 ? (done / total) * 100 : 0}
      />
      <span className="text-xs text-muted-foreground">
        <Trans>
          {done} of {total} complete
        </Trans>
      </span>
    </div>
  );
}

/** The steps recorded in the shown record set. */
export function countDone<TStep extends InstructionStep>({
  steps,
  instructions
}: Pick<JobOperationProcedure<TStep>, "steps" | "instructions">) {
  return steps.filter((step) => instructions.records.has(step.id)).length;
}

/** The process parameters, by key. */
export function ParameterList({
  parameters
}: {
  parameters: InstructionParameter[];
}) {
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      {parameters
        .toSorted((a, b) => (a.key ?? "").localeCompare(b.key ?? ""))
        .map((parameter, index) => (
          <ParameterRow
            key={`parameter-${parameter.id}`}
            parameter={parameter}
            className={index === parameters.length - 1 ? "border-none" : ""}
          />
        ))}
    </div>
  );
}

/** "Unit 2 of 5": the unit's place among the units this operation works. */
export function UnitOf({
  position,
  count
}: {
  position: number;
  count: number;
}) {
  const shown = position + 1;
  return (
    <Trans>
      Unit {shown} of {count}
    </Trans>
  );
}
