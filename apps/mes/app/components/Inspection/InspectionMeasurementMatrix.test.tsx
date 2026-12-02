// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import InspectionMeasurementMatrix from "./InspectionMeasurementMatrix";

vi.mock("@lingui/react/macro", () => {
  const t = (chunks: TemplateStringsArray, ...values: unknown[]) =>
    String.raw({ raw: chunks }, ...values);
  return { useLingui: () => ({ t }) };
});

it("discards a focused reading when its physical pairing changes, even with the same label", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const post = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({
      data: {
        sampleId: "sample",
        measurementId: "measurement",
        measurementStatus: "Passed",
        sampleStatus: "Passed"
      }
    })
  );
  vi.stubGlobal("matchMedia", (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false })
  );
  vi.stubGlobal("fetch", post);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const props = {
    inspectionId: "lot",
    isReadOnly: false,
    isSerial: true,
    maxSampleSize: 1,
    lotSize: 1,
    lotAcceptanceNumber: 0,
    lotRejectionNumber: 1,
    samples: [
      {
        id: "sample",
        trackedEntityId: "output",
        trackedEntity: { id: "output", readableId: "SN-1" },
        status: "Pending"
      }
    ],
    features: [
      {
        sampleSize: 1,
        acceptanceNumber: 0,
        rejectionNumber: 1,
        inspectionFeature: {
          id: "feature",
          label: "1",
          type: "Measurement",
          nominalValue: "10",
          tolerancePlus: "1",
          toleranceMinus: "1"
        }
      }
    ],
    measurements: [],
    gauges: [],
    recentGaugeIds: [],
    activeFeatureId: null,
    onActiveFeatureChange: vi.fn(),
    onMeasurementSaved: vi.fn()
  } as unknown as ComponentProps<typeof InspectionMeasurementMatrix>;
  const render = (pair: string, other = "unchanged") =>
    act(() =>
      root.render(
        <InspectionMeasurementMatrix
          {...props}
          pairings={{ output: pair, otherOutput: other }}
        />
      )
    );
  const input = () => container.querySelector("input")!;
  const typeReading = (reading: string) => {
    const field = input();
    act(() => {
      field.focus();
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(field, reading);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  try {
    render("A");
    typeReading("10.2");
    expect(document.activeElement).toBe(input());
    render("A", "replaced elsewhere");
    expect(input().value).toBe("10.2");
    render("B");
    expect(input().value).toBe("");
    expect(post).not.toHaveBeenCalled();
    typeReading("9.8");
    await act(async () => input().blur());
    expect(post).toHaveBeenCalledTimes(1);
    const form = post.mock.calls[0]![1].body as FormData;
    expect(Object.fromEntries(form)).toMatchObject({
      sampleId: "sample",
      expectedPairingId: "B",
      expectedSerial: "SN-1",
      value: "9.8"
    });

    // An outstanding request and its queued successor also belong to the
    // pairing on screen when the inspector entered them.
    const delayed = Promise.withResolvers<Response>();
    post.mockImplementationOnce(() => delayed.promise);
    typeReading("10.4");
    await act(async () => input().blur());
    typeReading("10.5");
    await act(async () => input().blur());
    render("C");
    expect(input().value).toBe("");
    await act(async () => {
      delayed.resolve(
        Response.json({
          data: {
            sampleId: "sample",
            measurementId: "measurement",
            measurementStatus: "Passed",
            sampleStatus: "Passed"
          }
        })
      );
    });
    expect(post).toHaveBeenCalledTimes(2);
    expect(props.onMeasurementSaved).toHaveBeenCalledTimes(1);
    expect(input().value).toBe("");
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
