// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

const submitting = new WeakSet<HTMLFormElement>();

/** Submits a form from code, with no button, as a click on one would. */
export function requestSubmit(form: HTMLFormElement) {
  submitting.add(form);
  // Dispatches the submit event before it returns.
  form.requestSubmit();
  submitting.delete(form);
}

/** Whether the form's submit event, being handled now, came from `requestSubmit`. */
export const isProgrammaticSubmit = (form: HTMLFormElement) =>
  submitting.has(form);
