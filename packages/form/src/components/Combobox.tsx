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
import { getFieldProps } from "@carbon/testing";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { useField } from "../hooks";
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
  /** Free-text hover help on the label's ⓘ, when no glossary term fits. */
  help?: string;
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
  help,
  isLoading = false,
  isOptional,
  isRequired,
  helperText,
  emptyMessage,
  ...props
}: ComboboxProps) => {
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
      {...getFieldProps(name, "combobox")}
      isInvalid={!!error}
      isRequired={isRequired}
    >
      {label && inlineField.showLabel && (
        <FormLabel htmlFor={name} isOptional={resolvedIsOptional}>
          <LabelWithHelp termId={termId} text={help}>
            {label}
          </LabelWithHelp>
        </FormLabel>
      )}
      <input
        {...getInputProps({
          id: name,
          value: value ?? ""
        })}
        type="hidden"
        name={name}
        id={name}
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
