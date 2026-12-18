// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { noTryCatchInOperation } from "./no-try-catch-in-operation";

describe("noTryCatchInOperation", () => {
  const scan = (src: string) =>
    noTryCatchInOperation.scan("apps/erp/app/modules/x/x.server.ts", src);

  it("no-try-catch-in-operation flags a try block and a promise's .catch()", () => {
    expect(
      scan(
        `  try {\n    await save();\n  } catch (error) {\n    return failed(error);\n  }`
      )
    ).toHaveLength(1);
    expect(
      scan(`  await notify().catch((error) => logger.error("x", { error }));`)
    ).toHaveLength(1);
  });

  it("accepts a failure read with Result.tryPromise", () => {
    expect(
      scan(
        `  const saved = await Result.tryPromise({ try: () => save(), catch: (error) => error });\n  if (saved.isErr()) return failed(saved.error);`
      )
    ).toHaveLength(0);
  });
});
