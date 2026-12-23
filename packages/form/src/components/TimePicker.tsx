// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import {
  FormControl,
  FormErrorMessage,
  FormLabel,
  LabelWithHelp,
  TimePicker as TimePickerBase
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import type {
  CalendarDateTime,
  Time,
  ZonedDateTime
} from "@internationalized/date";
import { parseTime } from "@internationalized/date";
import { useState } from "react";
import { useField, useFieldId } from "../hooks";
import { useFormStateContext } from "../internal/formStateContext";

type TimePickerProps = {
  name: string;
  label?: string;
  termId?: TermId;
  minValue?: TimeValue;
  maxValue?: TimeValue;
  onChange?: (time: TimeValue) => void;
};
type TimeValue = Time | CalendarDateTime | ZonedDateTime;

const TimePicker = ({ name, label, termId, onChange }: TimePickerProps) => {
  const formState = useFormStateContext();
  const isDisabled = formState.isDisabled || formState.isReadOnly;
  const fieldId = useFieldId(name);
  const {
    error,
    defaultValue,
    validate,
    isOptional: fieldIsOptional
  } = useField(name);
  const [time, setDate] = useState<TimeValue | null>(
    defaultValue ? parseTime(defaultValue) : null
  );

  const handleChange = (time: TimeValue) => {
    setDate(time);
    validate();
    onChange?.(time);
  };

  return (
    <FormControl data-testid={getTestId("field", name)} isInvalid={!!error}>
      {label && (
        <FormLabel htmlFor={fieldId} isOptional={fieldIsOptional ?? false}>
          <LabelWithHelp termId={termId}>{label}</LabelWithHelp>
        </FormLabel>
      )}
      <input type="hidden" name={name} value={time?.toString()} />
      <TimePickerBase
        value={time ?? undefined}
        //@ts-expect-error
        onChange={handleChange}
        isDisabled={isDisabled}
        aria-label={label}
      />
      {error && <FormErrorMessage>{error}</FormErrorMessage>}
    </FormControl>
  );
};

export default TimePicker;
