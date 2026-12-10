// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import type { MultiSelectProps as MultiSelectBaseProps } from "@carbon/react";
import {
  Badge,
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  LabelWithHelp,
  MultiSelect as MultiSelectBase
} from "@carbon/react";
import { getTestId } from "@carbon/testing";

import type { ReactNode } from "react";
import { useField, useFieldId } from "../hooks";
import { useControlFieldWithValue } from "../internal/controlledValue";
import { useFormStateContext } from "../internal/formStateContext";
import { useInlineField } from "../internal/inlineField";

export type MultiSelectProps = Omit<
  MultiSelectBaseProps,
  "onChange" | "value" | "inline"
> & {
  name: string;
  label?: string;
  termId?: TermId;
  helperText?: string;
  emptyMessage?: ReactNode;
  value?: string[];
  onChange?: (newValue: { value: string; label: string }[]) => void;
  inline?: boolean;
  inlineIcon?: React.ReactElement;
  maxPreview?: number;
};

const MultiSelectPreview = (
  value: string[],
  options: { value: string; label: string; helper?: string }[],
  maxPreview?: number
) => {
  return (
    <div className="flex flex-wrap gap-1 items-start">
      {maxPreview && value.length > maxPreview ? (
        <Badge
          variant="secondary"
          className="border dark:border-none dark:shadow-button-base"
        >
          {value.length} selected
        </Badge>
      ) : (
        value.sort().map((val: string) => {
          const option = options.find((opt) => opt.value === val);
          const label = option ? option.label : val;
          return (
            <Badge
              className="max-w-[160px] border dark:border-none dark:shadow-button-base"
              key={val}
              variant="secondary"
            >
              <span className="truncate">{label}</span>
            </Badge>
          );
        })
      )}
    </div>
  );
};

const MultiSelect = ({
  name,
  label,
  termId,
  helperText,
  maxPreview,
  emptyMessage,
  ...props
}: MultiSelectProps) => {
  const fieldId = useFieldId(name);
  const { error, isOptional: fieldIsOptional } = useField(name);
  const [value, setValue] = useControlFieldWithValue<string[]>(
    name,
    props.value
  );
  const formState = useFormStateContext();
  const isReadOnly =
    formState.isReadOnly || formState.isDisabled || props.isReadOnly;
  const inlineField = useInlineField({
    inline: !!props.inline,
    label,
    isEmpty: (value ?? []).filter(Boolean).length === 0,
    isReadOnly
  });

  const onChange = (value: string[]) => {
    props?.onChange?.(props.options.filter((o) => value.includes(o.value)));
  };

  return (
    <FormControl data-testid={getTestId("field", name)} isInvalid={!!error}>
      {label && inlineField.showLabel && (
        <FormLabel htmlFor={fieldId} isOptional={fieldIsOptional ?? false}>
          <LabelWithHelp termId={termId}>{label}</LabelWithHelp>
        </FormLabel>
      )}
      {(value ?? []).filter(Boolean).map((selection, index) => (
        <input
          key={`${name}[${index}]`}
          type="hidden"
          name={`${name}[${index}]`}
          value={selection}
        />
      ))}

      <MultiSelectBase
        {...props}
        value={(value ?? []).filter(Boolean)}
        inline={props.inline ? MultiSelectPreview : undefined}
        onChange={(newValue) => {
          setValue(newValue ?? []);
          onChange(newValue ?? []);
        }}
        isReadOnly={isReadOnly}
        emptyMessage={emptyMessage}
        inlinePlaceholder={props.inlinePlaceholder ?? inlineField.placeholder}
        className="w-full"
      />

      {error ? (
        <FormErrorMessage>{error}</FormErrorMessage>
      ) : (
        helperText && <FormHelperText>{helperText}</FormHelperText>
      )}
    </FormControl>
  );
};

MultiSelect.displayName = "MultiSelect";

export default MultiSelect;
