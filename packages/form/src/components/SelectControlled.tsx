// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import {
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  LabelWithHelp
} from "@carbon/react";
import { getTestId } from "@carbon/testing";

import { useField, useFieldId } from "../hooks";
import { useControlFieldWithValue } from "../internal/controlledValue";
import { useFormStateContext } from "../internal/formStateContext";
import { useInlineField } from "../internal/inlineField";
import type { SelectBaseProps } from "./Select";
import { SelectBase } from "./Select";

export type SelectProps = Omit<SelectBaseProps, "onChange"> & {
  name: string;
  label?: string;
  termId?: TermId;
  helperText?: string;
  isConfigured?: boolean;
  isOptional?: boolean;
  options: { value: string | number; label: string | JSX.Element }[];
  onChange?: (
    newValue: { value: string; label: string | JSX.Element } | null
  ) => void;
  onConfigure?: () => void;
};

const SelectControlled = ({
  name,
  label,
  termId,
  helperText,
  options,
  isConfigured,
  isOptional,
  onConfigure,
  ...props
}: SelectProps) => {
  const fieldId = useFieldId(name);
  const { getInputProps, error, isOptional: fieldIsOptional } = useField(name);
  const formState = useFormStateContext();
  const isDisabled = formState.isDisabled || props.isDisabled;
  const isReadOnly = formState.isReadOnly || props.isReadOnly;
  const resolvedIsOptional = isOptional ?? fieldIsOptional ?? false;
  const [controlValue, setControlValue] = useControlFieldWithValue<
    string | undefined
  >(name, props.value);
  const inlineField = useInlineField({
    inline: !!props.inline,
    label,
    isEmpty: !controlValue,
    isReadOnly: isReadOnly || isDisabled
  });

  const onChange = (value: string) => {
    if (value) {
      props?.onChange?.(options.find((o) => o.value === value) ?? null);
    } else {
      props?.onChange?.(null);
    }
  };

  return (
    <FormControl data-testid={getTestId("field", name)} isInvalid={!!error}>
      {label && inlineField.showLabel && (
        <FormLabel
          htmlFor={fieldId}
          isConfigured={isConfigured}
          isOptional={resolvedIsOptional}
          onConfigure={onConfigure}
        >
          <LabelWithHelp termId={termId}>{label}</LabelWithHelp>
        </FormLabel>
      )}
      <input
        {...getInputProps({
          id: fieldId,
          value: controlValue ?? ""
        })}
        type="hidden"
        name={name}
        id={fieldId}
      />
      <SelectBase
        {...props}
        options={options}
        value={controlValue}
        onChange={(newValue) => {
          setControlValue(newValue ?? "");
          onChange(newValue ?? "");
        }}
        isClearable={resolvedIsOptional && !isReadOnly}
        isDisabled={isDisabled}
        isReadOnly={isReadOnly}
        inlinePlaceholder={inlineField.placeholder}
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

SelectControlled.displayName = "SelectControlled";

export default SelectControlled;
