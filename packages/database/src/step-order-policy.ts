// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Client-safe: the settings form and the timer gate import the policies from
 * here. The SQL CHECK on companySettings."stepOrderPolicy" lists the same values.
 */
export const stepOrderPolicies = ["Off", "Warn", "Block"] as const;
export type StepOrderPolicy = (typeof stepOrderPolicies)[number];

export function asStepOrderPolicy(value: unknown): StepOrderPolicy {
  return stepOrderPolicies.find((policy) => policy === value) ?? "Off";
}
