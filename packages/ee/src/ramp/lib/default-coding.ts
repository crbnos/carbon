// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Client-bundle safe: the settings schema in `config.tsx` validates with it.
import type { RampCodingWriteSelection } from "./coding";

/** The setting value naming one option of one Ramp field. */
export function encodeRampDefaultCoding(
  selection: RampCodingWriteSelection
): string {
  return JSON.stringify([
    selection.field_external_id,
    selection.field_option_external_id
  ]);
}

/** The option a stored setting value names, or null for a blank or unreadable one. */
export function decodeRampDefaultCoding(
  value: unknown
): RampCodingWriteSelection | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    parsed.some((part) => typeof part !== "string" || part === "")
  ) {
    return null;
  }
  return {
    field_external_id: parsed[0] as string,
    field_option_external_id: parsed[1] as string
  };
}
