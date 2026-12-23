// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import {
  FormControl,
  FormErrorMessage,
  FormLabel,
  LabelWithHelp,
  RadioGroup,
  RadioGroupItem
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { useId } from "react";
import { useField, useFieldId } from "../hooks";
import { useFormStateContext } from "../internal/formStateContext";

type RadiosProps = {
  name: string;
  label?: string;
  termId?: TermId;
  options: { label: string; value: string }[];
  orientation?: "horizontal" | "vertical";
};

const Radios = ({
  name,
  label,
  termId,
  options,
  orientation = "vertical"
}: RadiosProps) => {
  const fieldId = useFieldId(name);
  const { getInputProps, error, isOptional: fieldIsOptional } = useField(name);
  const formState = useFormStateContext();
  const isDisabled = formState.isDisabled || formState.isReadOnly;
  const id = useId();

  return (
    <FormControl data-testid={getTestId("field", name)} isInvalid={!!error}>
      {label && (
        <FormLabel
          id={`${id}-label`}
          htmlFor={fieldId}
          isOptional={fieldIsOptional ?? false}
        >
          <LabelWithHelp termId={termId}>{label}</LabelWithHelp>
        </FormLabel>
      )}
      <RadioGroup
        {...getInputProps({
          id: fieldId
        })}
        // A label's `for` cannot name a radiogroup (a div): name it by id.
        aria-labelledby={label ? `${id}-label` : undefined}
        name={name}
        orientation={orientation}
        disabled={isDisabled}
      >
        {options.map(({ label, value }) => (
          <div key={value} className="flex items-center space-x-2">
            <RadioGroupItem value={value} id={`${id}:${value}`} />
            <label htmlFor={`${id}:${value}`}>{label}</label>
          </div>
        ))}
      </RadioGroup>
      {error && <FormErrorMessage>{error}</FormErrorMessage>}
    </FormControl>
  );
};

export default Radios;
