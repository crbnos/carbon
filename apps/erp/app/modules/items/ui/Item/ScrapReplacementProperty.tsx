// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useLingui } from "@lingui/react/macro";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { Boolean } from "~/components/Form";

type ScrapReplacementPropertyProps = {
  itemId?: string;
  // Undefined while the route has no item row: renders nothing.
  operatorPicksScrapReplacement?: boolean;
  onChange: (value: "on" | "off") => void;
  isReadOnly?: boolean;
};

/**
 * Whether an operator who scraps the item may take its replacement from the
 * shelf, for line-side stock such as kanban parts. Off, the water spider
 * brings it. Shared by every item type's Properties panel.
 */
export function ScrapReplacementProperty({
  itemId,
  operatorPicksScrapReplacement,
  onChange,
  isReadOnly
}: ScrapReplacementPropertyProps) {
  const { t } = useLingui();
  if (operatorPicksScrapReplacement === undefined) return null;

  return (
    <ValidatedForm
      key={itemId}
      defaultValues={{ operatorPicksScrapReplacement }}
      validator={z.object({ operatorPicksScrapReplacement: zfd.checkbox() })}
      className="w-full"
      isReadOnly={isReadOnly}
    >
      <Boolean
        label={t`Operator Gets Scrap Replacement`}
        name="operatorPicksScrapReplacement"
        variant="small"
        description={t`On scrap, the operator may take the replacement from the shelf`}
        onChange={(value) => onChange(value ? "on" : "off")}
      />
    </ValidatedForm>
  );
}
