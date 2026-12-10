// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import type { CreatableComboboxProps as CreatableComboboxBaseProps } from "@carbon/react";
import {
  CreatableCombobox as CreatableComboboxBase,
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  LabelWithHelp
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import type { ReactNode } from "react";
import { forwardRef } from "react";

import { flushSync } from "react-dom";
import { useField, useFieldId } from "../hooks";
import { useAutoSelectSingleOption } from "../internal/autoSelectSingleOption";
import { useControlFieldWithValue } from "../internal/controlledValue";
import { useFormStateContext } from "../internal/formStateContext";
import { useInlineField } from "../internal/inlineField";

export type CreatableComboboxProps = Omit<
  CreatableComboboxBaseProps,
  "onChange"
> & {
  autoSelectSingleOption?: boolean;
  isClearable?: boolean;
  name: string;
  label?: string;
  termId?: TermId;
  helperText?: string;
  isConfigured?: boolean;
  isOptional?: boolean;
  isRequired?: boolean;
  emptyMessage?: ReactNode;
  inline?: (
    value: string,
    options: { value: string; label: string | JSX.Element; helper?: string }[]
  ) => React.ReactNode;
  onChange?: (
    newValue: { value: string; label: string | JSX.Element } | null
  ) => void;
  onConfigure?: () => void;
};

const CreatableCombobox = forwardRef<HTMLButtonElement, CreatableComboboxProps>(
  (
    {
      autoSelectSingleOption = false,
      isClearable,
      name,
      label,
      termId,
      helperText,
      isConfigured = false,
      isOptional,
      isRequired,
      emptyMessage,
      onConfigure,
      ...props
    },
    ref
  ) => {
    const fieldId = useFieldId(name);
    const {
      getInputProps,
      error,
      isOptional: fieldIsOptional
    } = useField(name);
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

    // No onChange: the job routing editor reloads rates on change, which would overwrite a saved operation's.
    useAutoSelectSingleOption({
      enabled: autoSelectSingleOption,
      options: props.options,
      value,
      setValue
    });

    const onChange = (value: string) => {
      if (value) {
        props?.onChange?.(props.options.find((o) => o.value === value) ?? null);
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
          <FormLabel
            htmlFor={fieldId}
            isConfigured={isConfigured}
            onConfigure={onConfigure}
            isOptional={resolvedIsOptional}
          >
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
        <CreatableComboboxBase
          ref={ref}
          {...props}
          value={value?.replace(/"/g, '\\"')}
          isClearable={isClearable ?? (resolvedIsOptional && !isReadOnly)}
          isReadOnly={isReadOnly}
          label={label}
          emptyMessage={emptyMessage}
          inlinePlaceholder={props.inlinePlaceholder ?? inlineField.placeholder}
          className="w-full"
          onChange={(newValue) => {
            flushSync(() => {
              setValue(newValue?.replace(/"/g, '\\"') ?? "");
            });
            onChange(newValue?.replace(/"/g, '\\"') ?? "");
          }}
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

CreatableCombobox.displayName = "CreatableCombobox";

export default CreatableCombobox;
