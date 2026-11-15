#!/usr/bin/env bun
// Manual verification for the bundled Whistle model. This is intentionally not
// part of the unit suite: it loads the 16.9 MB model and runs the WASM engine.
//
//   bun packages/app/scripts/whistle-smoke.mjs [speech.wav]
//
// With no WAV it transcribes a short tone, which verifies loading and the
// transcribe call but is expected to return empty text.
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { decodeWav, mixToMono, resampleLinear } from "../src/components/prompt-input/voice-audio.ts"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)
const source = readFileSync(join(root, "public/whistle/cactus.js"), "utf8")
// oxlint-disable-next-line no-implied-eval -- the UMD engine has no ESM export
const createCactus = new Function("require", "__dirname", "__filename", `${source}\nreturn createCactus`)(
  require,
  dirname(fileURLToPath(import.meta.url)),
  fileURLToPath(import.meta.url),
)
const wasmBinary = new Uint8Array(readFileSync(join(root, "public/whistle/cactus.wasm")))
const module = await createCactus({ wasmBinary })

const model = readFileSync(join(root, "public/whistle/whistle.cact"))
const modelPointer = module._malloc(model.length)
module.HEAPU8.set(model, modelPointer)
const loadCode = module._cactus_load(modelPointer, BigInt(model.length))
module._free(modelPointer)
if (loadCode !== 0) {
  const error = module._cactus_last_error()
  console.error("Whistle model load failed", loadCode, error ? module.UTF8ToString(error) : "")
  process.exit(1)
}

const wavPath = process.argv[2]
const wav = wavPath
  ? decodeWav(readFileSync(wavPath))
  : {
      sampleRate: 16_000,
      channels: [
        Float32Array.from({ length: 16_000 }, (_, index) => Math.sin((2 * Math.PI * 440 * index) / 16_000) * 0.1),
      ],
    }
const pcm = resampleLinear(mixToMono(wav.channels), wav.sampleRate)
const pcmPointer = module._malloc(pcm.length * 4)
new Float32Array(module.HEAPU8.buffer, pcmPointer, pcm.length).set(pcm)
const outputPointer = module._malloc(64 * 1024)
const started = performance.now()
const code = module._cactus_transcribe(pcmPointer, pcm.length, 0, 0, 0, outputPointer, 64 * 1024)
const elapsed = performance.now() - started
const raw = module.UTF8ToString(outputPointer)
module._free(pcmPointer)
module._free(outputPointer)

if (!raw) {
  const error = module._cactus_last_error()
  console.error("Whistle transcription returned no output", code, error ? module.UTF8ToString(error) : "")
  process.exit(1)
}

console.log(
  JSON.stringify(
    {
      wav: wavPath ?? "(generated tone)",
      sampleRate: wav.sampleRate,
      samples: pcm.length,
      code,
      elapsedMs: Math.round(elapsed),
      result: JSON.parse(raw),
    },
    null,
    2,
  ),
)
