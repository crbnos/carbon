// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import type { InputProps } from "@carbon/react";
import {
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  Input as InputBase,
  InputGroup,
  InputLeftAddon,
  InputRightAddon,
  LabelWithHelp
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import type { ChangeEvent, ReactNode } from "react";
import { forwardRef, useState } from "react";
import { useField, useFieldId } from "../hooks";
import { useFormStateContext } from "../internal/formStateContext";
import type { ValidationBehaviorOptions } from "../internal/getInputProps";

type FormInputProps = InputProps & {
  name: string;
  label?: ReactNode;
  termId?: TermId;
  isConfigured?: boolean;
  isOptional?: boolean;
  isRequired?: boolean;
  helperText?: string;
  characterLimit?: number;
  prefix?: string;
  suffix?: string;
  validationBehavior?: ValidationBehaviorOptions;
  onConfigure?: () => void;
};

const Input = forwardRef<HTMLInputElement, FormInputProps>(
  (
    {
      name,
      label,
      termId,
      isConfigured,
      isOptional,
      isRequired,
      helperText,
      characterLimit,
      prefix,
      suffix,
      onConfigure,
      maxLength,
      isDisabled: isDisabledProp,
      isReadOnly: isReadOnlyProp,
      ...rest
    },
    ref
  ) => {
    const fieldId = useFieldId(name);
    const {
      getInputProps,
      error,
      defaultValue,
      isOptional: fieldIsOptional
    } = useField(name);
    const formState = useFormStateContext();
    const isDisabled = formState.isDisabled || isDisabledProp;
    const isReadOnly = formState.isReadOnly || isReadOnlyProp;
    const [characterCount, setCharacterCount] = useState(
      defaultValue?.length ?? 0
    );
    const onChange = (e: ChangeEvent<HTMLInputElement>) => {
      if (characterLimit) setCharacterCount(e.target.value.length);
    };
    const resolvedIsOptional =
      isOptional ?? (isRequired ? false : (fieldIsOptional ?? false));

    return (
      <FormControl
        data-testid={getTestId("field", name)}
        isInvalid={!!error}
        isRequired={isRequired}
        isDisabled={isDisabled}
        isReadOnly={isReadOnly}
      >
        {label ? (
          <FormLabel
            htmlFor={fieldId}
            isOptional={resolvedIsOptional}
            isConfigured={isConfigured}
            onConfigure={onConfigure}
          >
            <LabelWithHelp termId={termId}>{label}</LabelWithHelp>
          </FormLabel>
        ) : (
          <label htmlFor={fieldId} className="sr-only">
            {rest.placeholder ?? name}
          </label>
        )}
        {prefix || suffix ? (
          <InputGroup>
            {prefix && <InputLeftAddon children={prefix} />}
            <InputBase
              ref={ref}
              {...getInputProps({
                id: fieldId,
                ...rest
              })}
              maxLength={characterLimit ?? maxLength}
              {...(characterLimit ? { onChange } : {})}
              isDisabled={isDisabled}
              isReadOnly={isReadOnly}
            />
            {suffix && <InputRightAddon children={suffix} />}
          </InputGroup>
        ) : (
          <InputBase
            ref={ref}
            {...getInputProps({
              id: fieldId,
              ...rest
            })}
            maxLength={characterLimit ?? maxLength}
            {...(characterLimit ? { onChange } : {})}
            isDisabled={isDisabled}
            isReadOnly={isReadOnly}
          />
        )}

        {characterLimit && (
          <FormHelperText>
            {characterCount}/{characterLimit}
          </FormHelperText>
        )}
        {helperText && <FormHelperText>{helperText}</FormHelperText>}
        {error && <FormErrorMessage>{error}</FormErrorMessage>}
      </FormControl>
    );
  }
);

Input.displayName = "Input";

export default Input;
