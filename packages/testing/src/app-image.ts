// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** This machine's own, which mean nothing inside a container. */
const OF_THIS_MACHINE = new Set(["PATH", "HOME", "CARBON_TEST_IMAGES"]);

/** The image of `app` named by `images`: `registry/carbon/{app}:tag`. */
export function imageOf(images: string, app: "erp" | "mes") {
  if (!images.includes("{app}"))
    throw new Error(`CARBON_TEST_IMAGES names no {app}: "${images}"`);
  return images.replace("{app}", app);
}

/**
 * How Docker starts an app's image the way a run starts the checkout's build:
 * on this machine's network, so `localhost` is the stack's and the other
 * app's, with the variables of `files` (the checkout's env files) and then
 * those the run set. Each is named, not written: Docker reads its value from
 * `env`, so none is on a command line.
 */
export function imageRun(input: {
  image: string;
  /** The container's name. */
  name: string;
  files: Record<string, string | undefined>;
  run: Record<string, string | undefined>;
}): { args: string[]; env: Record<string, string> } {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries({
    ...input.files,
    ...input.run
  })) {
    if (value !== undefined && !OF_THIS_MACHINE.has(name)) env[name] = value;
  }
  const named = Object.keys(env)
    .toSorted()
    .flatMap((name) => ["-e", name]);
  return {
    args: [
      "run",
      "--rm",
      "--name",
      input.name,
      "--network",
      "host",
      ...named,
      input.image
    ],
    env
  };
}
