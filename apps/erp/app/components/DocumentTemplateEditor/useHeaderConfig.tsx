// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  BUILT_IN_SECTION_IDS,
  type HeaderOptions
} from "@carbon/documents/template";
import { useCallback } from "react";
import { useEditorData, useEditorStore } from "./context";

/** Synthetic selection id for the header's Logo child node in the block tree. */
export const HEADER_LOGO_ID = "__header_logo__";

/**
 * Read + edit the document header's layout config (logo + which fields show).
 * The config is live editor state (see the store's `headerConfig`); it persists
 * with the rest of the template on Save, so edits show in the preview instantly
 * and mark the template dirty. `section` resolves the referenced header section
 * (for its name / existence check).
 */
export function useHeaderConfig() {
  const { sections } = useEditorData();
  const headerSectionId = useEditorStore(
    (s) => s.headerSectionId ?? BUILT_IN_SECTION_IDS.header
  );
  const section = sections.find((x) => x.id === headerSectionId);
  const config = useEditorStore((s) => s.headerConfig);
  const setHeaderConfig = useEditorStore((s) => s.setHeaderConfig);

  const patch = useCallback(
    (partial: Partial<HeaderOptions>) => setHeaderConfig(partial),
    [setHeaderConfig]
  );

  return { section, config, patch };
}
