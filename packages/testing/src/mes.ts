// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** The MES, in the test's one browser: opening it leaves the ERP's page. */
export interface MesApp {
  /** Opens a MES path: `mes.open("/x/operations")`. */
  open(path: string): Promise<void>;
}
