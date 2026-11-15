# Whistle speech-to-text

Bundled for local, offline voice input.

- Model: [Cactus-Compute/whistle](https://huggingface.co/Cactus-Compute/whistle) — 16.9 MB, Apache-2.0.
- Engine: [Cactus-Compute/cactus](https://huggingface.co/Cactus-Compute/cactus) WASM build 4.1.1 — Apache-2.0.
- `cactus.js` + `cactus.wasm`: Cactus engine; `whistle.cact`: model weights.
- `cactus.h`: C API reference used by the worker.

Credit: Cactus Compute (Jakub Mroz, Henry Ndubuaku).

## Telemetry

None. The bundled WASM engine runs locally and does not phone home. The Cactus
Python package's anonymous usage counts are disabled with `CACTUS_TELEMETRY=0`
and are not used by the app at all.
