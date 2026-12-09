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
  parseInspectionSpec
} from "@carbon/utils/inspection-spec";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import { LuCirclePlus, LuX } from "react-icons/lu";

const EMPTY: InspectionSpec = {
  source: "either",
  metrics: [],
  files: [],
  positions: []
};

const numberOrNull = (value: string) => {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const SELECT_CLASS =
  "h-9 rounded-md border border-input bg-background px-2 text-sm";

/**
 * An Inspection step's results: the step key an outside system names it by,
 * and the metrics, files and positions each attempt records. Off, the step is
 * a plain Inspection (the operator's Pass or Fail and photos). Posts the spec
 * as one JSON value, `null` when off; the server validates it.
 */
export function InspectionResultSpec({
  defaultSpec,
  defaultKey,
  isDisabled = false
}: {
  defaultSpec: unknown;
  defaultKey: string | null | undefined;
  isDisabled?: boolean;
}) {
  const { t } = useLingui();
  const { fieldErrors } = useFormContext();
  // The add-step form and an edit form can be open at once.
  const id = useId();
  const [initial] = useState(() => parseInspectionSpec(defaultSpec));
  const [enabled, setEnabled] = useState(initial !== null);
  const [spec, setSpec] = useState<InspectionSpec>(initial ?? EMPTY);
  // Positions edit as text: one key per comma, a label after '='.
  const [positionsText, setPositionsText] = useState(() =>
    (initial?.positions ?? [])
      .map((p) => (p.label === p.key ? p.key : `${p.key}=${p.label}`))
      .join(", ")
  );

  const set = (patch: Partial<InspectionSpec>) =>
    setSpec((prev) => ({ ...prev, ...patch }));
  const setMetric = (i: number, patch: Partial<InspectionMetric>) =>
    set({
      metrics: spec.metrics.map((m, j) => (j === i ? { ...m, ...patch } : m))
    });
  const setFile = (i: number, patch: Partial<InspectionFile>) =>
    set({
      files: spec.files.map((f, j) => (j === i ? { ...f, ...patch } : f))
    });
  const onPositions = (text: string) => {
    setPositionsText(text);
    set({
      positions: text
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const [key = "", ...label] = part.split("=");
          return {
            key: key.trim(),
            label: label.join("=").trim() || key.trim()
          };
        })
    });
  };

  const sourceLabel: Record<InspectionSource, string> = {
    operator: t`Operator`,
    device: t`Device`,
    either: t`Operator or device`
  };
  const errors = Object.entries(fieldErrors)
    .filter(
      ([key]) => key === "inspectionSpec" || key.startsWith("inspectionSpec.")
    )
    .map(([, message]) => message);

  return (
    <VStack spacing={3} className="w-full border-t pt-4">
      <Hidden
        name="inspectionSpec"
        value={enabled ? JSON.stringify(spec) : "null"}
      />
      <div className="flex w-full flex-col gap-1">
        <Label htmlFor={`${id}-key`}>
          <Trans>Step key</Trans>
        </Label>
        <Input
          id={`${id}-key`}
          name="key"
          defaultValue={defaultKey ?? ""}
          placeholder="torque"
          disabled={isDisabled}
        />
        <p className="text-xs text-muted-foreground">
          {fieldErrors.key ??
            t`What a device or script names this step by. Optional.`}
        </p>
      </div>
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
          onCheckedChange={(checked) => setEnabled(!!checked)}
        />
      </div>
      {enabled && (
        <>
          <div className="flex w-full flex-col gap-1">
            <Label htmlFor={`${id}-source`}>
              <Trans>Results from</Trans>
            </Label>
            <select
              id={`${id}-source`}
              className={SELECT_CLASS}
              value={spec.source}
              disabled={isDisabled}
              onChange={(e) =>
                set({ source: e.target.value as InspectionSource })
              }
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

          <Rows
            title={t`Metrics`}
            addLabel={t`Add metric`}
            canAdd={spec.metrics.length < INSPECTION_SPEC_LIMITS.metrics}
            isDisabled={isDisabled}
            onAdd={() =>
              set({
                metrics: [
                  ...spec.metrics,
                  {
                    key: "",
                    label: "",
                    unit: null,
                    min: null,
                    max: null,
                    display: true
                  }
                ]
              })
            }
          >
            {spec.metrics.map((m, i) => (
              <Row
                key={i}
                removeLabel={t`Remove metric`}
                isDisabled={isDisabled}
                onRemove={() =>
                  set({ metrics: spec.metrics.filter((_, j) => j !== i) })
                }
              >
                <Input
                  aria-label={t`Key`}
                  placeholder={t`key`}
                  value={m.key}
                  disabled={isDisabled}
                  onChange={(e) => setMetric(i, { key: e.target.value })}
                />
                <Input
                  aria-label={t`Label`}
                  placeholder={t`Label`}
                  value={m.label}
                  disabled={isDisabled}
                  onChange={(e) => setMetric(i, { label: e.target.value })}
                />
                <Input
                  aria-label={t`Unit`}
                  placeholder={t`Unit`}
                  value={m.unit ?? ""}
                  disabled={isDisabled}
                  onChange={(e) =>
                    setMetric(i, { unit: e.target.value.trim() || null })
                  }
                />
                <Input
                  aria-label={t`Minimum`}
                  placeholder={t`Min`}
                  type="number"
                  value={m.min ?? ""}
                  disabled={isDisabled}
                  onChange={(e) =>
                    setMetric(i, { min: numberOrNull(e.target.value) })
                  }
                />
                <Input
                  aria-label={t`Maximum`}
                  placeholder={t`Max`}
                  type="number"
                  value={m.max ?? ""}
                  disabled={isDisabled}
                  onChange={(e) =>
                    setMetric(i, { max: numberOrNull(e.target.value) })
                  }
                />
                <Checkbox
                  aria-label={t`Show on the shop floor`}
                  title={t`Show on the shop floor`}
                  checked={m.display}
                  disabled={isDisabled}
                  onCheckedChange={(checked) =>
                    setMetric(i, { display: !!checked })
                  }
                />
              </Row>
            ))}
          </Rows>

          <Rows
            title={t`Files`}
            addLabel={t`Add file`}
            canAdd={spec.files.length < INSPECTION_SPEC_LIMITS.files}
            isDisabled={isDisabled}
            onAdd={() =>
              set({
                files: [
                  ...spec.files,
                  {
                    id: "",
                    label: "",
                    accept: "any",
                    required: false,
                    display: false
                  }
                ]
              })
            }
          >
            {spec.files.map((f, i) => (
              <Row
                key={i}
                removeLabel={t`Remove file`}
                isDisabled={isDisabled}
                onRemove={() =>
                  set({ files: spec.files.filter((_, j) => j !== i) })
                }
              >
                <Input
                  aria-label={t`Id`}
                  placeholder={t`id`}
                  value={f.id}
                  disabled={isDisabled}
                  onChange={(e) => setFile(i, { id: e.target.value })}
                />
                <Input
                  aria-label={t`Label`}
                  placeholder={t`Label`}
                  value={f.label}
                  disabled={isDisabled}
                  onChange={(e) => setFile(i, { label: e.target.value })}
                />
                <select
                  aria-label={t`Kind`}
                  className={SELECT_CLASS}
                  value={f.accept}
                  disabled={isDisabled}
                  onChange={(e) =>
                    setFile(i, {
                      accept: e.target.value as InspectionFileType
                    })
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
                    onCheckedChange={(checked) =>
                      setFile(i, { required: !!checked })
                    }
                  />
                  <Trans>Required</Trans>
                </label>
                {f.accept === "image" && (
                  <label className="flex items-center gap-1 text-xs">
                    <Checkbox
                      checked={f.display}
                      disabled={isDisabled}
                      onCheckedChange={(checked) =>
                        setFile(i, { display: !!checked })
                      }
                    />
                    <Trans>Show</Trans>
                  </label>
                )}
              </Row>
            ))}
          </Rows>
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
