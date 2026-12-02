// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A check for the plan of `crbn test` (Task 7), deleted with `crbn e2e`:
// starts the browser stack and prints what Storage and Realtime logged.

import { execa } from "execa";
import { getWorktreeRoot } from "../git.js";
import { startTestStack } from "./test-stack.js";

const stack = await startTestStack({
  root: await getWorktreeRoot(),
  services: "browser",
  log: (message) => console.log(message)
});
try {
  const { stdout } = await execa("docker", [
    "ps",
    "-a",
    "--filter",
    "label=org.testcontainers=true",
    "--format",
    "{{.ID}} {{.Image}} {{.Status}}"
  ]);
  console.log(stdout);
  for (const line of stdout.split("\n")) {
    const [id, image] = line.split(" ");
    if (!id || !image || !/storage-api/.test(image)) continue;
    const logs = await execa("docker", ["logs", "--tail", "40", id], {
      all: true
    });
    console.log(`--- ${image}\n${logs.all}`);
  }
} finally {
  await stack.stop();
}
