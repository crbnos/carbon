// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TermId } from "@carbon/content/glossary";
import { useField, useFieldId } from "@carbon/form";
import type { InputProps } from "@carbon/react";
import {
  Button,
  cn,
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  IconButton,
  Input,
  LabelWithHelp
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { useLingui } from "@lingui/react/macro";
import { forwardRef, useState } from "react";
import { LuToggleLeft, LuToggleRight } from "react-icons/lu";

type SequenceOrCustomIdProps = InputProps & {
  name: string;
  label: string;
  termId?: TermId;
  table: string;
  placeholder?: string;
  isOptional?: boolean;
  helperText?: string;
};

const SequenceOrCustomId = forwardRef<
  HTMLInputElement,
  SequenceOrCustomIdProps
>(
  (
    {
      name,
      label,
      termId,
      table,
      isOptional,
      helperText,
      placeholder: placeholderProp,
      ...rest
    },
    ref
  ) => {
    const { t } = useLingui();
    const placeholder = placeholderProp ?? t`Next Sequence`;
    const fieldId = useFieldId(name);
    const {
      getInputProps,
      error,
      isOptional: fieldIsOptional
    } = useField(name);
    const [isCustom, setIsCustom] = useState(!!getInputProps()?.defaultValue);
    const resolvedIsOptional = isOptional ?? fieldIsOptional ?? false;

    return (
      <FormControl data-testid={getTestId("field", name)} isInvalid={!!error}>
        {label && (
          <FormLabel htmlFor={fieldId} isOptional={resolvedIsOptional}>
            <LabelWithHelp termId={termId}>{label}</LabelWithHelp>
          </FormLabel>
        )}
        <div className="flex flex-grow items-start min-w-0 relative">
          {isCustom ? (
            <Input
              ref={ref}
              {...getInputProps({
                id: fieldId,
                placeholder: t`Custom ${label}`,
                ...rest
              })}
              className="w-full"
            />
          ) : (
            <Button
              size="md"
              variant="outline"
              className="flex-grow bg-transparent text-muted-foreground justify-start pr-4 h-10 w-full hover:scale-100 focus-visible:scale-100 max-md:h-11 max-md:text-base"
            >
              {placeholder}
            </Button>
          )}
          <IconButton
            aria-label={t`Use custom ID`}
            aria-pressed={isCustom}
            className={cn(
              "bg-card absolute right-0 top-0",
              "flex-shrink-0 h-10 w-10 px-3 rounded-l-none before:rounded-l-none border-none -ml-px shadow-button-base",
              "max-md:h-11 max-md:w-11"
            )}
            icon={isCustom ? <LuToggleLeft /> : <LuToggleRight />}
            variant="secondary"
            size="lg"
            onClick={() => setIsCustom(!isCustom)}
          />
        </div>

        {helperText && <FormHelperText>{helperText}</FormHelperText>}
        {error && <FormErrorMessage>{error}</FormErrorMessage>}
      </FormControl>
    );
  }
);

SequenceOrCustomId.displayName = "SequenceOrCustomId";

export default SequenceOrCustomId;
