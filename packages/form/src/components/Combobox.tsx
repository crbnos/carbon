// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import type { ComboboxProps as ComboboxBaseProps } from "@carbon/react";
import {
  Combobox as ComboboxBase,
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  LabelWithHelp
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { useField, useFieldId } from "../hooks";
import { useAutoSelectSingleOption } from "../internal/autoSelectSingleOption";
import { useControlFieldWithValue } from "../internal/controlledValue";
import { useFormStateContext } from "../internal/formStateContext";
import { useInlineField } from "../internal/inlineField";

export type ComboboxProps = Omit<ComboboxBaseProps, "onChange"> & {
  /** Fill the field when it is empty and there is exactly one option. */
  autoSelectSingleOption?: boolean;
  name: string;
  label?: string;
  termId?: TermId;
  isLoading?: boolean;
  isOptional?: boolean;
  isRequired?: boolean;
  helperText?: string;
  emptyMessage?: ReactNode;
  onChange?: (
    newValue: { value: string; label: string | React.ReactNode } | null
  ) => void;
  inline?: (
    value: string,
    options: {
      value: string;
      label: string | React.ReactNode;
      helper?: string;
    }[]
  ) => React.ReactNode;
};

const Combobox = ({
  autoSelectSingleOption = false,
  name,
  label,
  termId,
  isLoading = false,
  isOptional,
  isRequired,
  helperText,
  emptyMessage,
  ...props
}: ComboboxProps) => {
  const fieldId = useFieldId(name);
  const { getInputProps, error, isOptional: fieldIsOptional } = useField(name);
  const [value, setValue] = useControlFieldWithValue<string | undefined>(
    name,
    props.value
  );
  const formState = useFormStateContext();
  const isReadOnly =
    formState.isReadOnly || formState.isDisabled || props.isReadOnly;
  const resolvedIsOptional =
    isOptional ?? (isRequired ? false : (fieldIsOptional ?? false));
  const inlineField = useInlineField({
    inline: !!props.inline,
    label,
    isEmpty: !value,
    isReadOnly
  });

  useAutoSelectSingleOption({
    enabled: autoSelectSingleOption,
    options: props.options,
    value,
    setValue,
    onChange: props.onChange
  });

  const onChange = (value: string) => {
    if (value) {
      props?.onChange?.(props?.options.find((o) => o.value === value) ?? null);
    } else {
      props?.onChange?.(null);
    }
  };

  return (
    <FormControl
      data-testid={getTestId("field", name)}
      isInvalid={!!error}
      isRequired={isRequired}
    >
      {label && inlineField.showLabel && (
        <FormLabel htmlFor={fieldId} isOptional={resolvedIsOptional}>
          <LabelWithHelp termId={termId}>{label}</LabelWithHelp>
        </FormLabel>
      )}
      <input
        {...getInputProps({
          id: fieldId,
          value: value ?? ""
        })}
        type="hidden"
        name={name}
        id={fieldId}
      />
      <ComboboxBase
        {...props}
        value={value}
        onChange={(newValue) => {
          flushSync(() => {
            setValue(newValue?.replace(/"/g, '\\"') ?? "");
          });
          onChange(newValue?.replace(/"/g, '\\"') ?? "");
        }}
        isClearable={resolvedIsOptional && !isReadOnly}
        isReadOnly={isReadOnly}
        isLoading={isLoading}
        emptyMessage={isLoading ? undefined : emptyMessage}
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

Combobox.displayName = "Combobox";

export default Combobox;
