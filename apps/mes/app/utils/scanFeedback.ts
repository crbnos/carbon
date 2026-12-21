// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * A scan result a picker notices without looking: a short buzz and a high
 * beep for a good scan, a long double buzz and a low tone for a refusal.
 * Silent where the device has no vibration or the page may not play sound.
 */
let audio: AudioContext | null = null;

function tone(frequency: number, ms: number, type: OscillatorType) {
  try {
    audio ??= new AudioContext();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    gain.gain.value = 0.15;
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + ms / 1000);
  } catch {
    // No audio on this device or before the first tap: the screen still says it.
  }
}

export function scanFeedback(kind: "good" | "bad") {
  if (kind === "good") {
    navigator.vibrate?.(80);
    tone(1320, 120, "sine");
  } else {
    navigator.vibrate?.([200, 100, 200]);
    tone(220, 350, "square");
  }
}
