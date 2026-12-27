// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import { useFormContext } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import {
  DatePicker as DatePickerBase,
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  LabelWithHelp
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { DATE_YEAR_RANGE, formatDate } from "@carbon/utils/date";
import { CalendarDate, parseDate } from "@internationalized/date";
import { useLocale } from "@react-aria/i18n";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { useField, useFieldId } from "../hooks";
import { useFormStateContext } from "../internal/formStateContext";
import { useInlineField } from "../internal/inlineField";

// Shows a year outside DATE_YEAR_RANGE as invalid while it is typed.
const defaultMinValue = new CalendarDate(DATE_YEAR_RANGE.min, 1, 1);
const defaultMaxValue = new CalendarDate(DATE_YEAR_RANGE.max, 12, 31);

const log = getLogger("form");

type DatePickerProps = {
  name: string;
  label?: string;
  termId?: TermId;
  isDisabled?: boolean;
  isRequired?: boolean;
  minValue?: CalendarDate;
  maxValue?: CalendarDate;
  inline?: boolean;
  helperText?: string;
  value?: string;
  onChange?: (date: string | null) => void;
};

const safeParseDate = (value: string | undefined): CalendarDate | undefined => {
  if (!value) return undefined;
  try {
    const cleaned = value.trim();
    // YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
      return parseDate(cleaned);
    }
    // YYYY-MM-DDTHH:mm:...
    if (/^\d{4}-\d{2}-\d{2}T/.test(cleaned)) {
      return parseDate(cleaned.slice(0, 10));
    }
    const parsed = Date.parse(cleaned);
    if (!isNaN(parsed)) {
      const d = new Date(parsed);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      return parseDate(iso);
    }
  } catch (e) {
    log.error("Failed to parse date string", { value, error: e });
  }
  return undefined;
};

const DatePicker = ({
  name,
  label,
  termId,
  isDisabled: isDisabledProp = false,
  isRequired,
  minValue,
  maxValue,
  inline = false,
  helperText,
  value,
  onChange
}: DatePickerProps) => {
  const { locale } = useLocale();
  const formState = useFormStateContext();
  const isDisabled =
    formState.isDisabled || formState.isReadOnly || isDisabledProp;
  const { validate } = useFormContext();
  const fieldId = useFieldId(name);
  const {
    error,
    defaultValue,
    validate: validateField,
    isOptional: fieldIsOptional
  } = useField(name);
  const [date, setDate] = useState<CalendarDate | undefined>(
    safeParseDate(value) ?? safeParseDate(defaultValue)
  );

  useEffect(() => {
    if (value !== undefined) {
      setDate(safeParseDate(value));
    }
  }, [value]);

  const handleChange = async (newDate: CalendarDate | null) => {
    const formattedDate = newDate ? newDate.toString() : null;
    flushSync(() => {
      setDate(newDate ?? undefined);
    });
    if (inline) {
      const result = await validate();
      if (result.error) {
        setDate(date);
      } else {
        onChange?.(formattedDate);
      }
    } else {
      validateField();
      onChange?.(formattedDate);
    }
  };

  const utcValue = date ? date.toString() : "";
  const inlineField = useInlineField({
    inline,
    label,
    isEmpty: !date,
    isReadOnly: isDisabled
  });

  const DatePickerPreview = (
    <span className="flex flex-grow line-clamp-1 items-center">
      {formatDate(utcValue, undefined, locale)}
    </span>
  );

  return (
    <FormControl
      data-testid={getTestId("field", name)}
      isInvalid={!!error}
      isRequired={isRequired}
    >
      {label && inlineField.showLabel && (
        <FormLabel
          htmlFor={fieldId}
          isOptional={isRequired ? false : (fieldIsOptional ?? false)}
        >
          <LabelWithHelp termId={termId}>{label}</LabelWithHelp>
        </FormLabel>
      )}
      <input type="hidden" name={name} value={utcValue} />
      <DatePickerBase
        value={date}
        isDisabled={isDisabled}
        minValue={minValue ?? defaultMinValue}
        maxValue={maxValue ?? defaultMaxValue}
        onChange={handleChange as any}
        inline={inline ? DatePickerPreview : undefined}
        inlinePlaceholder={inlineField.placeholder}
        helperText={inline ? helperText : undefined}
        label={label}
      />
      {error ? (
        <FormErrorMessage>{error}</FormErrorMessage>
      ) : (
        !inline && helperText && <FormHelperText>{helperText}</FormHelperText>
      )}
    </FormControl>
  );
};

export default DatePicker;
