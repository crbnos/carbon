// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Stub for `@aws-sdk/client-s3`. unzipper, which exceljs depends on, require()s
 * it inside `Open.s3_v3` and declares no dependency on it, so Rolldown cannot
 * resolve it and fails the build. Nothing in this app opens a zip from S3, so
 * this only needs to load without throwing.
 */
"use strict";

class S3CommandStub {
  constructor() {
    throw new Error("@aws-sdk/client-s3 is not installed in this app");
  }
}

module.exports.GetObjectCommand = S3CommandStub;
module.exports.HeadObjectCommand = S3CommandStub;
