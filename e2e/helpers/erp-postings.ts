// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { verifyInternalCall } from "@carbon/api/internal-call";
import { vi } from "vitest";

export type SentPosting = {
  name: string;
  input: Record<string, unknown>;
  /** The signed caller; null when the signature does not verify. */
  caller: ReturnType<typeof verifyInternalCall>;
};

/**
 * Answers every posting MES sends to the ERP with a success, and keeps what
 * was sent for `sentFor`. Every other request goes out. It stubs the global
 * `fetch`: call it in `beforeAll` and `vi.unstubAllGlobals` in `afterAll`.
 */
export function interceptErpPostings() {
  const path = "/api/internal/postings/";
  const network = globalThis.fetch;
  const sent: SentPosting[] = [];
  vi.stubGlobal("fetch", (async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input)
    );
    if (!pathname.startsWith(path)) return network(input, init);
    const name = pathname.slice(path.length);
    const body = String(init?.body);
    sent.push({
      name,
      input: JSON.parse(body),
      // The vitest config's SESSION_SECRET.
      caller: verifyInternalCall("test", name, new Headers(init?.headers), body)
    });
    return Response.json({ data: { success: true }, error: null });
  }) satisfies typeof fetch);
  return {
    /** What MES asked the ERP to post for the company, in order. */
    sentFor: (companyId: string) =>
      sent.filter((posting) => posting.caller?.companyId === companyId)
  };
}
