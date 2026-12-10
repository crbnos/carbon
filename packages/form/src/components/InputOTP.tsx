// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  InputOTP as InputOTPBase,
  InputOTPGroup,
  InputOTPSlot
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import type { ReactNode } from "react";
import { forwardRef, useEffect } from "react";
import { useControlField, useField, useFieldId } from "../hooks";
import { useFormStateContext } from "../internal/formStateContext";
import type { ValidationBehaviorOptions } from "../internal/getInputProps";
import { useFormContext } from "../userFacingFormContext";

type FormInputOTPProps = {
  name: string;
  label?: ReactNode;
  /** Names the field without showing a label, for screens whose heading already says what the code is. */
  "aria-label"?: string;
  autoFocus?: boolean;
  isConfigured?: boolean;
  isOptional?: boolean;
  isRequired?: boolean;
  helperText?: string;
  maxLength?: number;
  validationBehavior?: ValidationBehaviorOptions;
  onConfigure?: () => void;
};

const InputOTP = forwardRef<HTMLInputElement, FormInputOTPProps>(
  (
    {
      name,
      label,
      "aria-label": ariaLabel,
      autoFocus,
      isConfigured,
      isOptional,
      isRequired,
      helperText,
      maxLength = 6,
      onConfigure,
      ...rest
    },
    ref
  ) => {
    const fieldId = useFieldId(name);
    const { error, isOptional: fieldIsOptional } = useField(name);
    const [value, setValue] = useControlField<string>(name);
    const formState = useFormStateContext();
    const isDisabled = formState.isDisabled || formState.isReadOnly;
    const resolvedIsOptional =
      isOptional ?? (isRequired ? false : (fieldIsOptional ?? false));

    const { submit } = useFormContext();
    useEffect(() => {
      if (value?.length === maxLength) submit();
    }, [value, maxLength, submit]);

    return (
      <FormControl
        data-testid={getTestId("field", name)}
        isInvalid={!!error}
        isRequired={isRequired}
      >
        {label ? (
          <FormLabel
            htmlFor={fieldId}
            isOptional={resolvedIsOptional}
            isConfigured={isConfigured}
            onConfigure={onConfigure}
          >
            {label}
          </FormLabel>
        ) : null}

        <InputOTPBase
          // FormLabel points at FormControl's generated id, not this input.
          aria-label={
            ariaLabel ??
            (typeof label === "string" && label ? label : undefined)
          }
          name={name}
          maxLength={6}
          value={value}
          onChange={setValue}
          ref={ref}
          autoFocus={autoFocus}
          disabled={isDisabled}
        >
          <InputOTPGroup>
            <InputOTPSlot index={0} />
            <InputOTPSlot index={1} />
            <InputOTPSlot index={2} />
            <InputOTPSlot index={3} />
            <InputOTPSlot index={4} />
            <InputOTPSlot index={5} />
          </InputOTPGroup>
        </InputOTPBase>

        {helperText && <FormHelperText>{helperText}</FormHelperText>}
        {error && <FormErrorMessage>{error}</FormErrorMessage>}
      </FormControl>
    );
  }
);

InputOTP.displayName = "InputOTP";

export default InputOTP;
