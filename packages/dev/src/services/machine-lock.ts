// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

// Holds the lock, says when it waits, then waits for its stdin to close.
const HOLD = String.raw`
  use Fcntl qw(:flock);
  $| = 1;
  my ($file, $holder) = @ARGV;
  open(my $lock, ">>", $file) or do { print "unlocked\n"; exit 0 };
  unless (flock($lock, LOCK_EX | LOCK_NB)) {
    my $who = "another run";
    if (open(my $r, "<", $file)) { my $l = <$r>; close $r; chomp($who = $l) if $l }
    print "waiting\t$who\n";
    flock($lock, LOCK_EX) or exit 1;
  }
  truncate($lock, 0);
  syswrite($lock, "$holder\n");
  print "locked\n";
  <STDIN>;
`;

export type MachineLock = { release(): void };

/**
 * Takes `<dir>/<name>.flock` for one run on this machine, as
 * packages/dev/bin/heavy-lock does for the heavy checks: an OS lock (flock),
 * held by a small Perl process because Node has none. A second run waits for
 * the first and says whose it is; the OS frees the lock when its holder ends,
 * a crash included, since the holder's stdin then closes. A CI runner holds
 * one run, and a machine without Perl runs without the lock.
 */
export function takeMachineLock(
  name: string,
  holder: string,
  log: (message: string) => void,
  dir = join(homedir(), ".carbon")
): Promise<MachineLock> {
  const none: MachineLock = { release() {} };
  if (process.env.CI) return Promise.resolve(none);
  mkdirSync(dir, { recursive: true });
  return new Promise((resolve) => {
    const child = spawn(
      "perl",
      ["-e", HOLD, join(dir, `${name}.flock`), holder],
      {
        stdio: ["pipe", "pipe", "inherit"]
      }
    );
    const release = () => child.stdin.end();
    child.on("error", () => {
      log(`${name}: no Perl to take the lock with; running without it`);
      resolve(none);
    });
    child.on("exit", () => resolve(none));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const [state, who] = line.split("\t");
      if (state === "waiting") log(`${name}: waiting for ${who} to finish`);
      if (state === "locked" || state === "unlocked") {
        // The run's end, not this process, holds the lock from here.
        child.unref();
        child.stdout.destroy();
        resolve({ release });
      }
    });
  });
}
