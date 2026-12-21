// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expandTwoDigitYear } from "@carbon/utils/date";
import type { DateValue } from "@internationalized/date";
import {
  createCalendar,
  getLocalTimeZone,
  today
} from "@internationalized/date";
import type { AriaDateFieldProps } from "@react-aria/datepicker";
import { useDateField } from "@react-aria/datepicker";
import { useLocale } from "@react-aria/i18n";
import { useDateFieldState } from "@react-stately/datepicker";
import type { FocusEvent } from "react";
import { useRef } from "react";
import { DateSegment } from "./DateSegment";

interface DateFieldProps extends AriaDateFieldProps<DateValue> {
  size?: "sm" | "md" | "lg";
}

const DateField = ({ size, ...props }: DateFieldProps) => {
  const { locale } = useLocale();
  const state = useDateFieldState({
    ...props,
    locale,
    createCalendar
  });

  const ref = useRef<HTMLDivElement>(null);
  // On leaving the field, not the year segment: react-aria confirms the
  // field's display on that blur from the state of the last render, which
  // would put back a year changed on the segment's own blur.
  const onBlur = (event: FocusEvent<Element>) => {
    const year = state.segments.find((segment) => segment.type === "year");
    // Other calendars number years within an era (Reiwa 8 is 2026), so only
    // a Gregorian year is read as an abbreviation.
    if (
      year?.value != null &&
      !year.isPlaceholder &&
      state.calendar.identifier === "gregory"
    ) {
      const expanded = expandTwoDigitYear(
        year.value,
        today(getLocalTimeZone()).year
      );
      if (expanded !== year.value) state.setSegment("year", expanded);
    }
    props.onBlur?.(event);
  };
  const { fieldProps } = useDateField({ ...props, onBlur }, state, ref);

  return (
    <div className="flex items-center" {...fieldProps} ref={ref}>
      {state.segments.map((segment, i) => (
        <DateSegment key={i} segment={segment} state={state} size={size} />
      ))}
    </div>
  );
};

export default DateField;
