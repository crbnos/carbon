// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type FormApi,
  useField as useRvfField,
  useFormContext as useRvfFormContext
} from "@rvf/react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useInternalFormContext } from "./internal/formContext";
import { formById } from "./internal/formRegistry";
import type {
  GetInputProps,
  ValidationBehaviorOptions
} from "./internal/getInputProps";
import { createGetInputProps } from "./internal/getInputProps";
import { isFieldOptional } from "./internal/isFieldOptional";

/**
 * Returns whether or not the parent form is currently being submitted.
 * This is different from React Router's `useNavigation()` in that it
 * is aware of what form it's in and when _that_ form is being submitted.
 */
export const useIsSubmitting = () =>
  useRvfFormContext<any>().formState.isSubmitting;

/** Distinguishes a successful submission from a rejected or cancelled one. */
export const useSubmitStatus = () =>
  useRvfFormContext<any>().formState.submitStatus;

/**
 * Returns whether or not the current form is valid.
 */
export const useIsValid = () => useRvfFormContext<any>().formState.isValid;

export type FieldProps = {
  /**
   * The validation error message if there is one.
   */
  error?: string;
  /**
   * Clears the error message.
   */
  clearError: () => void;
  /**
   * Validates the field.
   */
  validate: () => void | Promise<any>;
  /**
   * The default value of the field, if there is one.
   */
  defaultValue?: any;
  /**
   * Whether or not the field has been touched.
   */
  touched: boolean;
  /**
   * Whether this field is optional in the form validator.
   * `undefined` means the optionality could not be determined.
   */
  isOptional?: boolean;
  /**
   * Helper to set the touched state of the field.
   */
  setTouched: (touched: boolean) => void;
  /**
   * Helper to get all the props necessary for a regular input.
   */
  getInputProps: GetInputProps;
};

/**
 * The element id of the field `name`: the name itself, after the form's
 * `fieldIdPrefix` when it has one.
 */
export const useFieldId = (name: string) => {
  const { fieldIdPrefix } = useInternalFormContext("useFieldId");
  return fieldIdPrefix ? `${fieldIdPrefix}${name}` : name;
};

/**
 * Provides the data and helpers necessary to set up a field.
 */
export const useField = (
  name: string,
  options?: {
    /**
     * Allows you to configure a custom function that will be called
     * when the input needs to receive focus due to a validation error.
     * This is useful for custom components that use a hidden input.
     */
    handleReceiveFocus?: () => void;
    /**
     * Allows you to specify when a field gets validated (when using getInputProps)
     */
    validationBehavior?: Partial<ValidationBehaviorOptions>;
  }
): FieldProps => {
  const { handleReceiveFocus, validationBehavior } = options ?? {};
  const { registerReceiveFocus, validatorSchema } =
    useInternalFormContext("useField");
  const field = useRvfField<any>(name);
  const form = useRvfFormContext<any>();

  const error = field.error() ?? undefined;
  const touched = field.touched();
  const defaultValue = field.defaultValue();
  const hasBeenSubmitted = form.formState.hasBeenSubmitted;

  useEffect(() => {
    if (handleReceiveFocus)
      return registerReceiveFocus(name, handleReceiveFocus);
  }, [handleReceiveFocus, name, registerReceiveFocus]);

  const optionality = useMemo(
    () => isFieldOptional(validatorSchema, name),
    [validatorSchema, name]
  );

  return useMemo<FieldProps>(() => {
    const helpers = {
      error,
      clearError: () => field.clearError(),
      validate: () => field.validate(),
      defaultValue,
      touched,
      isOptional: optionality,
      setTouched: (value: boolean) => field.setTouched(value)
    };
    return {
      ...helpers,
      getInputProps: createGetInputProps({
        ...helpers,
        setDirty: (value: boolean) => field.setDirty(value),
        name,
        hasBeenSubmitted,
        validationBehavior
      })
    };
  }, [
    error,
    field,
    defaultValue,
    touched,
    optionality,
    name,
    hasBeenSubmitted,
    validationBehavior
  ]);
};

/**
 * The value of a field that a component controls, and a setter for it.
 * The value starts as the field's default value.
 */
export const useControlField = <T>(name: string) => {
  const form = useLatestForm();
  const value = form.current.value(name) as T;
  const setValue = useCallback(
    (next: T) => writeControlledValue(form.current, name, next),
    [form, name]
  );
  return [value, setValue] as const;
};

/**
 * The surrounding form's API in a ref. RVF returns a new API object whenever
 * the form's state changes, so a callback built on it changes with every
 * write, and an effect keyed on that callback writes again, forever.
 */
function useLatestForm() {
  const form = useRvfFormContext<any>();
  const latest = useRef(form);
  latest.current = form;
  return latest;
}

/** Sets a controlled field, and marks it dirty and touched when it differs from its default. */
function writeControlledValue(form: FormApi<any>, name: string, next: unknown) {
  form.setValue(name, next);
  const changed = next !== form.transient.defaultValue(name);
  form.setDirty(name, changed);
  if (changed) form.setTouched(name, true);
}

/**
 * A field of the form with this `id`, for the component that renders that
 * form and so sits outside it. Not reactive: `get` reads the value at the
 * moment it is called, so a write decides from what is in the field then.
 * Before the form mounts, `get` returns `undefined` and `set` does nothing.
 */
export const useFieldOfForm = <T>(formId: string, name: string) =>
  useMemo(
    () => ({
      get: () => formById(formId)?.transient.value(name) as T | undefined,
      set: (next: T) => {
        const form = formById(formId);
        if (form) writeControlledValue(form, name, next);
      }
    }),
    [formId, name]
  );

/** A setter for any field's value in the surrounding form. */
export const useUpdateControlledField = () => {
  const form = useLatestForm();
  return useCallback(
    (name: string, value: unknown) => form.current.setValue(name, value),
    [form]
  );
};
