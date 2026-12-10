// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { chatRequest } from "./agent.models";

describe("chatRequest", () => {
  it("accepts a new question and defaults the trigger", () => {
    const parsed = chatRequest.parse({
      threadId: "agt_1",
      text: "  what is batching "
    });
    expect(parsed).toMatchObject({
      threadId: "agt_1",
      trigger: "submit-message",
      text: "what is batching"
    });
  });

  it("accepts a retry with no text", () => {
    expect(
      chatRequest.safeParse({
        threadId: "agt_1",
        trigger: "regenerate-message"
      }).success
    ).toBe(true);
  });
});
