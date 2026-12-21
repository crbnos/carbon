# MES camera scan

The camera scanner, for a device with no hand-held scanner: Scan in the nav rail, the camera button of a serial or batch field in the issue dialog, and the dialog that reads a code and hands it on as a scanner's scan. Off until someone turns on Camera Scanning on the device.

## The rules are the test titles

```bash
# Whether a device shows the scan buttons, and is offered the switch
cd apps/mes && pnpm exec vitest list app/components/CameraScan/useCameraScan.test.ts
# Which codes in a frame the reader returns
cd apps/mes && pnpm exec vitest list app/utils/barcode.test.ts
# Where a code read by the camera goes
cd packages/react && pnpm exec vitest list src/__tests__/useKeyboardWedgeDom.test.tsx
```

## Rules no test proves yet

- Every camera scan button renders behind `useCameraScanEnabled`. While it is off the screen is as it was before the feature: no nav item, and a field shows its QR icon.
- The switch belongs to the device, so a pinned-in console operator sees it too, as they do Appearance.
- The camera is off once the scanner closes or the tab is hidden: closing unmounts the video (`useCameraStream`), and `useCloseWhenUnattended` closes the scanner when the tab is hidden or the session locks.
- The scanner closes before its code is dispatched (`afterDialogCloses`), so a handler that leaves scans to an open dialog (`apps/mes/app/components/PickScan/usePickScan.ts`) does not count the scanner as one.
- Only one code inside the reticle is acted on. With two in view (a traveler row prints four side by side), the scanner keeps reading and says so.
- zxing loads only when the browser's `BarcodeDetector` lacks QR or Code 128 (`createBarcodeReader`).
- The WebAssembly file is the app's own asset, never fetched from a CDN.

## Where to start reading

- The dialog and its decode loop: `CameraScanHost` (`CameraScanHost.tsx`), mounted once in `apps/mes/app/routes/x+/_layout.tsx`.
- The device's switch and the store behind it: `CameraScanSwitch.tsx`, `useCameraScan.ts`.
- Opening it from any button: `openCameraScan` (`useCameraScan.ts`).
- Decoding, and the reticle in video pixels: `apps/mes/app/utils/barcode.ts`.
- Where a code goes: `submitScan` (`packages/react/src/hooks/useKeyboardWedge.ts`), the dispatch a hand-held scanner's scan takes. What each handler does with it: `apps/mes/app/components/JobOperation/AGENTS.md`.
