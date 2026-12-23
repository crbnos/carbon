// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import { useField, useFieldId } from "@carbon/form";
import {
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  LabelWithHelp
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import type { ReactNode } from "react";
import { useState } from "react";
import { UserSelect } from "~/components/Selectors";
import type {
  IndividualOrGroup,
  UserSelectProps
} from "~/components/Selectors/UserSelect/types";

export type UsersProps = {
  name: string;
  label?: ReactNode;
  termId?: TermId;
  helperText?: string;
  verbose?: boolean; // prepends "user_" or "group_" to the value
} & UserSelectProps;

const Users = ({
  name,
  label,
  termId,
  type,
  helperText,
  verbose = false,
  ...props
}: UsersProps) => {
  const fieldId = useFieldId(name);
  const {
    error,
    defaultValue,
    validate,
    isOptional: fieldIsOptional
  } = useField(name);
  const [selections, setSelections] = useState<string[]>(defaultValue);

  const handleChange = (items: IndividualOrGroup[]) => {
    setSelections(
      verbose
        ? items.map((item) =>
            // Groups load without members, so the object has no `users` key at
            // runtime — discriminate on a field only groups carry.
            "isEmployeeTypeGroup" in item
              ? `group_${item.id}`
              : `user_${item.id}`
          )
        : items.map((item) => item.id)
    );
    validate();
  };

  return (
    <FormControl data-testid={getTestId("field", name)} isInvalid={!!error}>
      {label && (
        <FormLabel htmlFor={fieldId} isOptional={fieldIsOptional}>
          <LabelWithHelp termId={termId}>{label}</LabelWithHelp>
        </FormLabel>
      )}
      {selections.map((selection, index) => (
        <input
          key={`${name}[${index}]`}
          type="hidden"
          name={`${name}[${index}]`}
          value={selection}
        />
      ))}
      <UserSelect
        id={label ? name : undefined}
        {...props}
        type={type}
        isMulti
        value={stripUserGroupPrefix(selections)}
        onChange={handleChange}
      />
      {helperText && <FormHelperText>{helperText}</FormHelperText>}
      {error && <FormErrorMessage>{error}</FormErrorMessage>}
    </FormControl>
  );
};

function stripUserGroupPrefix(items: string[]) {
  return items.map((item) => item.replace(/^(user|group)_/, ""));
}

export default Users;
