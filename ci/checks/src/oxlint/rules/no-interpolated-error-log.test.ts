// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noInterpolatedErrorLog } from "./no-interpolated-error-log";

describe("no-interpolated-error-log", () => {
  it("flags a value interpolated into an error message, on one line or several", () => {
    expect(
      findings(
        noInterpolatedErrorLog,
        `logger.error(\`Failed to upload \${file.name}\`);
log.fatal(
  \`Lost \${id}\`,
  { error }
);
this.logger.error(\`Lost \${id}\`);`
      ).map(({ line }) => line)
    ).toEqual([1, 3, 6]);
  });

  it("accepts placeholders, plain templates, lower levels and other objects", () => {
    expect(
      snippets(
        noInterpolatedErrorLog,
        `logger.error("Failed to upload {fileName}", { fileName });
logger.error(\`Failed to upload\`);
logger.warn(\`Slow \${route}\`);
toast.error(\`Failed to upload \${file.name}\`);`
      )
    ).toEqual([]);
  });
});
