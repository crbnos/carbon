// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useState } from "react";
import { useCustomFieldLabels } from "~/modules/workflows/ui/Builder/catalog";
import { useBuilderStoreApi } from "~/modules/workflows/ui/Builder/context";
import { pickControl } from "./control";
import { Field } from "./Field";
import { InlineValueEditor } from "./InlineValueEditor";
import { LiteralControl } from "./LiteralControl";
import type { ValueFieldProps } from "./types";
import { VariableChip } from "./VariableChip";
import { pickAccepts } from "./variableMenu";
import { VariableMenuPopover } from "./VariableMenuPopover";
import { VariablePickControl } from "./VariablePickControl";

export function ValueField({
  label,
  type,
  accepts,
  required,
  helpTermId,
  help,
  hint,
  defaultValue,
  choices,
  precision,
  value,
  onChange,
  context,
  placeholder,
  issue,
  partIssues,
  isReadOnly
}: ValueFieldProps) {
  const store = useBuilderStoreApi();
  const segmentLabels = useCustomFieldLabels();
  const [pickerOpen, setPickerOpen] = useState(false);
  const control = pickControl(type, value, choices);
  const acceptsFilter = pickAccepts(type, accepts);
  const ref =
    value?.kind === "ref" || value?.kind === "item" ? value : undefined;

  // Undefined when the step is gone — `VariableChip` keys its "step removed"
  // state off that, so it must not be defaulted to the id.
  const nodeTitle =
    ref?.kind === "ref"
      ? store.getState().nodes.find((n) => n.id === ref.nodeId)?.name
      : undefined;

  if (control === "inline") {
    return (
      <Field
        label={label}
        required={required}
        helpTermId={helpTermId}
        help={help}
        issue={issue}
        hint={hint}
      >
        <InlineValueEditor
          accepts={acceptsFilter}
          collapseSingleRef
          value={value}
          onChange={onChange}
          context={context}
          placeholder={placeholder}
          hasIssue={!!issue}
          isReadOnly={isReadOnly}
          // A lone variable is stored bare, so the field's own message is about it.
          partIssues={
            value?.kind === "template"
              ? partIssues
              : issue !== undefined
                ? { 0: issue }
                : undefined
          }
        />
      </Field>
    );
  }

  return (
    <Field
      label={label}
      required={required}
      helpTermId={helpTermId}
      help={help}
      issue={issue}
      hint={hint}
    >
      {/* The popup anchors to the control itself. A field is either a value you write
          or a variable you pick — never a box with a second way in bolted to its edge. */}
      <VariableMenuPopover
        accepts={acceptsFilter}
        context={context}
        onChange={onChange}
        open={isReadOnly ? false : pickerOpen}
        onOpenChange={setPickerOpen}
      >
        <div className="flex min-w-0 flex-1 items-center">
          {control === "chip" || control === "pick" ? (
            <VariablePickControl
              placeholder={placeholder}
              hasIssue={!!issue}
              isReadOnly={isReadOnly}
              onOpen={() => setPickerOpen(true)}
              chip={
                control === "chip" && ref ? (
                  <VariableChip
                    variable={ref}
                    nodeTitle={nodeTitle}
                    segmentLabels={segmentLabels}
                    invalid={issue}
                    isReadOnly={isReadOnly}
                    onRemove={() => onChange(undefined)}
                    onReopen={() => setPickerOpen(true)}
                  />
                ) : undefined
              }
            />
          ) : (
            <LiteralControl
              type={type}
              choices={choices}
              precision={precision}
              defaultValue={defaultValue}
              value={
                value?.kind === "literal"
                  ? (value.value as
                      | string
                      | number
                      | boolean
                      | string[]
                      | null
                      | undefined)
                  : undefined
              }
              onChange={onChange}
              onRequestVariable={() => setPickerOpen(true)}
              isReadOnly={isReadOnly}
            />
          )}
        </div>
      </VariableMenuPopover>
    </Field>
  );
}
