// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { readInstanceAiConfig } from "./instance";

describe("readInstanceAiConfig", () => {
  it("uses OpenAI and gpt-6-luna when only the key is set", () => {
    expect(readInstanceAiConfig({ AI_API_KEY: "sk-test" })).toEqual({
      creds: { provider: "openai", apiKey: "sk-test" },
      model: { provider: "openai", model: "gpt-6-luna" }
    });
  });

  it("uses the compatible server and AI_MODEL when AI_BASE_URL is set", () => {
    const config = readInstanceAiConfig({
      AI_BASE_URL: "http://localhost:11434/v1",
      AI_MODEL: "llama3.3:70b"
    });
    expect(config?.creds).toMatchObject({
      provider: "compatible",
      baseURL: "http://localhost:11434/v1",
      apiKey: undefined
    });
    expect(config?.model).toEqual({
      provider: "compatible",
      model: "llama3.3:70b"
    });
  });

  it("is null when nothing is set", () => {
    expect(readInstanceAiConfig({})).toBeNull();
    expect(readInstanceAiConfig({ AI_API_KEY: "  " })).toBeNull();
  });

  it("is null when AI_MODEL names a provider the key is not for", () => {
    expect(
      readInstanceAiConfig({
        AI_API_KEY: "sk-test",
        AI_MODEL: "anthropic:claude-sonnet-5-6"
      })
    ).toBeNull();
    expect(
      readInstanceAiConfig({
        AI_BASE_URL: "http://localhost:11434/v1",
        AI_MODEL: "openai:gpt-6-luna"
      })
    ).toBeNull();
  });

  it("is null for a compatible server with no AI_MODEL", () => {
    expect(
      readInstanceAiConfig({ AI_BASE_URL: "http://localhost:11434/v1" })
    ).toBeNull();
  });
});
