// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useControlField } from "@carbon/form";
import { ChoiceSelect } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { LuDatabaseBackup, LuFiles } from "react-icons/lu";
import { DEFAULT_INCLUDE_STORAGE } from "~/modules/settings/settings.models";

/** What to bundle in a backup. Compact trigger; the trade-off shows on open. */
export function IncludeStorageChoice() {
  const { t } = useLingui();
  const [value, setValue] = useControlField<"none" | "all">("includeStorage");
  const current = value ?? DEFAULT_INCLUDE_STORAGE.export;
  return (
    <>
      <ChoiceSelect<"none" | "all">
        aria-label={t`Include in backup`}
        value={current}
        onChange={setValue}
        options={[
          {
            value: "none",
            title: "Data only",
            description:
              "Customers, items, orders and every record. Smaller and faster.",
            icon: <LuDatabaseBackup />
          },
          {
            value: "all",
            title: "Data + files",
            description:
              "Also bundles uploaded files — 3D models, documents and images.",
            icon: <LuFiles />
          }
        ]}
      />
      <input type="hidden" name="includeStorage" value={current} />
    </>
  );
}

/**
 * What to pull in on a restore. Data always loads; files are optional (and only
 * present if the backup bundled them). A revert always restores files from the
 * snapshot regardless, so the company never ends up missing its own files.
 */
export function RestoreIncludeChoice() {
  const { t } = useLingui();
  const [value, setValue] = useControlField<"none" | "all">("includeStorage");
  const current = value ?? DEFAULT_INCLUDE_STORAGE.restore;
  return (
    <>
      <ChoiceSelect<"none" | "all">
        aria-label={t`Include in restore`}
        value={current}
        onChange={setValue}
        options={[
          {
            value: "all",
            title: "Data + files",
            description:
              "Records plus any uploaded files in the backup — 3D models, documents, images.",
            icon: <LuFiles />
          },
          {
            value: "none",
            title: "Data only",
            description:
              "Just the records. Skips bundled files — faster, and leaves current files in place.",
            icon: <LuDatabaseBackup />
          }
        ]}
      />
      <input type="hidden" name="includeStorage" value={current} />
    </>
  );
}
