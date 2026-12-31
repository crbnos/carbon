// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  appSettings,
  configInputs,
  loopbackDbUrl,
  redact
} from "./govcloud-settings";

const erp = {
  CARBON_COMMIT_SHA: "abc",
  ERP_URL: "https://erp.example.com",
  MES_URL: "https://mes.example.com",
  SESSION_SECRET: "s3cret",
  VERCEL_URL: "erp.example.com"
};
const mes = { ...erp, VERCEL_URL: "mes.example.com" };

test("recovers sst.config.ts inputs and leaves out what it derives", () => {
  assert.deepEqual(appSettings(erp, mes), {
    settings: {
      ERP_URL: "https://erp.example.com",
      MES_URL: "https://mes.example.com",
      SESSION_SECRET: "s3cret",
      URL_ERP: "erp.example.com",
      URL_MES: "mes.example.com"
    },
    secrets: ["s3cret"]
  });
});

test("treats the password inside a URL as a secret of its own", () => {
  const url = "redis://u:p%40ss@h:1";
  assert.deepEqual(
    appSettings({ ...erp, REDIS_URL: url }, mes).secrets.sort(),
    ["p%40ss", "p@ss", url, "s3cret"].sort()
  );
});

test("refuses apps that disagree on a setting", () => {
  assert.throws(
    () => appSettings(erp, { ...mes, SESSION_SECRET: "other" }),
    /different values for SESSION_SECRET/
  );
});

test("points the database URL at the tunnel and keeps its login", () => {
  assert.equal(
    loopbackDbUrl("postgresql://admin.t1:p%40ss@db.example.com:6543/postgres", 54329),
    "postgresql://admin.t1:p%40ss@127.0.0.1:54329/postgres"
  );
});

test("redacts known secrets and any URL password", () => {
  assert.equal(
    redact("key=s3cret postgresql://a.b:pw@h:1/db https://x.y/z", ["s3cret"]),
    "key=[redacted] postgresql://a.b:[redacted]@h:1/db https://x.y/z"
  );
});

test("lists each variable the SST config reads once", () => {
  assert.deepEqual(
    configInputs("a: process.env.B_1, b: process.env.A ?? process.env.B_1"),
    ["A", "B_1"]
  );
});
