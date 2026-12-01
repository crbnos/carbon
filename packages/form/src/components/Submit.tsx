// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ButtonProps } from "@carbon/react";
import {
  Button,
  isEditableTarget,
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  SHORTCUTS,
  useReportUnsavedChanges
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans } from "@lingui/react/macro";
import type { FormScope } from "@rvf/react";
import {
  useFormScopeOrContext,
  useFormContext as useRvfFormContext
} from "@rvf/react";
import {
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState
} from "react";
import { useBlocker, useNavigation } from "react-router";
import { InternalFormContext } from "../internal/formContext";
import { useFormScopeById } from "../internal/formRegistry";
import { useFormStateContext } from "../internal/formStateContext";
import {
  isSubmitShortcutOwner,
  registerSubmitShortcut,
  shouldSubmitOnShortcut,
  submitShortcutCount,
  unregisterSubmitShortcut
} from "../internal/submitShortcutRegistry";

type SubmitProps = Omit<ButtonProps, "shortcut"> & {
  formId?: string;
  withBlocker?: boolean;
  /**
   * Save shortcut — defaults to the shared ⌘/Ctrl+Enter binding, which fires
   * while typing in a field. `false` opts this Submit out entirely.
   */
  shortcut?: ButtonProps["shortcut"] | false;
};

export function DefaultDisabledSubmit({
  children,
  formId,
  isDisabled
}: {
  children: React.ReactNode;
  formId: string;
  isDisabled: boolean;
}) {
  const isDirty = useRvfFormContext().formState.isDirty;
  return (
    <Submit formId={formId} isDisabled={!isDirty || isDisabled}>
      {children}
    </Submit>
  );
}

export const Submit = forwardRef<HTMLButtonElement, SubmitProps>(
  (props, ref) => {
    const isInsideForm = useContext(InternalFormContext) !== null;
    const scopeById = useFormScopeById(props.formId);
    if (isInsideForm || scopeById)
      return <FormSubmit {...props} scope={scopeById} ref={ref} />;
    // The form this Submit names has not mounted yet.
    return (
      <SubmitButton {...props} isSubmitting={false} isDirty={false} ref={ref} />
    );
  }
);
Submit.displayName = "Submit";

/** A Submit with the state of its form: the one around it, or `scope`. */
const FormSubmit = forwardRef<
  HTMLButtonElement,
  SubmitProps & { scope?: FormScope<unknown> }
>(({ scope, ...props }, ref) => {
  const { isSubmitting, isDirty } = useFormScopeOrContext(scope).formState;
  return (
    <SubmitButton
      {...props}
      isSubmitting={isSubmitting}
      isDirty={isDirty}
      ref={ref}
    />
  );
});
FormSubmit.displayName = "FormSubmit";

const SubmitButton = forwardRef<
  HTMLButtonElement,
  SubmitProps & { isSubmitting: boolean; isDirty: boolean }
>(
  (
    {
      formId,
      children,
      isDisabled: isDisabledProp,
      withBlocker = true,
      shortcut = SHORTCUTS.save,
      isSubmitting,
      isDirty,
      ...props
    },
    ref
  ) => {
    const formStateCtx = useFormStateContext();
    const isDisabled =
      formStateCtx.isDisabled || formStateCtx.isReadOnly || isDisabledProp;
    const transition = useNavigation();
    const isIdle = transition.state === "idle";

    const innerRef = useRef<HTMLButtonElement | null>(null);
    const setRefs = useCallback(
      (node: HTMLButtonElement | null) => {
        innerRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      },
      [ref]
    );

    // The guard's sole-Submit fallback needs to know how many Submits are
    // active on screen; a mounted-but-invisible Submit still counts, which
    // fails safe (count > 1 → no-op).
    const shortcutActive =
      shortcut !== false && !(isDisabled || isSubmitting || !isIdle);
    const shortcutId = useRef<symbol | null>(null);
    if (shortcutId.current === null) {
      shortcutId.current = Symbol("submit-shortcut");
    }
    useEffect(() => {
      if (!shortcutActive) return;
      const id = shortcutId.current;
      if (!id) return;
      registerSubmitShortcut(id, innerRef.current?.form ?? null);
      return () => unregisterSubmitShortcut(id);
    }, [shortcutActive]);

    // Focus-aware guard: submit the form being edited; never steal keys from
    // other editable surfaces (lesson .ai/lessons.md:373); on body-focus fire
    // only when this is the sole active Submit — ambiguity means no-op.
    const shortcutGuard = useCallback((_event: KeyboardEvent) => {
      const el = innerRef.current;
      if (!el) return false;
      const active = document.activeElement;
      const activeForm =
        active instanceof HTMLElement ? active.closest("form") : null;
      return shouldSubmitOnShortcut({
        ownForm: el.form,
        activeForm,
        activeIsEditable: isEditableTarget(active),
        activeSubmitCount: submitShortcutCount(),
        ownsForm: shortcutId.current
          ? isSubmitShortcutOwner(shortcutId.current, el.form)
          : false
      });
    }, []);

    // The form's own save is not "leaving with unsaved changes": a form
    // whose action posts to a DIFFERENT route (e.g. the Add Company modal
    // on /x posting to /x/settings/company/new) submits via a cross-pathname
    // navigation, which this blocker would otherwise intercept — blocking
    // the save itself behind the Unsaved-changes dialog.
    const hasUnsavedChanges = withBlocker && isDirty && !isSubmitting;
    useReportUnsavedChanges(hasUnsavedChanges);
    const blocker = useBlocker(
      ({ currentLocation, nextLocation }) =>
        hasUnsavedChanges && currentLocation.pathname !== nextLocation.pathname
    );

    const [wasBlocked, setWasBlocked] = useState(false);
    if (blocker.state === "blocked" && !wasBlocked) setWasBlocked(true);

    return (
      <>
        <Button
          ref={setRefs}
          form={formId}
          type="submit"
          disabled={isDisabled || isSubmitting}
          isLoading={isSubmitting}
          isDisabled={isDisabled || isSubmitting || !isIdle}
          shortcut={shortcut === false ? undefined : shortcut}
          shortcutGuard={shortcutGuard}
          data-testid={getTestId("action", "submit")}
          {...props}
        >
          {children}
        </Button>
        {/* Mounted from the first block on: a Submit carries no closed
            dialog until it blocks, and the prompt can still animate closed. */}
        {wasBlocked && (
          <Modal
            open={blocker.state === "blocked"}
            onOpenChange={(open) => !open && blocker.reset?.()}
          >
            <ModalContent>
              <ModalHeader>
                <ModalTitle>
                  <Trans>Unsaved changes</Trans>
                </ModalTitle>
                <ModalDescription>
                  <Trans>Are you sure you want to leave this page?</Trans>
                </ModalDescription>
              </ModalHeader>
              <ModalFooter>
                <Button variant="secondary" onClick={() => blocker.reset?.()}>
                  <Trans>Stay on this page</Trans>
                </Button>
                <Button onClick={() => blocker.proceed?.()}>
                  <Trans>Leave this page</Trans>
                </Button>
              </ModalFooter>
            </ModalContent>
          </Modal>
        )}
      </>
    );
  }
);
SubmitButton.displayName = "SubmitButton";
export default Submit;
