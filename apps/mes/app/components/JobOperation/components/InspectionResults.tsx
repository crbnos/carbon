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
  type PositionState,
  parseInspectionSpec
} from "@carbon/utils/inspection-spec";
import { stripSpecialCharacters } from "@carbon/utils/string";
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import { useMemo, useRef, useState } from "react";
import { LuCircleCheck, LuFile } from "react-icons/lu";
import { PassFailButtons } from "#/components/Inspection/PassFail";
import { useUser } from "#/hooks";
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

export function InspectionResultBody({
  step,
  activeStep,
  unitId,
  onClose
}: {
  step: JobOperationStep;
  activeStep: number;
  unitId?: string;
  onClose: () => void;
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
              <Trans>Results for this step come from the device.</Trans>
            </p>
          )}
        </VStack>
      </ModalBody>
      {canEnter ? (
        <ResultEntry
          step={step}
          spec={spec}
          unitId={unitId}
          // The first waiting position is the likely next one.
          defaultPosition={
            outcome.positions.find((p) => p.state === "Waiting")?.key ??
            outcome.positions[0]?.key ??
            null
          }
          onClose={onClose}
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
                    {reading.value} {reading.unit}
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

function ResultEntry({
  step,
  spec,
  unitId,
  defaultPosition,
  onClose
}: {
  step: JobOperationStep;
  spec: InspectionSpec;
  unitId?: string;
  defaultPosition: string | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { carbon } = useCarbon();
  const { company } = useUser();
  // One key per open window: a double submit records one result.
  const [idempotencyKey] = useState(nanoid);
  const [position, setPosition] = useState(defaultPosition);
  const [metrics, setMetrics] = useState<Record<string, number>>({});
  const [verdict, setVerdict] = useState<InspectionVerdict | null>(null);
  const [failureReason, setFailureReason] = useState("");
  const [files, setFiles] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(0);
  // The latest pick per file: an earlier pick that finishes later is dropped.
  const latestPick = useRef(new Map<string, string>());

  const action = useAction<{ success: boolean }>({
    onSuccess: (data) => {
      if (data?.success) onClose();
    }
  });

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

  // Hints only: the server refuses an incomplete result with its reason.
  const missingFiles = spec.files.filter((f) => f.required && !files[f.id]);
  const limited = spec.metrics.filter((m) => m.min !== null || m.max !== null);
  const decided =
    verdict !== null ||
    (limited.length > 0 && limited.every((m) => m.key in metrics));
  const blocked =
    uploading > 0
      ? t`Wait for the files to upload`
      : spec.positions.length > 0 && !position
        ? t`Choose a position`
        : missingFiles.length > 0
          ? t`Add: ${missingFiles.map((f) => f.label).join(", ")}`
          : !decided
            ? t`Choose Pass or Fail`
            : undefined;

  const submit = () => {
    const form = new FormData();
    form.set("idempotencyKey", idempotencyKey);
    form.set("jobOperationStepId", step.id);
    if (unitId) form.set("trackedEntityId", unitId);
    if (position) form.set("position", position);
    if (verdict) form.set("verdict", verdict);
    // Kept while the operator flips Pass and Fail; sent only with a Fail.
    if (verdict === "Fail" && failureReason.trim())
      form.set("failureReason", failureReason.trim());
    if (Object.keys(metrics).length > 0)
      form.set("metrics", JSON.stringify(metrics));
    const sent = Object.entries(files).map(([captureId, p]) => ({
      captureId,
      path: p
    }));
    if (sent.length > 0) form.set("files", JSON.stringify(sent));
    action.submit(form, { method: "post", action: path.to.inspectionResult });
  };

  const busy = action.state !== "idle";

  return (
    <>
      <div className="flex flex-col gap-4 border-t px-6 py-4">
        {spec.positions.length > 0 && (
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
                  onClick={() => setPosition(p.key)}
                >
                  {p.label}
                </Button>
              ))}
            </div>
          </div>
        )}
        {spec.metrics.length > 0 && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {spec.metrics.map((m) => (
              <NumberField
                key={m.key}
                aria-label={m.unit ? `${m.label} (${m.unit})` : m.label}
                value={metrics[m.key] ?? Number.NaN}
                onChange={(value) =>
                  setMetrics(({ [m.key]: _, ...rest }) =>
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
        )}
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
            {blocked ??
              (verdict === null && limited.length > 0
                ? t`Judged against the limits`
                : null)}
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
