// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Hidden, useFormContext } from "@carbon/form";
import {
  Button,
  Checkbox,
  IconButton,
  Input,
  Label,
  Switch,
  VStack
} from "@carbon/react";
import {
  INSPECTION_FILE_TYPES,
  INSPECTION_SOURCES,
  INSPECTION_SPEC_LIMITS,
  type InspectionFile,
  type InspectionFileType,
  type InspectionMetric,
  type InspectionSource,
  type InspectionSpec,
  inspectionKeySchema,
  inspectionSpecSchema,
  KEY_MESSAGE,
  parseInspectionSpec
} from "@carbon/utils/inspection-spec";
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import { useId, useState } from "react";
import { LuCirclePlus, LuX } from "react-icons/lu";
import { useCommit } from "./useCommit";

const numberOrNull = (value: string) => {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const SELECT_CLASS =
  "h-9 rounded-md border border-input bg-background px-2 text-sm";

const NEW_METRIC: InspectionMetric = {
  key: "",
  label: "",
  unit: null,
  min: null,
  max: null,
  display: true
};

const NEW_FILE: InspectionFile = {
  id: "",
  label: "",
  accept: "any",
  required: false,
  display: false
};

// A row with a client id for its React key: a metric's key or a file's id is
// typed by the user, so it can be empty or repeated while editing.
type Keyed<T> = T & { uid: string };

/**
 * An editable list whose rows keep their identity across removes.
 * `onChanged` follows every change but typing (`typed`), which commits on blur.
 */
function useRows<T extends object>(initial: T[], onChanged: () => void) {
  const [rows, setRows] = useState<Keyed<T>[]>(() =>
    initial.map((row) => ({ ...row, uid: nanoid() }))
  );
  return {
    rows,
    add: (row: T) => {
      setRows((prev) => [...prev, { ...row, uid: nanoid() }]);
      onChanged();
    },
    update: (uid: string, patch: Partial<T>, typed = false) => {
      setRows((prev) =>
        prev.map((row) => (row.uid === uid ? { ...row, ...patch } : row))
      );
      if (!typed) onChanged();
    },
    remove: (uid: string) => {
      setRows((prev) => prev.filter((row) => row.uid !== uid));
      onChanged();
    },
    values: (): T[] => rows.map(({ uid: _, ...row }) => row as unknown as T)
  };
}

type RowsOf<T extends object> = ReturnType<typeof useRows<T>>;

const positionsToText = (positions: InspectionSpec["positions"]) =>
  positions
    .map((p) => (p.label === p.key ? p.key : `${p.key}=${p.label}`))
    .join(", ");

// One key per comma, a label after '='.
const textToPositions = (text: string): InspectionSpec["positions"] =>
  text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [key = "", ...label] = part.split("=");
      return { key: key.trim(), label: label.join("=").trim() || key.trim() };
    });

/**
 * An Inspection step's results: the step key an outside system names it by,
 * and the metrics, files and positions each attempt records. Off, the step is
 * a plain Inspection (the operator's Pass or Fail and photos). Posts the spec
 * as one JSON value, `null` when off; the server validates it.
 */
export function InspectionResultSpec({
  defaultSpec,
  defaultKey,
  isDisabled = false,
  onChange
}: {
  defaultSpec: unknown;
  defaultKey: string | null | undefined;
  isDisabled?: boolean;
  /**
   * Commits each change instead of posting form fields, as the step columns
   * it writes: a switch, choice, add or remove at once, typed text when it
   * loses focus. The key is trimmed, and empty is `null`. The component
   * still reads its defaults once, so remount it to show a value set
   * elsewhere (an undo). The schema's errors show in place of the server's.
   * It must still sit in a ValidatedForm, whose state it reads.
   */
  onChange?: (fields: {
    inspectionSpec?: InspectionSpec | null;
    key?: string | null;
  }) => void;
}) {
  const { t } = useLingui();
  const { fieldErrors: serverErrors } = useFormContext();
  const isControlled = onChange !== undefined;
  // The add-step form and an edit form can be open at once.
  const id = useId();
  const draft = useSpecDraft(defaultSpec, onChange);
  const { enabled, spec, commit, commitAfterRender } = draft;
  const [savedKey, setSavedKey] = useState(() => defaultKey?.trim() || null);
  // Controlled, errors show once the user has left a field, not while typing
  // the first one.
  const [hasBlurred, setHasBlurred] = useState(false);
  const fieldErrors = shownErrors({
    isControlled,
    hasBlurred,
    spec,
    savedKey,
    serverErrors
  });
  const errors = specErrors(fieldErrors);
  const commitKey = (key: string | null) => {
    if (key === savedKey) return;
    setSavedKey(key);
    onChange?.({ key });
  };

  return (
    <VStack
      spacing={3}
      className={isControlled ? "w-full" : "w-full border-t pt-4"}
      // Typed text commits when focus leaves it; focusout bubbles.
      onBlur={
        isControlled
          ? () => {
              setHasBlurred(true);
              commit();
            }
          : undefined
      }
    >
      {!isControlled && (
        <Hidden name="inspectionSpec" value={JSON.stringify(spec)} />
      )}
      <StepKeyField
        id={id}
        defaultKey={defaultKey}
        isDisabled={isDisabled}
        error={fieldErrors.key}
        onCommit={isControlled ? commitKey : undefined}
      />
      <div className="flex w-full items-center justify-between gap-2">
        <VStack spacing={0}>
          <Label>
            <Trans>Record results</Trans>
          </Label>
          <p className="text-xs text-muted-foreground text-pretty">
            <Trans>
              Each attempt records metrics, files and a position. The step is
              done once every position has a result.
            </Trans>
          </p>
        </VStack>
        <Switch
          aria-label={t`Record results`}
          checked={enabled}
          disabled={isDisabled}
          onCheckedChange={(checked) => {
            draft.setEnabled(!!checked);
            commitAfterRender();
          }}
        />
      </div>
      {enabled && (
        <>
          <SourceAndPositions
            id={id}
            source={draft.source}
            onSource={(next) => {
              draft.setSource(next);
              commitAfterRender();
            }}
            positionsText={draft.positionsText}
            onPositions={draft.setPositionsText}
            isDisabled={isDisabled}
          />
          <MetricRows metrics={draft.metrics} isDisabled={isDisabled} />
          <FileRows files={draft.files} isDisabled={isDisabled} />
          {errors.length > 0 && (
            <ul className="text-xs text-destructive">
              {errors.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </VStack>
  );
}

/**
 * The spec being edited, `null` while results are off, and the commit that
 * sends it. The defaults are read once.
 */
function useSpecDraft(
  defaultSpec: unknown,
  onChange:
    | ((fields: { inspectionSpec: InspectionSpec | null }) => void)
    | undefined
) {
  const [initial] = useState(() => parseInspectionSpec(defaultSpec));
  const [enabled, setEnabled] = useState(initial !== null);
  const [source, setSource] = useState<InspectionSource>(
    initial?.source ?? "either"
  );
  const [positionsText, setPositionsText] = useState(() =>
    positionsToText(initial?.positions ?? [])
  );
  // The rows are built before the commit they feed. They only call this from
  // an event, by when the commit exists.
  const onRowsChanged = () => commitAfterRender();
  const metrics = useRows<InspectionMetric>(
    initial?.metrics ?? [],
    onRowsChanged
  );
  const files = useRows<InspectionFile>(initial?.files ?? [], onRowsChanged);

  const spec: InspectionSpec | null = enabled
    ? {
        source,
        positions: textToPositions(positionsText),
        metrics: metrics.values(),
        files: files.values()
      }
    : null;
  const { commit, commitAfterRender } = useCommit(
    { inspectionSpec: spec },
    onChange
  );
  return {
    enabled,
    setEnabled,
    source,
    setSource,
    positionsText,
    setPositionsText,
    metrics,
    files,
    spec,
    commit,
    commitAfterRender
  };
}

// Uncontrolled, the server's errors; controlled, nothing posts, so the
// schema's own.
function shownErrors({
  isControlled,
  hasBlurred,
  spec,
  savedKey,
  serverErrors
}: {
  isControlled: boolean;
  hasBlurred: boolean;
  spec: InspectionSpec | null;
  savedKey: string | null;
  serverErrors: Record<string, string>;
}): Record<string, string> {
  if (!isControlled) return serverErrors;
  return hasBlurred ? controlledErrors(spec, savedKey) : {};
}

const specErrors = (fieldErrors: Record<string, string>) =>
  Object.entries(fieldErrors)
    .filter(
      ([key]) => key === "inspectionSpec" || key.startsWith("inspectionSpec.")
    )
    .map(([, message]) => message);

function StepKeyField({
  id,
  defaultKey,
  isDisabled,
  error,
  onCommit
}: {
  id: string;
  defaultKey: string | null | undefined;
  isDisabled: boolean;
  error: string | undefined;
  /** Set when controlled: takes the trimmed key, `null` when empty, on blur. */
  onCommit: ((key: string | null) => void) | undefined;
}) {
  const { t } = useLingui();
  return (
    <div className="flex w-full flex-col gap-1">
      <Label htmlFor={`${id}-key`}>
        <Trans>Step key</Trans>
      </Label>
      <Input
        id={`${id}-key`}
        name={onCommit ? undefined : "key"}
        defaultValue={defaultKey ?? ""}
        placeholder="torque"
        disabled={isDisabled}
        onBlur={
          onCommit
            ? (e) => onCommit(e.currentTarget.value.trim() || null)
            : undefined
        }
      />
      <p className="text-xs text-muted-foreground">
        {error ?? t`What a device or script names this step by. Optional.`}
      </p>
    </div>
  );
}

function SourceAndPositions({
  id,
  source,
  onSource,
  positionsText,
  onPositions,
  isDisabled
}: {
  id: string;
  source: InspectionSource;
  onSource: (source: InspectionSource) => void;
  positionsText: string;
  onPositions: (text: string) => void;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  const sourceLabel: Record<InspectionSource, string> = {
    operator: t`Operator`,
    device: t`Device`,
    either: t`Operator or device`
  };
  return (
    <>
      <div className="flex w-full flex-col gap-1">
        <Label htmlFor={`${id}-source`}>
          <Trans>Results from</Trans>
        </Label>
        <select
          id={`${id}-source`}
          className={SELECT_CLASS}
          value={source}
          disabled={isDisabled}
          onChange={(e) => onSource(e.target.value as InspectionSource)}
        >
          {INSPECTION_SOURCES.map((s) => (
            <option key={s} value={s}>
              {sourceLabel[s]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex w-full flex-col gap-1">
        <Label htmlFor={`${id}-positions`}>
          <Trans>Positions</Trans>
        </Label>
        <Input
          id={`${id}-positions`}
          value={positionsText}
          placeholder="1, 2, 3, 4"
          disabled={isDisabled}
          onChange={(e) => onPositions(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          <Trans>
            Comma separated; a label after '=' (A1=Front left). Empty: one
            result per unit.
          </Trans>
        </p>
      </div>
    </>
  );
}

function MetricRows({
  metrics,
  isDisabled
}: {
  metrics: RowsOf<InspectionMetric>;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  return (
    <Rows
      title={t`Metrics`}
      addLabel={t`Add metric`}
      canAdd={metrics.rows.length < INSPECTION_SPEC_LIMITS.metrics}
      isDisabled={isDisabled}
      onAdd={() => metrics.add(NEW_METRIC)}
    >
      {metrics.rows.map((m) => {
        const set = (patch: Partial<InspectionMetric>, typed = false) =>
          metrics.update(m.uid, patch, typed);
        return (
          <Row
            key={m.uid}
            removeLabel={t`Remove metric`}
            isDisabled={isDisabled}
            onRemove={() => metrics.remove(m.uid)}
          >
            <Input
              aria-label={t`Key`}
              placeholder={t`key`}
              value={m.key}
              disabled={isDisabled}
              onChange={(e) => set({ key: e.target.value }, true)}
            />
            <Input
              aria-label={t`Label`}
              placeholder={t`Label`}
              value={m.label}
              disabled={isDisabled}
              onChange={(e) => set({ label: e.target.value }, true)}
            />
            <Input
              aria-label={t`Unit`}
              placeholder={t`Unit`}
              value={m.unit ?? ""}
              disabled={isDisabled}
              onChange={(e) =>
                set({ unit: e.target.value.trim() || null }, true)
              }
            />
            <Input
              aria-label={t`Minimum`}
              placeholder={t`Min`}
              type="number"
              value={m.min ?? ""}
              disabled={isDisabled}
              onChange={(e) => set({ min: numberOrNull(e.target.value) }, true)}
            />
            <Input
              aria-label={t`Maximum`}
              placeholder={t`Max`}
              type="number"
              value={m.max ?? ""}
              disabled={isDisabled}
              onChange={(e) => set({ max: numberOrNull(e.target.value) }, true)}
            />
            <Checkbox
              aria-label={t`Show on the shop floor`}
              title={t`Show on the shop floor`}
              checked={m.display}
              disabled={isDisabled}
              onCheckedChange={(checked) => set({ display: !!checked })}
            />
          </Row>
        );
      })}
    </Rows>
  );
}

function FileRows({
  files,
  isDisabled
}: {
  files: RowsOf<InspectionFile>;
  isDisabled: boolean;
}) {
  const { t } = useLingui();
  return (
    <Rows
      title={t`Files`}
      addLabel={t`Add file`}
      canAdd={files.rows.length < INSPECTION_SPEC_LIMITS.files}
      isDisabled={isDisabled}
      onAdd={() => files.add(NEW_FILE)}
    >
      {files.rows.map((f) => {
        const set = (patch: Partial<InspectionFile>, typed = false) =>
          files.update(f.uid, patch, typed);
        return (
          <Row
            key={f.uid}
            removeLabel={t`Remove file`}
            isDisabled={isDisabled}
            onRemove={() => files.remove(f.uid)}
          >
            <Input
              aria-label={t`Id`}
              placeholder={t`id`}
              value={f.id}
              disabled={isDisabled}
              onChange={(e) => set({ id: e.target.value }, true)}
            />
            <Input
              aria-label={t`Label`}
              placeholder={t`Label`}
              value={f.label}
              disabled={isDisabled}
              onChange={(e) => set({ label: e.target.value }, true)}
            />
            <select
              aria-label={t`Kind`}
              className={SELECT_CLASS}
              value={f.accept}
              disabled={isDisabled}
              onChange={(e) =>
                set({ accept: e.target.value as InspectionFileType })
              }
            >
              {INSPECTION_FILE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1 text-xs">
              <Checkbox
                checked={f.required}
                disabled={isDisabled}
                onCheckedChange={(checked) => set({ required: !!checked })}
              />
              <Trans>Required</Trans>
            </label>
            {f.accept === "image" && (
              <label className="flex items-center gap-1 text-xs">
                <Checkbox
                  checked={f.display}
                  disabled={isDisabled}
                  onCheckedChange={(checked) => set({ display: !!checked })}
                />
                <Trans>Show</Trans>
              </label>
            )}
          </Row>
        );
      })}
    </Rows>
  );
}

function Rows({
  title,
  addLabel,
  canAdd,
  isDisabled,
  onAdd,
  children
}: {
  title: string;
  addLabel: string;
  canAdd: boolean;
  isDisabled: boolean;
  onAdd: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex w-full flex-col gap-2">
      <Label>{title}</Label>
      {children}
      <Button
        variant="secondary"
        size="sm"
        leftIcon={<LuCirclePlus />}
        isDisabled={isDisabled || !canAdd}
        onClick={onAdd}
        className="self-start"
      >
        {addLabel}
      </Button>
    </div>
  );
}

function Row({
  removeLabel,
  isDisabled,
  onRemove,
  children
}: {
  removeLabel: string;
  isDisabled: boolean;
  onRemove: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex w-full flex-wrap items-center gap-2 [&>input]:w-24 [&>input]:flex-1">
      {children}
      <IconButton
        aria-label={removeLabel}
        variant="ghost"
        size="sm"
        icon={<LuX />}
        isDisabled={isDisabled}
        onClick={onRemove}
      />
    </div>
  );
}

/**
 * The schema's errors under the keys the server's would have, for a spec
 * that is only committed, never posted.
 */
function controlledErrors(
  spec: InspectionSpec | null,
  key: string | null
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (key !== null) {
    const parsed = inspectionKeySchema.safeParse(key);
    if (!parsed.success)
      errors.key = parsed.error.issues[0]?.message ?? KEY_MESSAGE;
  }
  if (spec !== null) {
    const parsed = inspectionSpecSchema.safeParse(spec);
    if (!parsed.success)
      for (const issue of parsed.error.issues)
        errors[["inspectionSpec", ...issue.path.map(String)].join(".")] ??=
          issue.message;
  }
  return errors;
}
