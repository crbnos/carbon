// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import type { InputProps } from "@carbon/react";
import {
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  cn,
  FormControl,
  FormErrorMessage,
  FormLabel,
  Input,
  LabelWithHelp,
  Popover,
  PopoverContent,
  PopoverTrigger
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { useLingui } from "@lingui/react/macro";
import type {
  ElementRef,
  ForwardRefExoticComponent,
  InputHTMLAttributes
} from "react";
import { forwardRef, useCallback } from "react";
import { RxCaretSort, RxCheck } from "react-icons/rx";
import * as ReactPhoneInput from "react-phone-number-input";
import flags from "react-phone-number-input/flags";
import { useControlField, useField, useFieldId } from "../hooks";
import { useFormStateContext } from "../internal/formStateContext";

const PhoneInputComponent = ReactPhoneInput.default;

type PhoneInputProps = InputProps & {
  name: string;
  label?: string;
  termId?: TermId;
  isRequired?: boolean;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> &
  Omit<ReactPhoneInput.Props<typeof ReactPhoneInput.default>, "onChange"> & {
    onChange?: (value: ReactPhoneInput.Value) => void;
    value?: ReactPhoneInput.Value;
  };

const PhoneInput: ForwardRefExoticComponent<PhoneInputProps> = forwardRef<
  ElementRef<typeof ReactPhoneInput.default>,
  PhoneInputProps
>(({ name, label, termId, isRequired, className, ...props }, ref) => {
  const fieldId = useFieldId(name);
  const { getInputProps, error, isOptional: fieldIsOptional } = useField(name);
  const [value, setValue] = useControlField<string>(name);
  const formState = useFormStateContext();
  const isDisabled =
    formState.isDisabled || formState.isReadOnly || props.disabled;
  const resolvedIsOptional = isRequired ? false : (fieldIsOptional ?? false);

  const onChange = (value: string) => {
    setValue(value);
    // @ts-expect-error
    props.onChange?.(value);
  };

  return (
    <FormControl
      data-testid={getTestId("field", name)}
      isInvalid={!!error}
      isRequired={isRequired}
    >
      {label && (
        <FormLabel htmlFor={fieldId} isOptional={resolvedIsOptional}>
          <LabelWithHelp termId={termId}>{label}</LabelWithHelp>
        </FormLabel>
      )}
      <PhoneInputComponent
        ref={ref}
        className={cn("flex", className)}
        disabled={isDisabled}
        flagComponent={FlagComponent}
        countrySelectComponent={CountrySelect}
        countrySelectProps={{ fieldLabel: label }}
        inputComponent={InputComponent}
        international
        {...getInputProps({
          id: fieldId,
          ...props
        })}
        // The visible input shows the number spaced out; the form posts the
        // number itself (E.164), from the hidden input below.
        name={undefined}
        value={value}
        /**
         * Handles the onChange event.
         *
         * react-phone-number-input might trigger the onChange event as undefined
         * when a valid phone number is not entered. To prevent this,
         * the value is coerced to an empty string.
         *
         * @param {E164Number | undefined} value - The entered value
         */
        // @ts-expect-error
        onChange={onChange}
        {...props}
      />
      <input type="hidden" name={name} value={value ?? ""} />
      {error && <FormErrorMessage>{error}</FormErrorMessage>}
    </FormControl>
  );
});
PhoneInput.displayName = "PhoneInput";

const InputComponent = forwardRef<HTMLInputElement, InputProps>(
  ({ className, ...props }, ref) => (
    <Input
      className={cn("rounded-s-none rounded-e-lg", className)}
      {...props}
      ref={ref}
    />
  )
);
InputComponent.displayName = "InputComponent";

type CountrySelectOption = { label: string; value: ReactPhoneInput.Country };

type CountrySelectProps = {
  disabled?: boolean;
  value: ReactPhoneInput.Country;
  onChange: (value: ReactPhoneInput.Country) => void;
  options: CountrySelectOption[];
  /** The phone field's label, so a form's several country pickers are told
   *  apart ("Mobile country code"). */
  fieldLabel?: string;
};

const CountrySelect = ({
  disabled,
  value,
  onChange,
  options,
  fieldLabel
}: CountrySelectProps) => {
  const { t } = useLingui();
  const name = fieldLabel ? t`${fieldLabel} country code` : t`Country code`;
  const handleSelect = useCallback(
    (country: ReactPhoneInput.Country) => {
      onChange(country);
    },
    [onChange]
  );

  return (
    <Popover modal={true}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={"ghost"}
          // The input's height, from the row: `h-full` needs a parent with a
          // definite height, which a form field sized to its content is not.
          className={cn(
            "py-1 border flex gap-1 h-auto self-stretch rounded-e-none rounded-s-lg pr-1 pl-3"
          )}
          disabled={disabled}
          aria-label={value ? t`${name}: ${value}` : name}
        >
          <FlagComponent country={value} countryName={value} />
          <RxCaretSort
            className={cn(
              "h-4 w-4 opacity-50",
              disabled ? "hidden" : "opacity-100"
            )}
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-0 w-[300px]">
        <Command>
          <CommandList>
            <CommandInput placeholder={t`Search country...`} />
            <CommandEmpty>{t`No country found.`}</CommandEmpty>
            <CommandGroup>
              {options
                .filter((x) => x.value)
                .map((option) => (
                  <CommandItem
                    className="gap-2"
                    key={option.value}
                    onSelect={() => handleSelect(option.value)}
                  >
                    <FlagComponent
                      country={option.value}
                      countryName={option.label}
                    />
                    <span className="text-sm flex-1">{option.label}</span>
                    {option.value && (
                      <span className="text-sm text-foreground/50">
                        {`+${ReactPhoneInput.getCountryCallingCode(
                          option.value
                        )}`}
                      </span>
                    )}
                    <RxCheck
                      className={cn(
                        "ml-auto h-4 w-4",
                        option.value === value ? "opacity-100" : "opacity-0"
                      )}
                    />
                  </CommandItem>
                ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};

const FlagComponent = ({ country, countryName }: ReactPhoneInput.FlagProps) => {
  const Flag = flags[country];

  return (
    <span className="flex h-4 w-6 overflow-hidden rounded-sm bg-foreground/20">
      {Flag && <Flag title={countryName} />}
    </span>
  );
};
FlagComponent.displayName = "FlagComponent";

export default PhoneInput;
