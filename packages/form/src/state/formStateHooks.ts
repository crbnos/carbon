// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { FormApi } from "@rvf/react";
import { useFormContext as useRvfFormContext } from "@rvf/react";
import { useMemo } from "react";
import { useInternalFormContext } from "../internal/formContext";
import { requestSubmit } from "../internal/logic/requestSubmit";
import { useDeepEqualsMemo } from "../internal/util";
import type {
  FieldErrors,
  TouchedFields,
  ValidationResult
} from "../validation/types";

export type FormState = {
  fieldErrors: FieldErrors;
  isSubmitting: boolean;
  hasBeenSubmitted: boolean;
  touchedFields: TouchedFields;
  defaultValues: { [fieldName: string]: any };
  action?: string;
  subaction?: string;
  isValid: boolean;
};

/**
 * Returns information about the surrounding form.
 */
export const useFormState = (): FormState => {
  const form = useRvfFormContext<any>();
  const { action, subaction } = useInternalFormContext("useFormState");
  const { isSubmitting, hasBeenSubmitted, touchedFields, isValid } =
    form.formState;
  // RVF builds the errors anew on every read. One object while they are equal,
  // so an effect on them runs when they change, not on every render.
  const fieldErrors = useDeepEqualsMemo(form.formState.fieldErrors);
  const defaultValues = form.defaultValue() as FormState["defaultValues"];

  return useMemo(
    () => ({
      action,
      subaction,
      defaultValues,
      fieldErrors,
      hasBeenSubmitted,
      isSubmitting,
      touchedFields,
      isValid
    }),
    [
      action,
      defaultValues,
      fieldErrors,
      hasBeenSubmitted,
      isSubmitting,
      isValid,
      subaction,
      touchedFields
    ]
  );
};

export type FormHelpers = {
  /**
   * Clear the error of the specified field.
   */
  clearError: (fieldName: string) => void;
  /**
   * Validate the specified field.
   */
  validateField: (fieldName: string) => Promise<string | null>;
  /**
   * Change the touched state of the specified field.
   */
  setTouched: (fieldName: string, touched: boolean) => void;
  /**
   * Validate the whole form and populate any errors.
   */
  validate: () => Promise<ValidationResult<unknown>>;
  /**
   * Clears all errors on the form.
   */
  clearAllErrors: () => void;
  /**
   * Resets the form.
   *
   * _Note_: The equivalent behavior can be achieved by calling formElement.reset()
   * or clicking a button element with `type="reset"`.
   */
  reset: () => void;
  /**
   * Submits the form, running all validations first.
   *
   * _Note_: This is equivalent to clicking a button element with `type="submit"` or calling formElement.submit().
   */
  submit: () => void;
  /**
   * Returns the current form values as FormData
   */
  getValues: () => FormData;
};

// RVF's public API validates the whole form only. Its store validates one
// field and returns the parsed data too; `@rvf/react` uses it the same way.
const storeOf = (form: FormApi<any>) => form.scope().__store__.store.getState();

/**
 * Returns helpers that update the surrounding form's state.
 */
export const useFormHelpers = (): FormHelpers => {
  const form = useRvfFormContext<any>();

  return useMemo<FormHelpers>(
    () => ({
      setTouched: (fieldName, touched) => form.setTouched(fieldName, touched),
      validateField: async (fieldName) => {
        const result = await storeOf(form).validateField(fieldName);
        return result.errors?.[fieldName] ?? null;
      },
      clearError: (fieldName) => form.clearError(fieldName),
      validate: async () => {
        const result = await storeOf(form).validate();
        return (
          result.errors
            ? {
                data: undefined,
                error: { fieldErrors: result.errors },
                submittedData: form.transient.value()
              }
            : {
                data: result.data,
                error: undefined,
                submittedData: result.data
              }
        ) as ValidationResult<unknown>;
      },
      clearAllErrors: () => form.clearError(),
      reset: () => form.resetForm(),
      // Through the form element, so a programmatic submit takes the same
      // path as a click: the double-submit guard, onSubmit and its event.
      submit: () => {
        const element = form.scope().__store__.formRef.current;
        if (element) requestSubmit(element);
      },
      getValues: () => {
        const element = form.scope().__store__.formRef.current;
        return element ? new FormData(element) : new FormData();
      }
    }),
    [form]
  );
};
