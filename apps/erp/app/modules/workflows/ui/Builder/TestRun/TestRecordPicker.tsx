// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";
import type { RecordPickerProps } from "~/modules/workflows/ui/Builder/fields/recordPickers";
import { RECORD_PICKERS } from "~/modules/workflows/ui/Builder/fields/recordPickers";
import { SearchRecordPicker } from "~/modules/workflows/ui/Builder/fields/SearchRecordPicker";

type TestRecordPickerProps = RecordPickerProps & {
  workflowId: string;
  entity: string;
};

/** The fallback picker for the entities with no store-backed selector. */
export function TestRecordPicker(props: TestRecordPickerProps) {
  const { t } = useLingui();
  return <SearchRecordPicker {...props} aria-label={t`Test record`} />;
}

/** The seven entities with a real selector keep it; the rest get the generic one. */
export function RecordPickerFor(props: TestRecordPickerProps) {
  const Existing = RECORD_PICKERS[props.entity];
  return Existing ? <Existing {...props} /> : <TestRecordPicker {...props} />;
}
