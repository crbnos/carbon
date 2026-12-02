// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { imageOf, imageRun } from "./app-image";

describe("imageOf", () => {
  it("names each app's image", () => {
    expect(imageOf("registry.test/carbon/{app}:abc", "mes")).toBe(
      "registry.test/carbon/mes:abc"
    );
  });

  it("refuses a name that is one image for both apps", () => {
    expect(() => imageOf("registry.test/carbon/erp:abc", "mes")).toThrow(
      "names no {app}"
    );
  });
});

describe("imageRun", () => {
  it("names the variables and keeps their values off the command line", () => {
    const { args, env } = imageRun({
      image: "registry.test/carbon/erp:abc",
      name: "carbon-test-erp",
      files: { SESSION_SECRET: "s3cret", ERP_URL: "http://from.file" },
      run: { ERP_URL: "http://127.0.0.1:4000", PORT: "4000", PATH: "/usr/bin" }
    });
    expect(args).toEqual([
      "run",
      "--rm",
      "--name",
      "carbon-test-erp",
      "--network",
      "host",
      "-e",
      "ERP_URL",
      "-e",
      "PORT",
      "-e",
      "SESSION_SECRET",
      "registry.test/carbon/erp:abc"
    ]);
    // What the run set wins over the files, and this machine's PATH stays out.
    expect(env).toEqual({
      ERP_URL: "http://127.0.0.1:4000",
      PORT: "4000",
      SESSION_SECRET: "s3cret"
    });
  });
});
