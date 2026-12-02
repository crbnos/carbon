// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import type { Violation } from "@carbon/utils/rules";
import { useMemo } from "react";
import { LuOctagonAlert, LuTriangleAlert } from "react-icons/lu";

type RuleNameMap = Record<string, string>;

type RuleViolationModalProps = {
  open: boolean;
  violations: Violation[];
  ruleNames?: RuleNameMap;
  onCancel: () => void;
  onAcknowledge: () => void;
  isSubmitting?: boolean;
};

export default function RuleViolationModal({
  open,
  violations,
  ruleNames,
  onCancel,
  onAcknowledge,
  isSubmitting
}: RuleViolationModalProps) {
  const { errors, warns, hasError, onlyWarns, onlyChecks } = useMemo(() => {
    const errs: Violation[] = [];
    const wrns: Violation[] = [];
    for (const v of violations) {
      (v.severity === "error" ? errs : wrns).push(v);
    }
    return {
      errors: errs,
      warns: wrns,
      hasError: errs.length > 0,
      onlyWarns: errs.length === 0 && wrns.length > 0,
      // Carbon's own checks, no configured rule: not a "rule violation".
      onlyChecks: violations.every((v) => v.builtIn)
    };
  }, [violations]);

  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <ModalOverlay />
      <ModalContent data-testid={getTestId("dialog", "ruleViolation")}>
        <ModalHeader>
          <ModalTitle>
            <span className="flex items-center gap-2">
              {hasError ? (
                <LuOctagonAlert className="text-destructive h-5 w-5" />
              ) : (
                <LuTriangleAlert className="text-amber-500 h-5 w-5" />
              )}
              {onlyChecks ? "Review before continuing" : "Rule Violation"}
            </span>
          </ModalTitle>
        </ModalHeader>

        <ModalBody>
          <div className="flex flex-col gap-4 text-sm">
            {errors.length > 0 && (
              <ViolationGroup
                title="Errors"
                violations={errors}
                ruleNames={ruleNames}
                tone="error"
              />
            )}
            {warns.length > 0 && (
              <ViolationGroup
                title="Warnings"
                violations={warns}
                ruleNames={ruleNames}
                tone="warn"
              />
            )}
          </div>
        </ModalBody>

        <ModalFooter>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant={hasError ? "destructive" : "solid"}
            data-testid={getTestId("action", "submit")}
            onClick={onAcknowledge}
            isDisabled={hasError || isSubmitting}
            isLoading={isSubmitting}
          >
            {onlyWarns ? "Acknowledge & continue" : "Confirm"}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function ViolationGroup({
  title,
  violations,
  ruleNames,
  tone
}: {
  title: string;
  violations: Violation[];
  ruleNames?: RuleNameMap;
  tone: "error" | "warn";
}) {
  const Icon = tone === "error" ? LuOctagonAlert : LuTriangleAlert;
  const colorClass = tone === "error" ? "text-destructive" : "text-amber-500";

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs uppercase tracking-wide font-medium text-muted-foreground">
        {title} · {violations.length}
      </p>
      <ul className="flex flex-col gap-2">
        {violations.map((v, i) => (
          <li
            key={`${v.ruleId}-${i}`}
            className="flex items-start gap-2 border border-border rounded-md px-3 py-2"
          >
            <Icon className={`h-4 w-4 mt-0.5 shrink-0 ${colorClass}`} />
            <div className="flex flex-col">
              <span className="font-medium">
                {ruleNames?.[v.ruleId] ?? v.ruleId}
              </span>
              <span className="text-muted-foreground text-xs">{v.message}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
