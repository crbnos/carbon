// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useField, useFieldId } from "@carbon/form";
import {
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { useState } from "react";
import { UserSelect } from "~/components/Selectors";
import type {
  IndividualOrGroup,
  UserSelectProps
} from "~/components/Selectors/UserSelect/types";

export type UserProps = {
  name: string;
  label?: string;
  helperText?: string;
} & UserSelectProps;

const User = ({ name, label, type, helperText, ...props }: UserProps) => {
  const fieldId = useFieldId(name);
  const {
    error,
    defaultValue,
    validate,
    isOptional: fieldIsOptional
  } = useField(name);
  const [selection, setSelection] = useState<string>(defaultValue);

  const handleChange = (items: IndividualOrGroup[]) => {
    if (items.length > 0) {
      const item = items[0];
      setSelection(item.id);
    } else {
      setSelection("");
    }
    validate();
  };

  return (
    <FormControl data-testid={getTestId("field", name)} isInvalid={!!error}>
      {label && (
        <FormLabel htmlFor={fieldId} isOptional={fieldIsOptional}>
          {label}
        </FormLabel>
      )}
      <input type="hidden" name={name} value={selection} />
      <UserSelect
        id={label ? name : undefined}
        {...props}
        type={type}
        usersOnly
        isMulti={false}
        value={selection}
        onChange={handleChange}
      />
      {helperText && <FormHelperText>{helperText}</FormHelperText>}
      {error && <FormErrorMessage>{error}</FormErrorMessage>}
    </FormControl>
  );
};

export default User;
