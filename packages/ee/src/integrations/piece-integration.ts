// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { z } from "zod";
import { defineIntegration } from "../fns";
import type { IntegrationConfig } from "../types";
import { startIntegrationConnect } from "./connect";
import { pieceLogo } from "./piece-logo";
import type { ConnectionPiece } from "./pieces";

/** What a piece card says about itself. Everything else is the same for every
 * piece, so it is written once below. */
type PieceCard = Pick<
  IntegrationConfig,
  "name" | "category" | "active" | "shortDescription" | "description"
> & {
  /** How the piece signs in — the allowlist row's `oauth` or `credential`.
   * `credential` pieces have no consent screen: Install opens the card's
   * Accounts tab with the credential form open. Default `oauth`. */
  signIn?: "oauth" | "credential";
};

/**
 * A workflow piece as an ORDINARY integration card. Its `id` IS the piece name,
 * which is what lets the connect route, the uninstall hook and the workflow
 * catalog all address it as one thing. No settings form and no Submit: Install
 * opens the piece's consent popup through the connect route, and the card's
 * Accounts tab manages however many accounts the company connects.
 */
export function definePieceIntegration<const P extends ConnectionPiece>(
  piece: P,
  { signIn = "oauth", ...card }: PieceCard
) {
  return defineIntegration({
    ...card,
    id: piece,
    logo: pieceLogo(piece),
    images: [],
    settings: [],
    schema: z.object({}),
    onClientInstall:
      signIn === "credential"
        ? () => {
            // The ERP's integration drawer (`path.to.integrationAccounts`) with
            // `connect=1`, which opens the credential form. ee cannot import the
            // ERP's path helper, so the path is written here.
            window.location.assign(
              `/x/settings/integrations/${piece}?tab=connections&connect=1`
            );
          }
        : () =>
            startIntegrationConnect(
              `/api/integrations/connections/${piece}/connect`
            )
  });
}
