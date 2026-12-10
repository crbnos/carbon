// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Object3D } from "three";

/**
 * Frees the GPU buffers of every mesh under `root`. three.js keeps geometry
 * and materials in the renderer until they are disposed, so a model that is
 * dropped without this stays in memory while its canvas lives.
 */
export function disposeObject(root: Object3D) {
  root.traverse((object) => {
    const mesh = object as {
      geometry?: { dispose: () => void };
      material?: { dispose: () => void } | { dispose: () => void }[];
    };
    mesh.geometry?.dispose();
    if (Array.isArray(mesh.material)) {
      for (const material of mesh.material) material.dispose();
    } else {
      mesh.material?.dispose();
    }
  });
}
