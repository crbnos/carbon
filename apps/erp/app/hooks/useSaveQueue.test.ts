// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { createSaveQueue } from "./useSaveQueue";

it("starts a save once the one before it has ended", async () => {
  const save = createSaveQueue();
  const events: string[] = [];
  const insert = Promise.withResolvers<void>();

  const first = save(async () => {
    events.push("insert starts");
    await insert.promise;
    events.push("insert ends");
  });
  const second = save(async () => {
    events.push("update starts");
  });
  await Promise.resolve();
  expect(events).toEqual(["insert starts"]);

  insert.resolve();
  await Promise.all([first, second]);
  expect(events).toEqual(["insert starts", "insert ends", "update starts"]);
});

it("runs the next save after one that fails, and tells the one that failed", async () => {
  const save = createSaveQueue();

  const failing = save(async () => {
    throw new Error("no connection");
  });
  const next = save(async () => "saved");

  await expect(failing).rejects.toThrow("no connection");
  expect(await next).toBe("saved");
});
