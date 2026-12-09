# optimize

## The rules are the test titles

- No CI workflow runs `cargo test`. Run it before you push a change here.
- A Rust round trip is not proof: the Rust decoder accepts output that the spec JS decoder rejects. Check a real file with the example, then load the output in three.js `GLTFLoader` with `MeshoptDecoder`:

```bash
cargo run --release -p optimize --example optimize_file -- <path.glb|.gltf> [none|meshopt|draco]
```

Write a test name as the rule (`quantized_normals_keep_meshopt_stride_multiple_of_four`), never as the mechanism.

## Rules no test proves yet

- A primitive that fails `is_encodable` is dropped and counted in the `Stats` warnings, never passed to an encoder.
- The node tree, materials and `extras` (the converter's `nodeId`) pass through unchanged; only geometry buffers are rebuilt.

## Domain terms

- Stride — the byte size of one vertex in a bufferView. meshopt's vertex codec needs a multiple of 4, so i16 normals are stored as `[i16; 4]` (`ViewData::Attr3i16`) while the accessor stays VEC3.
- `decoded_bytes` — what the decoder must materialise. A codec shrinks the download, not this.

## Never

- Pass a primitive to the meshopt or Draco encoders without `is_encodable`: a bad index reads out of bounds and crashes the process.
- Set extension records by round-tripping the document through `serde_json::Value`. Set them on the typed `json` structs (`others` on `json::extensions::buffer::View`): the round trip held gigabytes on large models.
- Decode a whole base64 buffer in memory. `gltf_to_glb` streams it so a multi-GB buffer never materialises.

## Typecheck

The Draco bridge links Draco: from Homebrew's default prefix, or from `DRACO_PREFIX`.
