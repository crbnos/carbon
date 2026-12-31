// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Reads the codes inside the reticle in the video's current frame: the
 * distinct text of each, none when there is no code.
 */
export type ReadBarcode = (video: HTMLVideoElement) => Promise<string[]>;

type Rect = { x: number; y: number; width: number; height: number };

type DetectedBarcode = { rawValue: string; boundingBox: Rect };

/** The Shape Detection API's `BarcodeDetector`, which TypeScript's DOM types lack. */
export type NativeBarcodeDetector = {
  new (options?: { formats?: string[] }): {
    detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
  };
  getSupportedFormats(): Promise<string[]>;
};

// What Carbon prints (QR, Code 128, Data Matrix, PDF417 on labels and
// documents) and what suppliers print on what arrives (Code 39, EAN/UPC).
const NATIVE_FORMATS = [
  "qr_code",
  "code_128",
  "data_matrix",
  "pdf417",
  "code_39",
  "ean_13",
  "ean_8",
  "upc_a",
  "upc_e"
];
const ZXING_FORMATS = [
  "QRCode",
  "Code128",
  "DataMatrix",
  "PDF417",
  "Code39",
  "EAN13",
  "EAN8",
  "UPCA",
  "UPCE"
] as const;
// The formats a native detector must read to be used instead of the fallback.
const REQUIRED_NATIVE_FORMATS = ["qr_code", "code_128"];

// The fallback reads the reticle at no more than this on its long side: enough
// for a label held in front of the camera, and fast enough to read every frame.
const FALLBACK_MAX_SIDE = 1280;

/** How far the reticle sits inside each edge of the preview, as a fraction of its width or height. */
export const RETICLE_INSET = 0.12;

/**
 * The reticle in the video's own pixels. The preview fills its box
 * (`object-cover`), so it shows the middle of the frame, cropped to the box's
 * shape; the reticle is that part inset by `RETICLE_INSET` on each side. An
 * element with no layout size has the whole frame inset.
 */
export function reticleRegion(
  video: Pick<
    HTMLVideoElement,
    "videoWidth" | "videoHeight" | "clientWidth" | "clientHeight"
  >
): Rect {
  const { videoWidth, videoHeight, clientWidth, clientHeight } = video;
  let shownWidth = videoWidth;
  let shownHeight = videoHeight;
  if (clientWidth > 0 && clientHeight > 0) {
    const scale = Math.max(
      clientWidth / videoWidth,
      clientHeight / videoHeight
    );
    shownWidth = clientWidth / scale;
    shownHeight = clientHeight / scale;
  }
  return {
    x: (videoWidth - shownWidth) / 2 + shownWidth * RETICLE_INSET,
    y: (videoHeight - shownHeight) / 2 + shownHeight * RETICLE_INSET,
    width: shownWidth * (1 - 2 * RETICLE_INSET),
    height: shownHeight * (1 - 2 * RETICLE_INSET)
  };
}

function centreInside(box: Rect, region: Rect): boolean {
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  return (
    x >= region.x &&
    x <= region.x + region.width &&
    y >= region.y &&
    y <= region.y + region.height
  );
}

/**
 * The browser's own detector when it reads the formats Carbon prints, or null.
 * Chrome on Android and macOS has one; Safari and Firefox do not.
 */
export async function nativeBarcodeReader(
  Detector: NativeBarcodeDetector | undefined = (
    globalThis as { BarcodeDetector?: NativeBarcodeDetector }
  ).BarcodeDetector
): Promise<ReadBarcode | null> {
  if (!Detector) return null;
  let supported: string[];
  try {
    supported = await Detector.getSupportedFormats();
  } catch {
    return null;
  }
  if (!REQUIRED_NATIVE_FORMATS.every((format) => supported.includes(format))) {
    return null;
  }
  const detector = new Detector({
    formats: NATIVE_FORMATS.filter((format) => supported.includes(format))
  });
  return async (video) => {
    const region = reticleRegion(video);
    const texts = new Set<string>();
    for (const { rawValue, boundingBox } of await detector.detect(video)) {
      if (rawValue && centreInside(boundingBox, region)) texts.add(rawValue);
    }
    return [...texts];
  };
}

/**
 * ZXing compiled to WebAssembly, for a browser with no usable detector. The
 * WebAssembly file is one of the app's own assets: it is never fetched from
 * a CDN, so the reader works under the content security policy and on an
 * instance with no internet access.
 */
async function wasmBarcodeReader(): Promise<ReadBarcode> {
  const [{ prepareZXingModule, readBarcodes }, { default: wasmUrl }] =
    await Promise.all([
      import("zxing-wasm/reader"),
      import("zxing-wasm/reader/zxing_reader.wasm?url")
    ]);
  await prepareZXingModule({
    overrides: {
      locateFile: (file: string, prefix: string) =>
        file.endsWith(".wasm") ? wasmUrl : prefix + file
    },
    fireImmediately: true
  });

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  return async (video) => {
    if (!context || video.videoWidth === 0 || video.videoHeight === 0) {
      return [];
    }
    const region = reticleRegion(video);
    const scale = Math.min(
      1,
      FALLBACK_MAX_SIDE / Math.max(region.width, region.height)
    );
    // A canvas truncates its size to whole pixels, and setting it clears and
    // reallocates the canvas, so it is set only when it changes.
    const width = Math.trunc(region.width * scale);
    const height = Math.trunc(region.height * scale);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context.drawImage(
      video,
      region.x,
      region.y,
      region.width,
      region.height,
      0,
      0,
      width,
      height
    );
    const results = await readBarcodes(
      context.getImageData(0, 0, width, height),
      {
        formats: [...ZXING_FORMATS],
        tryHarder: true,
        // Two are enough to tell one code from several.
        maxNumberOfSymbols: 2,
        // A GS1 label reads as BarcodeDetector's rawValue does.
        textMode: "Plain"
      }
    );
    const texts = new Set<string>();
    for (const { isValid, text } of results) {
      if (isValid && text) texts.add(text);
    }
    return [...texts];
  };
}

/**
 * A reader for the codes Carbon prints: the browser's own detector where it
 * has one, otherwise the WebAssembly fallback, loaded only then.
 *
 * @throws When the fallback's files cannot be loaded.
 */
export async function createBarcodeReader(): Promise<ReadBarcode> {
  return (await nativeBarcodeReader()) ?? wasmBarcodeReader();
}
