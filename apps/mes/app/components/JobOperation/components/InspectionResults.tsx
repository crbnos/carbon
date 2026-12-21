// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An Inspection step that records a result per position: the row's position
// chips, and the window that shows each position's latest attempt and takes an
// operator's entry. The server judges every result (`recordInspectionResult`);
// this only shows the spec's limits as hints.

import { useCarbon } from "@carbon/auth";
import { storage } from "@carbon/files";
import type { UnitInspectionResult } from "@carbon/lib/production/inspection-results";
import { useAction, useLoaderQuery } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  Button,
  cn,
  Input,
  Label,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  NumberField,
  NumberInput,
  Subheading,
  toastError,
  VStack
} from "@carbon/react";
import {
  acceptsFile,
  INSPECTION_SPEC_LIMITS,
  type InspectionFileType,
  type InspectionSpec,
  type InspectionVerdict,
  inLimits,
  inspectionOutcome,
  metricText,
  type PositionState,
  parseInspectionSpec
} from "@carbon/utils/inspection-spec";
import { stripSpecialCharacters } from "@carbon/utils/string";
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import {
  type Dispatch,
  type SetStateAction,
  useMemo,
  useRef,
  useState
} from "react";
import {
  LuArrowRight,
  LuCircleCheck,
  LuCircleDashed,
  LuCircleX,
  LuFile,
  LuImage,
  LuTriangleAlert
} from "react-icons/lu";
import { DateTime } from "#/components";
import { PassFailButtons } from "#/components/Inspection/PassFail";
import { useUser } from "#/hooks";
import type { CorrectionSuggestion } from "#/services/operations.service";
import type { JobOperationStep } from "#/services/types";
import { getPrivateUrl, path } from "#/utils/path";

/** The unit's position states, from the verdicts the step list carries. */
function useUnitOutcome(step: JobOperationStep, activeStep: number) {
  return useMemo(() => {
    const spec = parseInspectionSpec(step.inspectionSpec);
    const results = (step.jobOperationStepResult ?? []).filter(
      (r) => r.unitIndex === activeStep
    );
    return { spec, outcome: spec ? inspectionOutcome(spec, results) : null };
  }, [step.inspectionSpec, step.jobOperationStepResult, activeStep]);
}

/**
 * The open unit's results with their metrics and files, newest attempt first,
 * and each position's latest. Read on its own: the window outlives the step
 * row it opened from, and a realtime change or a save invalidates the read.
 */
function useUnitResultDetails(stepId: string, activeStep: number) {
  const query = useLoaderQuery<{ results: UnitInspectionResult[] }>(
    path.to.api.inspectionResults(stepId, activeStep),
    { keepPreviousData: true }
  );
  return useMemo(() => {
    const results = query.data?.results;
    const latest = new Map<string | null, UnitInspectionResult>();
    for (const r of results ?? [])
      if (!latest.has(r.position)) latest.set(r.position, r);
    return { results, latest };
  }, [query.data]);
}

const STATE_CLASS: Record<PositionState, string> = {
  Waiting: "bg-muted text-muted-foreground",
  Pass: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  Fail: "bg-red-500/15 text-red-600 dark:text-red-400"
};

export function InspectionResultChips({
  step,
  activeStep
}: {
  step: JobOperationStep;
  activeStep: number;
}) {
  const { outcome } = useUnitOutcome(step, activeStep);
  if (!outcome) return null;
  return (
    <ul className="flex flex-wrap justify-end gap-1">
      {outcome.positions.map((p) => (
        <li
          key={p.key ?? ""}
          className={cn(
            "rounded px-2 py-0.5 text-xs font-medium tabular-nums",
            STATE_CLASS[p.state]
          )}
          title={p.attempts > 1 ? `${p.attempts} attempts` : undefined}
        >
          {p.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * A result step's working view, for any station: one tile per position, then
 * the position in focus. Before its result arrives it shows the limits the
 * result is held to; after, the verdict, the step's shown images and metrics
 * and every stored file. Focus follows the newest result; tapping a tile or
 * Next looks at another. Every word and number comes from the step's spec.
 */
export function InspectionResultPanel({
  step,
  activeStep
}: {
  step: JobOperationStep;
  activeStep: number;
}) {
  const { t } = useLingui();
  const { spec, outcome: listed } = useUnitOutcome(step, activeStep);
  const { results, latest } = useUnitResultDetails(step.id, activeStep);
  const outcome = spec && results ? inspectionOutcome(spec, results) : listed;

  // The position the station fired last. The read is ordered for the window
  // (newest attempt first), not by time.
  const newest = (results ?? []).reduce<UnitInspectionResult | null>(
    (best, r) => (!best || r.occurredAt > best.occurredAt ? r : best),
    null
  );
  // A tap holds only until a new result arrives or the unit changes: then
  // focus goes back to the station. Kept with what it was made against, so
  // nothing resets it after the fact.
  const anchor = `${activeStep}:${newest?.id ?? ""}`;
  const [picked, setPicked] = useState<{
    key: string | null;
    anchor: string;
  }>();
  const pick = (key: string | null) => setPicked({ key, anchor });

  if (!spec || !outcome || outcome.positions.length === 0) return null;
  const positions = outcome.positions;
  const index = focusIndex(
    positions,
    picked?.anchor === anchor ? picked.key : undefined,
    newest?.position
  );
  const position = positions[index]!;
  const next = positions[index + 1];
  const result = latest.get(position.key);
  const hasPositions = spec.positions.length > 0;
  const shownImages = new Set(
    spec.files.filter((f) => f.display && f.accept === "image").map((f) => f.id)
  );

  return (
    <section className="@container flex w-full flex-col rounded-lg border bg-card">
      {hasPositions && (
        <PositionTiles
          positions={positions}
          focusKey={position.key}
          onSelect={pick}
        />
      )}

      <div className="flex flex-col gap-4 p-4">
        <ResultHeading
          label={hasPositions ? position.label : (step.name ?? "")}
          result={result}
        />

        <div className="grid gap-4 @3xl:grid-cols-[minmax(0,1fr)_16rem]">
          <div className="flex min-w-0 flex-col gap-4">
            {result ? (
              <ResultImages result={result} shownImages={shownImages} />
            ) : (
              <WaitingForResult source={spec.source} />
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <ResultReadings
              metrics={spec.metrics.filter((m) => m.display)}
              result={result}
            />
            {result && (
              <ResultFiles result={result} shownImages={shownImages} />
            )}
          </div>
        </div>

        {next && (
          <div className="flex justify-end">
            <Button
              size="lg"
              variant="secondary"
              rightIcon={<LuArrowRight />}
              onClick={() => pick(next.key)}
            >
              {t`Next: ${next.label}`}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

type PanelPosition = NonNullable<
  ReturnType<typeof inspectionOutcome>
>["positions"][number];

/**
 * The position in focus: the one the operator tapped, else the one the
 * station fired last, else the first not yet passed, else the first.
 */
function focusIndex(
  positions: PanelPosition[],
  picked: string | null | undefined,
  newest: string | null | undefined
) {
  const at = (key: string | null | undefined) =>
    key === undefined ? -1 : positions.findIndex((p) => p.key === key);
  for (const i of [
    at(picked),
    at(newest),
    positions.findIndex((p) => p.state !== "Pass")
  ]) {
    if (i >= 0) return i;
  }
  return 0;
}

function PositionTiles({
  positions,
  focusKey,
  onSelect
}: {
  positions: PanelPosition[];
  focusKey: string | null;
  onSelect: (key: string | null) => void;
}) {
  const passed = positions.filter((p) => p.state === "Pass").length;
  const total = positions.length;
  return (
    <div className="flex flex-col gap-3 border-b p-4">
      <div className="flex items-center justify-between gap-2">
        <Subheading variant="light" as="h3">
          <Trans>Results</Trans>
        </Subheading>
        <span className="text-sm text-muted-foreground tabular-nums">
          <Trans>
            {passed} of {total} passed
          </Trans>
        </span>
      </div>
      <ul className="flex flex-wrap gap-2">
        {positions.map((p) => (
          <li key={p.key ?? ""}>
            <PositionTile
              label={p.label}
              state={p.state}
              attempts={p.attempts}
              selected={p.key === focusKey}
              onSelect={() => onSelect(p.key)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ResultHeading({
  label,
  result
}: {
  label: string;
  result: UnitInspectionResult | undefined;
}) {
  const { t } = useLingui();
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-lg font-medium">{label}</p>
          <p className="text-sm text-muted-foreground tabular-nums">
            {result ? (
              <>
                {t`Attempt ${result.attempt}`} ·{" "}
                <DateTime value={result.occurredAt} variant="time" /> ·{" "}
                {result.source}
              </>
            ) : (
              <Trans>No result yet</Trans>
            )}
          </p>
        </div>
        {result && <VerdictBadge verdict={result.verdict} />}
      </div>
      {result?.verdict === "Fail" && result.failureReason && (
        <Alert variant="destructive">
          <LuTriangleAlert />
          <AlertDescription>{result.failureReason}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

function ResultImages({
  result,
  shownImages
}: {
  result: UnitInspectionResult;
  shownImages: Set<string>;
}) {
  return result.files
    .filter((f) => shownImages.has(f.captureId))
    .map((f) => (
      <a
        key={f.id}
        href={getPrivateUrl(f.path)}
        target="_blank"
        rel="noreferrer"
        className="block overflow-hidden rounded-lg border bg-muted/40"
      >
        <img
          src={getPrivateUrl(f.path)}
          alt={f.label}
          className="mx-auto max-h-[22rem] w-full object-contain"
        />
      </a>
    ));
}

function WaitingForResult({ source }: { source: InspectionSpec["source"] }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-10 text-center">
      <span className="flex items-center gap-2 text-base font-medium">
        <span
          className="size-2 animate-pulse rounded-full bg-amber-500 motion-reduce:animate-none"
          aria-hidden="true"
        />
        {source === "operator" ? (
          <Trans>Waiting for a result</Trans>
        ) : (
          <Trans>Waiting for the device</Trans>
        )}
      </span>
      <span className="text-sm text-muted-foreground">
        <Trans>The result shows here as soon as it is recorded.</Trans>
      </span>
    </div>
  );
}

function ResultReadings({
  metrics,
  result
}: {
  metrics: InspectionSpec["metrics"];
  result: UnitInspectionResult | undefined;
}) {
  const { t } = useLingui();
  if (metrics.length === 0) return null;
  return (
    <dl className="grid grid-cols-2 gap-2 @md:grid-cols-3 @3xl:grid-cols-1">
      {metrics.map((m) => {
        const reading = result?.metrics[m.key];
        // The limits the result was judged by; before one, today's.
        const min = reading ? reading.min : m.min;
        const max = reading ? reading.max : m.max;
        const out = reading ? !inLimits(reading) : false;
        return (
          <div
            key={m.key}
            className="flex min-w-0 flex-col gap-0.5 rounded-lg bg-muted/40 p-3"
          >
            <dt className="truncate text-xs font-medium text-muted-foreground">
              {m.label}
            </dt>
            <dd className="flex items-baseline gap-1 tabular-nums">
              <span
                className={cn(
                  "text-xl font-semibold",
                  !reading && "text-muted-foreground",
                  out && "text-red-500"
                )}
              >
                {reading ? metricText(reading.value) : "–"}
              </span>
              <span className="text-sm text-muted-foreground">
                {reading?.unit ?? m.unit}
              </span>
              {out && (
                <LuTriangleAlert
                  className="size-4 shrink-0 self-center text-red-500"
                  aria-label={t`Outside limits`}
                />
              )}
            </dd>
            {(min !== null || max !== null) && (
              <dd className="text-xs text-muted-foreground tabular-nums">
                {limitText(min, max)}
              </dd>
            )}
          </div>
        );
      })}
    </dl>
  );
}

function ResultFiles({
  result,
  shownImages
}: {
  result: UnitInspectionResult;
  shownImages: Set<string>;
}) {
  if (result.files.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2 @3xl:flex-col @3xl:items-stretch">
      {result.files.map((f) => (
        <Button
          key={f.id}
          asChild
          variant="secondary"
          size="lg"
          leftIcon={shownImages.has(f.captureId) ? <LuImage /> : <LuFile />}
        >
          <a href={getPrivateUrl(f.path)} target="_blank" rel="noreferrer">
            {f.label}
          </a>
        </Button>
      ))}
    </div>
  );
}

/** A limit pair as a reader says it: a range, or the one bound there is. */
function limitText(min: number | null, max: number | null) {
  if (min !== null && max !== null)
    return `${metricText(min)} – ${metricText(max)}`;
  if (min !== null) return `≥ ${metricText(min)}`;
  return `≤ ${metricText(max!)}`;
}

const STATE_ICON: Record<PositionState, typeof LuCircleCheck> = {
  Pass: LuCircleCheck,
  Fail: LuCircleX,
  Waiting: LuCircleDashed
};

const STATE_ICON_CLASS: Record<PositionState, string> = {
  Pass: "text-emerald-500",
  Fail: "text-red-500",
  Waiting: "text-muted-foreground"
};

function PositionTile({
  label,
  state,
  attempts,
  selected,
  onSelect
}: {
  label: string;
  state: PositionState;
  attempts: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useLingui();
  const Icon = STATE_ICON[state];
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        "flex h-11 items-center gap-2 rounded-lg border bg-card px-3 text-sm font-medium transition-colors hover:bg-muted/50",
        selected && "border-primary bg-accent/60 ring-2 ring-primary/20"
      )}
    >
      <Icon
        className={cn("size-4 shrink-0", STATE_ICON_CLASS[state])}
        aria-hidden="true"
      />
      <span className="whitespace-nowrap">{label}</span>
      {attempts > 1 && (
        <span
          className="text-xs text-muted-foreground tabular-nums"
          aria-label={t`${attempts} attempts`}
        >
          ×{attempts}
        </span>
      )}
    </button>
  );
}

function VerdictBadge({ verdict }: { verdict: InspectionVerdict }) {
  const { t } = useLingui();
  const pass = verdict === "Pass";
  const Icon = pass ? LuCircleCheck : LuCircleX;
  return (
    <span
      className={cn(
        "inline-flex h-10 shrink-0 items-center gap-2 rounded-md border px-3 text-base font-medium",
        pass
          ? "border-emerald-500/20 bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-400"
          : "border-red-500/20 bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-400"
      )}
    >
      <Icon className="size-5" aria-hidden="true" />
      {pass ? t`Pass` : t`Fail`}
    </span>
  );
}

export function InspectionResultBody({
  step,
  activeStep,
  unitId,
  onClose,
  onSuggestCorrection
}: {
  step: JobOperationStep;
  activeStep: number;
  unitId?: string;
  onClose: () => void;
  /** A result that failed the unit, on a step mapped to a correction. */
  onSuggestCorrection?: (suggestion: CorrectionSuggestion) => void;
}) {
  const { t } = useLingui();
  const { spec, outcome: listed } = useUnitOutcome(step, activeStep);
  const { results, latest } = useUnitResultDetails(step.id, activeStep);
  // The read is current; the step list's verdicts stand in until it lands.
  const outcome = spec && results ? inspectionOutcome(spec, results) : listed;
  if (!spec || !outcome) return null;
  const canEnter = spec.source !== "device";

  return (
    <>
      <ModalHeader>
        <ModalTitle>{step.name}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <VStack spacing={4}>
          <ul className="w-full divide-y rounded border">
            {outcome.positions.map((p) => (
              <PositionRow
                key={p.key ?? ""}
                label={p.label}
                state={p.state}
                attempts={p.attempts}
                result={latest.get(p.key)}
                spec={spec}
              />
            ))}
          </ul>
          {!canEnter && (
            <p className="text-sm text-muted-foreground">
              <Trans>
                Results for this step come from the device. To redo a position,
                fire it again: its latest attempt counts.
              </Trans>
            </p>
          )}
        </VStack>
      </ModalBody>
      {canEnter ? (
        <ResultEntry
          step={step}
          spec={spec}
          activeStep={activeStep}
          unitId={unitId}
          // The first waiting position is the likely next one.
          defaultPosition={
            outcome.positions.find((p) => p.state === "Waiting")?.key ??
            outcome.positions[0]?.key ??
            null
          }
          onClose={onClose}
          onSuggestCorrection={onSuggestCorrection}
        />
      ) : (
        <ModalFooter>
          <Button variant="secondary" size="lg" onClick={onClose}>
            {t`Close`}
          </Button>
        </ModalFooter>
      )}
    </>
  );
}

function PositionRow({
  label,
  state,
  attempts,
  result,
  spec
}: {
  label: string;
  state: PositionState;
  attempts: number;
  result: UnitInspectionResult | undefined;
  spec: InspectionSpec;
}) {
  // The snapshot of each metric as judged: its limits then, not now.
  const metrics = result?.metrics ?? {};
  const files = result?.files ?? [];
  const shownImages = new Set(
    spec.files.filter((f) => f.display && f.accept === "image").map((f) => f.id)
  );
  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{label}</span>
        <span
          className={cn(
            "rounded px-2 py-0.5 text-xs font-medium",
            STATE_CLASS[state]
          )}
        >
          {state}
          {attempts > 1 && ` · ${attempts}`}
        </span>
      </div>
      {result?.verdict === "Fail" && result.failureReason && (
        <p className="rounded bg-red-500/10 px-2 py-1 text-sm text-red-600 dark:text-red-400">
          {result.failureReason}
        </p>
      )}
      {result && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
          {spec.metrics
            .filter((m) => m.display && metrics[m.key])
            .map((m) => {
              const reading = metrics[m.key]!;
              return (
                <div key={m.key} className="flex gap-1">
                  <dt className="text-muted-foreground">{m.label}</dt>
                  <dd
                    className={cn(
                      "tabular-nums",
                      !inLimits(reading) && "text-red-500"
                    )}
                  >
                    {metricText(reading.value)} {reading.unit}
                  </dd>
                </div>
              );
            })}
        </dl>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((f) =>
            shownImages.has(f.captureId) ? (
              <img
                key={f.id}
                src={getPrivateUrl(f.path)}
                alt={f.label}
                className="max-h-48 rounded border"
              />
            ) : (
              <a
                key={f.id}
                href={getPrivateUrl(f.path)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-sm underline"
              >
                <LuFile className="size-4" aria-hidden="true" />
                {f.label}
              </a>
            )
          )}
        </div>
      )}
    </li>
  );
}

const ACCEPT: Record<InspectionFileType, string> = {
  image: "image/*",
  csv: ".csv,text/csv",
  json: ".json,application/json",
  pdf: ".pdf,application/pdf",
  any: ""
};

/**
 * The entry's uploads: each pick goes straight to storage under the step's
 * folder, and only the latest pick per file is kept.
 */
function useResultFiles(step: JobOperationStep) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const { company } = useUser();
  const [files, setFiles] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(0);
  // An earlier pick that finishes after a later one is dropped.
  const latestPick = useRef(new Map<string, string>());

  const upload = async (
    captureId: string,
    accept: InspectionFileType,
    file: File
  ) => {
    if (!carbon) return;
    if (!acceptsFile(accept, file.name, file.type || null)) {
      toastError(t`${file.name} is not the expected kind of file`);
      return;
    }
    const pick = nanoid();
    latestPick.current.set(captureId, pick);
    setUploading((n) => n + 1);
    const name = stripSpecialCharacters(file.name) || "file";
    const filePath = `${company.id}/job/${step.operationId}/${step.id}/${pick}-${name}`;
    const uploaded = await storage(carbon)
      .company(company.id)
      .upload(filePath, file, { upsert: false });
    setUploading((n) => n - 1);
    if (latestPick.current.get(captureId) !== pick) return;
    if (uploaded.error || !uploaded.data?.path) {
      toastError(t`Failed to upload file: ${file.name}`, uploaded.error);
      return;
    }
    setFiles((prev) => ({ ...prev, [captureId]: uploaded.data.path }));
  };

  return { files, uploading: uploading > 0, upload };
}

type Entry = {
  position: string | null;
  metrics: Record<string, number>;
  verdict: InspectionVerdict | null;
  failureReason: string;
  files: Record<string, string>;
};

/** What still keeps Record off. Hints only: the server refuses with its reason. */
function useBlockedHint(
  spec: InspectionSpec,
  entry: Entry,
  uploading: boolean
) {
  const { t } = useLingui();
  if (uploading) return t`Wait for the files to upload`;
  if (spec.positions.length > 0 && !entry.position) return t`Choose a position`;
  const missing = spec.files.filter((f) => f.required && !entry.files[f.id]);
  if (missing.length > 0)
    return t`Add: ${missing.map((f) => f.label).join(", ")}`;
  if (entry.verdict === null && !judgedByLimits(spec, entry.metrics))
    return t`Choose Pass or Fail`;
  return undefined;
}

/** Whether every limited metric has a reading, so the server can judge it. */
function judgedByLimits(spec: InspectionSpec, metrics: Record<string, number>) {
  const limited = spec.metrics.filter((m) => m.min !== null || m.max !== null);
  return limited.length > 0 && limited.every((m) => m.key in metrics);
}

function entryForm(
  entry: Entry,
  ids: {
    idempotencyKey: string;
    stepId: string;
    unitId?: string;
    index: number;
  }
) {
  const form = new FormData();
  form.set("idempotencyKey", ids.idempotencyKey);
  form.set("jobOperationStepId", ids.stepId);
  if (ids.unitId) form.set("trackedEntityId", ids.unitId);
  // The record set on screen: a part without serials keys its results by it.
  form.set("index", String(ids.index));
  if (entry.position) form.set("position", entry.position);
  if (entry.verdict) form.set("verdict", entry.verdict);
  // Kept while the operator flips Pass and Fail; sent only with a Fail.
  const reason = entry.failureReason.trim();
  if (entry.verdict === "Fail" && reason) form.set("failureReason", reason);
  if (Object.keys(entry.metrics).length > 0)
    form.set("metrics", JSON.stringify(entry.metrics));
  const files = Object.entries(entry.files).map(([captureId, p]) => ({
    captureId,
    path: p
  }));
  if (files.length > 0) form.set("files", JSON.stringify(files));
  return form;
}

function ResultEntry({
  step,
  spec,
  activeStep,
  unitId,
  defaultPosition,
  onClose,
  onSuggestCorrection
}: {
  step: JobOperationStep;
  spec: InspectionSpec;
  activeStep: number;
  unitId?: string;
  defaultPosition: string | null;
  onClose: () => void;
  onSuggestCorrection?: (suggestion: CorrectionSuggestion) => void;
}) {
  const { t } = useLingui();
  // One key per open window: a double submit records one result.
  const [idempotencyKey] = useState(nanoid);
  const [position, setPosition] = useState(defaultPosition);
  const [metrics, setMetrics] = useState<Record<string, number>>({});
  const [verdict, setVerdict] = useState<InspectionVerdict | null>(null);
  const [failureReason, setFailureReason] = useState("");
  const { files, uploading, upload } = useResultFiles(step);
  const entry: Entry = { position, metrics, verdict, failureReason, files };
  const blocked = useBlockedHint(spec, entry, uploading);

  const action = useAction<{
    success: boolean;
    correction?: CorrectionSuggestion | null;
  }>({
    onSuccess: (data) => {
      if (data?.correction && onSuggestCorrection) {
        onSuggestCorrection(data.correction);
      } else if (data?.success) {
        onClose();
      }
    }
  });
  const busy = action.state !== "idle";
  const submit = () =>
    action.submit(
      entryForm(entry, {
        idempotencyKey,
        stepId: step.id,
        unitId,
        index: activeStep
      }),
      { method: "post", action: path.to.inspectionResult }
    );
  const limitsHint =
    verdict === null &&
    spec.metrics.some((m) => m.min !== null || m.max !== null)
      ? t`Judged against the limits`
      : null;

  return (
    <>
      <div className="flex flex-col gap-4 border-t px-6 py-4">
        <PositionPicker
          spec={spec}
          position={position}
          onChange={setPosition}
        />
        <MetricFields spec={spec} metrics={metrics} onChange={setMetrics} />
        {spec.files.map((f) => (
          <div key={f.id} className="flex flex-col gap-1">
            <Label htmlFor={`result-file-${f.id}`}>
              {f.label}
              {f.required ? " *" : ""}
            </Label>
            <Input
              id={`result-file-${f.id}`}
              type="file"
              accept={ACCEPT[f.accept] || undefined}
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void upload(f.id, f.accept, file);
              }}
            />
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <PassFailButtons
            value={verdict === null ? null : verdict === "Pass"}
            onChange={(passed) => setVerdict(passed ? "Pass" : "Fail")}
            disabled={busy}
            className="w-full sm:w-auto"
          />
          <p
            aria-live="polite"
            className="min-w-0 flex-1 text-sm text-muted-foreground sm:text-right"
          >
            {blocked ?? limitsHint}
          </p>
        </div>
        {verdict === "Fail" && (
          <div className="flex flex-col gap-1">
            <Label htmlFor="result-failure-reason">
              <Trans>Reason</Trans>
            </Label>
            <Input
              id="result-failure-reason"
              value={failureReason}
              maxLength={INSPECTION_SPEC_LIMITS.failureReason}
              placeholder={t`What failed, e.g. screw cross-threaded`}
              disabled={busy}
              onChange={(event) => setFailureReason(event.target.value)}
            />
          </div>
        )}
      </div>
      <ModalFooter>
        <Button variant="secondary" size="lg" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          size="lg"
          rightIcon={<LuCircleCheck />}
          isLoading={busy}
          isDisabled={busy || blocked !== undefined}
          title={blocked}
          onClick={submit}
        >
          <Trans>Record</Trans>
        </Button>
      </ModalFooter>
    </>
  );
}

function PositionPicker({
  spec,
  position,
  onChange
}: {
  spec: InspectionSpec;
  position: string | null;
  onChange: (position: string) => void;
}) {
  const { t } = useLingui();
  if (spec.positions.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <Label>
        <Trans>Position</Trans>
      </Label>
      <div
        className="flex flex-wrap gap-2"
        role="group"
        aria-label={t`Position`}
      >
        {spec.positions.map((p) => (
          <Button
            key={p.key}
            aria-pressed={position === p.key}
            variant={position === p.key ? "primary" : "secondary"}
            onClick={() => onChange(p.key)}
          >
            {p.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

function MetricFields({
  spec,
  metrics,
  onChange
}: {
  spec: InspectionSpec;
  metrics: Record<string, number>;
  onChange: Dispatch<SetStateAction<Record<string, number>>>;
}) {
  if (spec.metrics.length === 0) return null;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {spec.metrics.map((m) => (
        <NumberField
          key={m.key}
          aria-label={m.unit ? `${m.label} (${m.unit})` : m.label}
          value={metrics[m.key] ?? Number.NaN}
          onChange={(value) =>
            onChange(({ [m.key]: _, ...rest }) =>
              Number.isFinite(value) ? { ...rest, [m.key]: value } : rest
            )
          }
        >
          <Label>
            {m.label}
            {m.unit ? ` (${m.unit})` : ""}
          </Label>
          <NumberInput size="lg" />
          {(m.min !== null || m.max !== null) && (
            <span className="text-xs text-muted-foreground">
              {m.min ?? "…"} – {m.max ?? "…"} {m.unit}
            </span>
          )}
        </NumberField>
      ))}
    </div>
  );
}
