# optimize

The mesh optimiser behind the assembler's `/v1/optimize` action. It runs meshopt over every mesh primitive of a GLB
and re-encodes it as plain glTF, `EXT_meshopt_compression` or `KHR_draco_mesh_compression`. It also turns STL, OBJ,
PLY, OFF, dotbim, 3MF and AMF files into a GLB.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test name states one rule. List them from the repo root. Listing compiles the crate first, so it needs Draco
(see Typecheck):

```bash
cargo test -p optimize -- --list
```

- The tests sit beside the code: `src/lib.rs` (the optimiser and codecs) and `src/ingest.rs` (mesh formats).
- No CI workflow runs `cargo test`. Run it before you push a change here.
- A Rust round trip is not proof: the Rust decoder accepts output that the spec JS decoder rejects. Check a real
  file with the example, then load the output in three.js `GLTFLoader` with `MeshoptDecoder`:

```bash
cargo run --release -p optimize --example optimize_file -- <path.glb|.gltf> [none|meshopt|draco]
```

The example writes `/tmp/optimized-<codec>.glb`.

Write a test name as the rule (`quantized_normals_keep_meshopt_stride_multiple_of_four`), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A primitive that fails `is_encodable` is dropped and counted in the `Stats` warnings, never passed to an encoder.
- The node tree, materials and `extras` (the converter's `nodeId`) pass through unchanged; only geometry buffers
  are rebuilt.

## Where to start reading

- GLB in, GLB out: `optimize_glb`.
- A text `.gltf` with one embedded base64 buffer (the Onshape export shape): `gltf_to_glb`, then `optimize_glb`.
- A parsed root and a BIN slice you already hold, for example memory-mapped: `optimize_root`.
- Other mesh formats: `stl_to_glb` and `src/ingest.rs`.
- The output codec: `Codec` in `src/codec.rs`.

## Domain terms

- **Stride** — the byte size of one vertex in a bufferView. meshopt's vertex codec needs a multiple of 4, so i16
  normals are stored as `[i16; 4]` (`ViewData::Attr3i16`) while the accessor stays VEC3.
- **Simplify targets** — `simplify` is a ratio of the input triangles, `tolerance` a deviation in mm, `auto_error`
  a normalised budget (`DEFAULT_AUTO_ERROR`). One call runs one ratio; the ladder over several ratios is the
  caller's (`src/actions/optimize.rs` in the assembler).
- **`decoded_bytes`** — what the decoder must materialise. A codec shrinks the download, not this.

## Never

- Give a quantized attribute a stride that is not a multiple of 4. The JS `MeshoptDecoder` rejects it.
- Pass a primitive to the meshopt or Draco encoders without `is_encodable`: a bad index reads out of bounds and
  crashes the process.
- Set extension records by round-tripping the document through `serde_json::Value`. Set them on the typed `json`
  structs (`others` on `json::extensions::buffer::View`): the round trip held gigabytes on large models.
- Decode a whole base64 buffer in memory. `gltf_to_glb` streams it so a multi-GB buffer never materialises.

## How it connects

- **`apps/assembler`** — the only runtime caller (`src/actions/optimize.rs`, `src/actions/convert.rs`,
  `src/request.rs`). See its `AGENTS.md`. This crate must never depend on the assembler.
- **`crates/draco-bridge`** — the cxx bridge to Google Draco behind `Codec::Draco`.
- **`crates/thumbnail`** — a dev-dependency only: its tests make their GLBs with `stl_to_glb` and `optimize_glb`.
- **`@carbon/viewer`** — `useAssembly` loads the output with three-stdlib's `MeshoptDecoder`.

## Typecheck

```bash
cargo check -p optimize
```

The Draco bridge links Draco: from Homebrew's default prefix, or from `DRACO_PREFIX`.

## Design records

- `.ai/specs/2026-07-15-assembler-model-pipeline.md`
