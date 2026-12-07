// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { configureSync, reset } from "@logtape/logtape";
import { createLogRecorder } from "@logtape/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SYNC_CONFIG } from "./models";
import { resolveSyncConfig } from "./service";

const recorder = createLogRecorder();

describe("resolveSyncConfig", () => {
  beforeEach(() => {
    recorder.clear();
    configureSync({
      reset: true,
      sinks: { recorder: recorder.sink },
      loggers: [
        { category: ["carbon"], lowestLevel: "trace", sinks: ["recorder"] }
      ]
    });
  });

  afterEach(async () => {
    await reset();
  });

  it("returns the defaults when no config is stored", () => {
    expect(resolveSyncConfig(undefined)).toEqual(DEFAULT_SYNC_CONFIG);
    expect(resolveSyncConfig(null)).toEqual(DEFAULT_SYNC_CONFIG);
    expect(resolveSyncConfig({})).toEqual(DEFAULT_SYNC_CONFIG);
    expect(resolveSyncConfig({ syncConfig: {} })).toEqual(DEFAULT_SYNC_CONFIG);

    // Never hands back (or mutates) the shared default object
    const resolved = resolveSyncConfig(undefined);
    expect(resolved).not.toBe(DEFAULT_SYNC_CONFIG);
    expect(resolved.entities.item).not.toBe(DEFAULT_SYNC_CONFIG.entities.item);
  });

  it("merges stored per-entity overrides over the defaults", () => {
    const resolved = resolveSyncConfig({
      syncConfig: { entities: { item: { enabled: false } } }
    });

    expect(resolved.entities.item).toEqual({
      ...DEFAULT_SYNC_CONFIG.entities.item,
      enabled: false
    });

    // Every other entity keeps its default config
    for (const entityType of Object.keys(DEFAULT_SYNC_CONFIG.entities) as Array<
      keyof typeof DEFAULT_SYNC_CONFIG.entities
    >) {
      if (entityType === "item") continue;
      expect(resolved.entities[entityType]).toEqual(
        DEFAULT_SYNC_CONFIG.entities[entityType]
      );
    }
  });

  it("ignores invalid fragments with a warning and keeps the default", () => {
    const resolved = resolveSyncConfig({
      syncConfig: {
        entities: {
          customer: { direction: "sideways" },
          item: { enabled: false }
        }
      }
    });

    // Invalid fragment → default kept, warning logged
    expect(resolved.entities.customer).toEqual(
      DEFAULT_SYNC_CONFIG.entities.customer
    );
    const warnings = recorder.records.filter((r) => r.level === "warning");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message.join("")).toContain(
      "Ignoring invalid stored sync config"
    );

    // Valid fragment in the same config still applies
    expect(resolved.entities.item.enabled).toBe(false);
  });

  it("ignores unknown keys in stored fragments", () => {
    const resolved = resolveSyncConfig({
      syncConfig: {
        entities: {
          item: { enabled: false, batchSize: 500, direction: "two-way" }
        }
      }
    });

    expect(resolved.entities.item).toEqual({
      ...DEFAULT_SYNC_CONFIG.entities.item,
      enabled: false,
      direction: "two-way"
    });
    expect("batchSize" in resolved.entities.item).toBe(false);
  });
});

describe("resolveSyncConfig memo families", () => {
  it("turns the memo syncers on when the Posting tab pushes memo documents", () => {
    const config = resolveSyncConfig({
      syncConfig: { entities: { creditMemo: { enabled: false } } },
      settings: {
        postingSync: {
          families: {
            ar: "documents",
            ap: "documents",
            creditMemo: "documents",
            supplierCredit: "documents"
          }
        }
      }
    });
    expect(config.entities.creditMemo.enabled).toBe(true);
    expect(config.entities.supplierCredit.enabled).toBe(true);
  });

  it("keeps them off while the families are none (the default)", () => {
    const config = resolveSyncConfig({});
    expect(config.entities.creditMemo.enabled).toBe(false);
    expect(config.entities.supplierCredit.enabled).toBe(false);
  });
});

describe("resolveSyncConfig receivables and payables families", () => {
  const withFamilies = (ar: string, ap: string) =>
    resolveSyncConfig({
      settings: {
        postingSync: {
          families: { ar, ap, creditMemo: "none", supplierCredit: "none" }
        }
      }
    });

  // Live: with Receivables "Off — handled outside the sync", an invoice was
  // still created in QuickBooks; a company whose receivables another system
  // keeps would get it twice.
  it("stops invoice and bill documents when their family is off", () => {
    const config = withFamilies("none", "none");
    expect(config.entities.invoice.enabled).toBe(false);
    expect(config.entities.bill.enabled).toBe(false);
  });

  it("sends journals, not documents, in journals mode", () => {
    const config = withFamilies("journals", "documents");
    expect(config.entities.invoice.enabled).toBe(false);
    expect(config.entities.bill.enabled).toBe(true);
  });

  it("keeps a document switch someone turned off, off", () => {
    const config = resolveSyncConfig({
      syncConfig: { entities: { invoice: { enabled: false } } }
    });
    expect(config.entities.invoice.enabled).toBe(false);
    expect(config.entities.bill.enabled).toBe(true);
  });
});
