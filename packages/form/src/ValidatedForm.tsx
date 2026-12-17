// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readFormError } from "@carbon/utils/form-error";
import type { BeforeSubmitApi, ValidationResult } from "@rvf/react";
import { FormProvider, useForm } from "@rvf/react";
import type React from "react";
import type { ComponentProps, FormEvent } from "react";
import { startTransition, useEffect, useMemo, useRef, useState } from "react";
import type {
  FetcherWithComponents,
  FormEncType,
  HTMLFormMethod
} from "react-router";
import {
  type Form as ReactRouterForm,
  useActionData,
  useFormAction,
  useNavigation,
  useSubmit
} from "react-router";
import * as R from "remeda";
import type { z } from "zod";
import {
  type AdditionalValidateFunction,
  AdditionalValidatorsContext
} from "./internal/AdditionalValidators";
import { FORM_ID_FIELD } from "./internal/constants";
import type { InternalFormContextValue } from "./internal/formContext";
import { InternalFormContext } from "./internal/formContext";
import { FormErrorAlert } from "./internal/FormErrorAlert";
import { useRegisterFormScope } from "./internal/formRegistry";
import { FormStateContext } from "./internal/formStateContext";
import { isProgrammaticSubmit } from "./internal/logic/requestSubmit";
import type { MultiValueMap } from "./internal/MultiValueMap";
import { useMultiValueMap } from "./internal/MultiValueMap";
import { mergeRefs, useDeepEqualsMemo } from "./internal/util";
import type { FieldErrors, GenericObject } from "./validation/types";
import { validator as zodValidator } from "./zod";

type DeepPartial<T> = T extends object
  ? {
      [P in keyof T]?: DeepPartial<T[P]>;
    }
  : T;

type SubactionData<
  DataType,
  Subaction extends string | undefined
> = DataType & { subaction: Subaction };

// Not all validation libraries support encoding a literal value in the schema type (e.g. yup).
// This condition here allows us to provide strictness for users who are using a validation library that does support it,
// but also allows us to support users who are using a validation library that doesn't support it.
type DataForSubaction<
  DataType,
  Subaction extends string | undefined
> = Subaction extends string // Not all validation libraries support encoding a literal value in the schema type.
  ? SubactionData<DataType, Subaction> extends undefined
    ? DataType
    : SubactionData<DataType, Subaction>
  : DataType;

export type FormProps<DataType, Subaction extends string | undefined> = {
  /**
   * A `Validator` object that describes how to validate the form.
   */
  validator: z.Schema<DataType> | z.ZodObject<any> | z.ZodPipe<any, any>;
  /**
   * A submit callback that gets called when the form is submitted
   * after all validations have been run.
   */
  onSubmit?: (
    data: DataForSubaction<DataType, Subaction>,
    event: React.FormEvent<HTMLFormElement>
  ) => void | Promise<void>;

  /**
   * A callback that fires after the promise returned by fetcher completes.
   * As the default useFetcher doesn't support promises - we have a custom useAsyncFetcher hook.
   */
  onAfterSubmit?: () => void | Promise<void>;
  /**
   * Allows you to provide a `fetcher` from React Router's `useFetcher` hook.
   * The form will use the fetcher for loading states, action data, etc
   * instead of the default form action.
   */
  fetcher?: FetcherWithComponents<any>;
  /**
   * Accepts an object of default values for the form
   * that will automatically be propagated to the form fields via `useField`.
   */
  defaultValues?: DeepPartial<DataForSubaction<DataType, Subaction>>;
  /**
   * A ref to the form element.
   */
  formRef?: React.RefObject<HTMLFormElement>;
  /**
   * An optional sub-action to use for the form.
   * Setting a value here will cause the form to be submitted with an extra `subaction` value.
   * This can be useful when there are multiple forms on the screen handled by the same action.
   */
  subaction?: Subaction;
  /**
   * Prefixes each field's element id. Give one to a form that can render
   * beside another form with the same field names, so each label names its own input.
   */
  fieldIdPrefix?: string;
  /**
   * Reset the form to the default values after the form has been successfully submitted.
   * This is useful if you want to submit the same form multiple times,
   * and don't redirect in-between submissions.
   */
  resetAfterSubmit?: boolean;
  /**
   * Normally, the first invalid input will be focused when the validation fails on form submit.
   * Set this to `false` to disable this behavior.
   */
  disableFocusOnError?: boolean;
  /**
   * When true, all nested form fields will be disabled,
   * ignoring their individual `isDisabled` props.
   */
  isDisabled?: boolean;
  /**
   * When true, all nested form fields will be read-only,
   * ignoring their individual `isReadOnly` props.
   */
  isReadOnly?: boolean;
} & Omit<ComponentProps<typeof ReactRouterForm>, "onSubmit">;

function nonNull<T>(value: T | null | undefined): value is T {
  return value !== null;
}

const scrollIntoView = (element?: HTMLElement) => {
  if (!element) {
    return;
  }

  // try the container route first as scrollIntoView sometimes have side effects by moving the wrong container
  const container = element.closest(".overflow-hidden > .h-full");
  if (container) {
    container.scrollTo({ top: element.offsetTop, behavior: "smooth" });
  } else {
    element.scrollIntoView({ behavior: "smooth", block: "center" });
  }
};

const focusFirstInvalidInput = (
  fieldErrors: FieldErrors,
  customFocusHandlers: MultiValueMap<string, () => void>,
  formElement: HTMLFormElement | null
) => {
  if (!formElement) return;
  const namesInOrder = [...formElement.elements]
    .map((el) => {
      const input = el instanceof RadioNodeList ? el[0] : el;
      if (input instanceof HTMLElement && "name" in input)
        return (input as any).name;
      return null;
    })
    .filter(nonNull)
    .filter((name) => name in fieldErrors);
  const uniqueNamesInOrder = R.uniq(namesInOrder);

  for (const fieldName of uniqueNamesInOrder) {
    if (customFocusHandlers.has(fieldName)) {
      customFocusHandlers.getAll(fieldName).forEach((handler) => {
        handler();
      });
      break;
    }

    const elem = formElement.elements.namedItem(fieldName);
    if (!elem) continue;

    if (elem instanceof RadioNodeList) {
      const selectedRadio =
        [...elem]
          .filter(
            (item): item is HTMLInputElement => item instanceof HTMLInputElement
          )
          .find((item) => item.value === elem.value) ?? elem[0];
      if (selectedRadio && selectedRadio instanceof HTMLInputElement) {
        selectedRadio.focus();
        scrollIntoView(selectedRadio);
        break;
      }
    }

    if (elem instanceof HTMLElement) {
      if (elem instanceof HTMLInputElement && elem.type === "hidden") {
        scrollIntoView(elem.parentElement ?? undefined);
        continue;
      }

      elem.focus();
      scrollIntoView(elem);
      break;
    }
  }
};

type ValidationErrorResponse = {
  fieldErrors: FieldErrors;
  repopulateFields?: { [fieldName: string]: any };
  formId?: string;
};

/**
 * The field errors an action returned for this form. A fetcher's answer is its
 * form's own. A route action's answer may be for another form on the page, which
 * it names by id; most actions name none (`validationError({ fieldErrors })`).
 */
function readValidationErrorResponse(
  id: string | undefined,
  data: unknown,
  isFetcher: boolean
): ValidationErrorResponse | undefined {
  const response = data as Partial<ValidationErrorResponse> | undefined;
  if (!response?.fieldErrors) return undefined;
  if (!isFetcher && response.formId && response.formId !== id) return undefined;
  return response as ValidationErrorResponse;
}

const FORM_METHODS: readonly HTMLFormMethod[] = [
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE"
];
const FORM_ENC_TYPES: readonly FormEncType[] = [
  "application/x-www-form-urlencoded",
  "multipart/form-data",
  "application/json",
  "text/plain"
];
const isOneOf = <T extends string>(
  values: readonly T[],
  value: string | undefined
): value is T => values.some((v) => v === value);

/**
 * Enter in a form that has one text box and no submit button (a property that
 * saves on blur). The browser submits it with no button; the form has nothing
 * to post.
 */
const isImplicitSubmit = (event: FormEvent<HTMLFormElement>) =>
  !(event.nativeEvent as SubmitEvent).submitter &&
  !isProgrammaticSubmit(event.currentTarget);

function formEventProxy<T extends object>(event: T): T {
  let defaultPrevented = false;
  return new Proxy(event, {
    get: (target, prop) => {
      if (prop === "preventDefault") {
        return () => {
          defaultPrevented = true;
        };
      }

      if (prop === "defaultPrevented") {
        return defaultPrevented;
      }

      return target[prop as keyof T];
    }
  }) as T;
}

/**
 * The primary form component of `@carbon/form`. The engine underneath is RVF
 * (`@rvf/react`); this component keeps Carbon's props and behavior, and posts
 * through React Router itself.
 */
export function ValidatedForm<
  DataType extends { [fieldName: string]: any },
  Subaction extends string | undefined
>({
  validator,
  onSubmit,
  onAfterSubmit,
  children,
  fetcher,
  action,
  defaultValues: unMemoizedDefaults,
  formRef: formRefProp,
  onReset,
  subaction,
  fieldIdPrefix,
  resetAfterSubmit = false,
  disableFocusOnError = false,
  isDisabled = false,
  isReadOnly = false,
  method,
  replace,
  id,
  preventScrollReset,
  relative,
  encType,
  navigate,
  fetcherKey,
  state,
  viewTransition,
  reloadDocument,
  discover: _discover,
  ...rest
}: FormProps<DataType, Subaction>) {
  const defaultValues = useDeepEqualsMemo(unMemoizedDefaults);
  const latestDefaults = useRef(defaultValues);
  latestDefaults.current = defaultValues;
  const formRef = useRef<HTMLFormElement>(null);
  const submitEvent = useRef<FormEvent<HTMLFormElement> | null>(null);
  // The values a submit validates. Validating them runs the additional
  // validators too; a field's own validation, even one still running, does not.
  const submittedValues = useRef<unknown>(null);
  const additionalValidators = useRef(
    new Map<string, AdditionalValidateFunction>()
  );
  const customFocusHandlers = useMultiValueMap<string, () => void>();
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const formValidator = useMemo(() => {
    const schemaValidator = zodValidator(validator);
    return {
      validate: async (
        data: GenericObject
      ): Promise<ValidationResult<DataType>> => {
        const result = (await schemaValidator.validate(
          data
        )) as ValidationResult<DataType>;
        if (data !== submittedValues.current) return result;

        const formData = formRef.current
          ? new FormData(formRef.current)
          : new FormData();
        const additionalErrors: FieldErrors = {};
        additionalValidators.current.forEach((validate) => {
          for (const [key, value] of Object.entries(validate(formData))) {
            if (value !== undefined) additionalErrors[key] = value;
          }
        });
        if (Object.keys(additionalErrors).length === 0) return result;

        return {
          data: undefined,
          submittedData: result.submittedData,
          formId: result.formId,
          error: {
            formId: result.formId,
            fieldErrors: { ...result.error?.fieldErrors, ...additionalErrors }
          }
        };
      }
    };
  }, [validator]);

  const focusErrors = (fieldErrors: FieldErrors) => {
    if (disableFocusOnError) return;
    focusFirstInvalidInput(fieldErrors, customFocusHandlers(), formRef.current);
  };

  const actionData = useActionData();
  const serverResponse = readValidationErrorResponse(
    id,
    fetcher ? fetcher.data : actionData,
    fetcher !== undefined
  );

  // A post resolves when the router settles, and rejects when the action
  // answered with field errors. RVF ends the submission on either. The router
  // renders its states in transitions, so React may never render the busy one:
  // the submit's own promise then says it is over, once its answer is rendered.
  const submitWithRouter = useSubmit();
  const navigation = useNavigation();
  const isRouterBusy = fetcher
    ? fetcher.state === "submitting"
    : navigation.state !== "idle";
  const pendingPost = useRef<{
    resolve: () => void;
    reject: () => void;
    /** The busy state was rendered, or the submit's promise settled. */
    started: boolean;
  } | null>(null);
  const [, renderAnswer] = useState(0);
  useEffect(() => {
    const pending = pendingPost.current;
    if (!pending) return;
    if (isRouterBusy) {
      pending.started = true;
      return;
    }
    if (!pending.started) return;
    pendingPost.current = null;
    if (serverResponse) pending.reject();
    else pending.resolve();
  });

  const post = (
    _data: unknown,
    formData: FormData,
    submitter: { formMethod?: string; formEnctype?: string } = {}
  ) =>
    new Promise<void>((resolve, reject) => {
      const pending = { resolve, reject, started: false };
      pendingPost.current = pending;
      if (id) formData.set(FORM_ID_FIELD, id);
      const options = {
        method: isOneOf(FORM_METHODS, submitter.formMethod)
          ? submitter.formMethod
          : method,
        encType: isOneOf(FORM_ENC_TYPES, submitter.formEnctype)
          ? submitter.formEnctype
          : encType,
        action,
        replace,
        preventScrollReset,
        relative,
        navigate,
        fetcherKey,
        state,
        viewTransition
      };
      const answered = fetcher
        ? fetcher.submit(formData, options)
        : submitWithRouter(formData, options);
      void Promise.resolve(answered).finally(() => {
        // In a transition, after the router's own: both render together.
        pending.started = true;
        startTransition(() => renderAnswer((n) => n + 1));
      });
    });

  // One object, so RVF writes its options to the store only when they change.
  const otherFormProps = useMemo(
    () => ({ method, encType }),
    [method, encType]
  );

  const form = useForm({
    validator: formValidator,
    defaultValues: serverResponse?.repopulateFields ?? defaultValues ?? {},
    serverValidationErrors: serverResponse?.fieldErrors,
    handleSubmit: post,
    otherFormProps,
    action,
    id,
    reloadDocument,
    // Carbon focuses invalid fields itself: it knows custom focus handlers
    // and the scroll container of a drawer.
    disableFocusOnError: true,
    validationBehaviorConfig: {
      initial: "onBlur",
      whenTouched: "onChange",
      whenSubmitted: "onChange"
    },
    onBeforeSubmit: async (api: BeforeSubmitApi<any, any>) => {
      submittedValues.current = api.unvalidatedData;
      const data = await api.getValidatedData();
      if (onSubmit) {
        const event = formEventProxy(
          submitEvent.current ?? ({} as FormEvent<HTMLFormElement>)
        );
        await onSubmit(data, event);
        if (event.defaultPrevented) api.cancelSubmit();
      }
      setHasSubmitted(true);
    },
    onInvalidSubmit: (): void =>
      focusErrors(form.transient.formState.fieldErrors),
    onSubmitSuccess: async () => {
      // Saved: nothing is unsaved any more.
      store.getState().setAllDirty({});
      store.getState().setAllTouched({});
      await onAfterSubmit?.();
    },
    // The router rejects with no reason when the action answers with field
    // errors. That still ends the submission, as it always did. Anything else
    // was thrown by a handler: RVF caught it, so it is raised again here.
    onSubmitFailure: async (error: unknown) => {
      if (error === undefined) await onAfterSubmit?.();
      else void Promise.reject(error);
    }
  });
  const { store } = form.scope().__store__;

  // Not RVF's own option, which resets before it marks the form submitted: the
  // emptied form would show an error in every required field on the next key.
  const { submitStatus } = form.formState;
  useEffect(() => {
    if (resetAfterSubmit && submitStatus === "success")
      formRef.current?.reset();
  }, [resetAfterSubmit, submitStatus]);

  useRegisterFormScope(id, form.scope(), form);

  const responseData = fetcher
    ? fetcher.data
    : hasSubmitted
      ? actionData
      : null;
  const formError = readFormError(responseData);
  const serverFieldErrors = serverResponse?.fieldErrors;
  useEffect(() => {
    if (serverFieldErrors) focusErrors(serverFieldErrors);
    // oxlint-disable-next-line react/exhaustive-deps -- focus once per new set of server errors
  }, [serverFieldErrors]);

  const contextValue = useMemo<InternalFormContextValue>(
    () => ({
      formId: form.formOptions.formId,
      action,
      subaction,
      fieldIdPrefix,
      defaultValuesProp: defaultValues,
      fetcher,
      validatorSchema: validator,
      registerReceiveFocus: (fieldName, handler) => {
        customFocusHandlers().add(fieldName, handler);
        return () => customFocusHandlers().remove(fieldName, handler);
      }
    }),
    [
      action,
      customFocusHandlers,
      defaultValues,
      fetcher,
      fieldIdPrefix,
      form.formOptions.formId,
      subaction,
      validator
    ]
  );
  const formStateValue = useMemo(
    () => ({ isDisabled, isReadOnly }),
    [isDisabled, isReadOnly]
  );
  const additionalValidatorsContextValue = useMemo(
    () => ({
      register: (key: string, fn: AdditionalValidateFunction) => {
        additionalValidators.current.set(key, fn);
      },
      unregister: (key: string) => {
        additionalValidators.current.delete(key);
      }
    }),
    []
  );

  // Where the browser itself posts a save made before the page is interactive.
  const formAction = useFormAction(action, { relative });
  const formProps = form.getFormProps({
    ref: mergeRefs([formRef, formRefProp]),
    onSubmit: (event) => {
      // A submit already in flight owns this form. The server action of
      // the first one runs to completion even if the browser aborts it,
      // so a second post is a second set of side effects.
      if (form.transient.formState.isSubmitting || isImplicitSubmit(event)) {
        event.preventDefault();
        return;
      }
      submitEvent.current = event;
    },
    onReset: (event) => {
      onReset?.(event);
      if (event.defaultPrevented) return;
      // To the defaults as they are now: the store keeps the first ones.
      store.getState().reset(latestDefaults.current ?? {});
    }
  });

  return (
    <FormProvider scope={form.scope()}>
      <form
        {...formProps}
        action={formAction}
        onSubmit={(event) => {
          // React bubbles the submit of a form in a portal inside this one.
          if (event.target === event.currentTarget) formProps.onSubmit(event);
        }}
        // Busy while this form's own post runs. End-to-end tests wait on it.
        aria-busy={form.formState.isSubmitting || undefined}
        {...rest}
      >
        <AdditionalValidatorsContext.Provider
          value={additionalValidatorsContextValue}
        >
          <InternalFormContext.Provider value={contextValue}>
            <FormStateContext.Provider value={formStateValue}>
              {form.renderFormIdInput()}
              {subaction && (
                <input type="hidden" value={subaction} name="subaction" />
              )}
              {formError && <FormErrorAlert error={formError} />}
              {children}
            </FormStateContext.Provider>
          </InternalFormContext.Provider>
        </AdditionalValidatorsContext.Provider>
      </form>
    </FormProvider>
  );
}
