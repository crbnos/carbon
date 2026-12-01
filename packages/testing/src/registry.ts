// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Every test id in Carbon. The app puts them on elements as `data-testid`
 * and end-to-end tests find elements by them, so both read this one list:
 * rename or remove an entry and the app and the tests stop compiling
 * together.
 *
 * An id's text says what it is on:
 *
 *   field:<name>              a form field's group (see `getFieldProps`)
 *   action:<record>.<verb>    the button or menu item that starts an action
 *   action:submit             the button that goes ahead in a form or dialog
 *   dialog:<record>.<verb>    a modal's or drawer's content
 *   form:<record>             a form, where one screen can show two
 *
 * Keys are `<record>.<name>`. Add one when a test first needs it.
 */
export const TestRegistry = {
  submit: "action:submit",
  "approval.decideDialog": "dialog:approval.decide",
  "job.addOperation": "action:job.add-operation",
  "job.cancel": "action:job.cancel",
  "job.cancelDialog": "dialog:job.cancel",
  "job.complete": "action:job.complete",
  "job.completeDialog": "dialog:job.complete",
  "job.operationForm": "form:job-operation",
  "job.release": "action:job.release",
  "job.releaseDialog": "dialog:job.release",
  "operation.logCompleted": "action:operation.log-completed",
  "operation.pause": "action:operation.pause",
  "operation.quantityDialog": "dialog:operation.quantity",
  "operation.start": "action:operation.start",
  "purchaseOrder.addLine": "action:purchase-order.add-line",
  "purchaseOrder.finalize": "action:purchase-order.finalize",
  "purchaseOrder.finalizeDialog": "dialog:purchase-order.finalize",
  "purchaseOrder.lineForm": "form:purchase-order-line",
  "purchaseOrder.receive": "action:purchase-order.receive",
  "receipt.post": "action:receipt.post",
  "receipt.postDialog": "dialog:receipt.post",
  "ruleViolation.dialog": "dialog:rule-violation",
  "supplier.approve": "action:supplier.approve",
  "supplier.requestApproval": "action:supplier.request-approval"
} as const satisfies Record<
  string,
  `${"action" | "dialog" | "form"}:${string}`
>;

type Registry = typeof TestRegistry;

/** A key of the registry: `"job.release"`, `"submit"`, … */
export type RegistryKey = keyof Registry;

/** The keys whose id starts with this kind. */
type KeyOf<Kind extends string> = {
  [Key in RegistryKey]: Registry[Key] extends `${Kind}:${string}` ? Key : never;
}[RegistryKey];

/** A button or menu item that starts an action: `"job.release"`. */
export type ActionKey = KeyOf<"action">;
/** A dialog or a form, which other elements are found in: `"job.releaseDialog"`. */
export type ScopeKey = KeyOf<"dialog" | "form">;

/** The test id an element carries: `data-testid={getRegistryId("job.release")}`. */
export function getRegistryId<Key extends RegistryKey>(
  key: Key
): (typeof TestRegistry)[Key] {
  return TestRegistry[key];
}

/**
 * The test id of a form field's group: `field:<name>`, where `name` is the
 * field's key in the form's validator.
 */
export function getFieldId(name: string) {
  return `field:${name}` as const;
}

/** The widget a form field is filled with, so a test fills it without guessing. */
export type FieldType =
  | "address"
  | "boolean"
  | "choice"
  | "choice-select"
  | "color"
  | "combobox"
  | "conversion-factor"
  | "date"
  | "datetime"
  | "drill-select"
  | "email-list"
  | "emoji"
  | "hidden"
  | "list"
  | "multiselect"
  | "number"
  | "otp"
  | "radio"
  | "richtext"
  | "select"
  | "text"
  | "time"
  | "user";

/**
 * What a form field's group carries: its test id and its widget.
 * `<FormControl {...getFieldProps(name, "combobox")}>`
 */
export function getFieldProps(name: string, type: FieldType) {
  return { "data-testid": getFieldId(name), "data-field-type": type };
}

/**
 * Set on `<html>` by `AppState` in @carbon/react. `hydrated` is there once the
 * page is hydrated. A test reads whether the app is idle from React Router's
 * own state, and whether a save ended from `aria-busy` (`ui.ts`).
 */
export const appStateAttributes = {
  hydrated: "data-app-hydrated"
} as const;
