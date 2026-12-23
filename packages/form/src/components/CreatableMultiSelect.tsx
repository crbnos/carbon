// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import type { CreatableMultiSelectProps as CreatableMultiSelectBaseProps } from "@carbon/react";
import {
  CreatableMultiSelect as CreatableMultiSelectBase,
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  LabelWithHelp,
  optionLabelText
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import type { ReactNode } from "react";
import { forwardRef, useMemo } from "react";

import { useField, useFieldId } from "../hooks";
import { useControlFieldWithValue } from "../internal/controlledValue";
import { useFormStateContext } from "../internal/formStateContext";
import { useInlineField } from "../internal/inlineField";

export type CreatableMultiSelectProps = Omit<
  CreatableMultiSelectBaseProps,
  "onChange" | "value"
> & {
  name: string;
  label?: string;
  termId?: TermId;
  helperText?: string;
  isOptional?: boolean;
  emptyMessage?: ReactNode;
  value?: string[];
  onChange?: (newValue: string[]) => void;
};

const CreatableMultiSelect = forwardRef<
  HTMLButtonElement,
  CreatableMultiSelectProps
>(
  (
    {
      name,
      label,
      termId,
      helperText,
      isOptional,
      emptyMessage,
      options = [],
      ...props
    },
    ref
  ) => {
    const fieldId = useFieldId(name);
    const { error, isOptional: fieldIsOptional } = useField(name);
    const [value, setValue] = useControlFieldWithValue<string[] | undefined>(
      name,
      props.value
    );
    const formState = useFormStateContext();
    const isReadOnly =
      formState.isReadOnly || formState.isDisabled || props.isReadOnly;
    const resolvedIsOptional = isOptional ?? fieldIsOptional ?? false;
    const inlineField = useInlineField({
      inline: !!props.inline,
      label,
      isEmpty: (value ?? []).filter(Boolean).length === 0,
      isReadOnly
    });

    const onChange = (value: string[]) => {
      setValue(value);
      props.onChange?.(value);
    };

    const sortedOptions = useMemo(() => {
      // Split options into selected and unselected
      const selectedOptions = options.filter((opt) =>
        value?.includes(opt.value)
      );
      const unselectedOptions = options.filter(
        (opt) => !value?.includes(opt.value)
      );

      // Sort unselected options alphabetically by label
      const sortedUnselected = [...unselectedOptions].sort((a, b) =>
        optionLabelText(a).localeCompare(optionLabelText(b))
      );

      // Combine selected options first, followed by sorted unselected options
      return [...selectedOptions, ...sortedUnselected];
    }, [options, value]);

    return (
      <FormControl data-testid={getTestId("field", name)} isInvalid={!!error}>
        {label && inlineField.showLabel && (
          <FormLabel htmlFor={fieldId} isOptional={resolvedIsOptional}>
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
        <CreatableMultiSelectBase
          ref={ref}
          {...props}
          options={sortedOptions}
          value={value ?? []}
          onChange={(newValue) => {
            setValue(newValue ?? []);
            onChange(newValue ?? []);
          }}
          isReadOnly={isReadOnly}
          label={label}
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
  }
);

CreatableMultiSelect.displayName = "CreatableMultiSelect";

export default CreatableMultiSelect;
