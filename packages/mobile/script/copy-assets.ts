import { copyFileSync, existsSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"

// The phone build shares the desktop's local voice model and Inter font rather
// than checking a second 17 MB copy into git. Run before every Vite build.
const root = join(import.meta.dir, "..")
const app = join(root, "..", "app", "public")

const files = [
  ["whistle/cactus.js", "whistle/cactus.js"],
  ["whistle/cactus.wasm", "whistle/cactus.wasm"],
  ["whistle/whistle.cact", "whistle/whistle.cact"],
  ["whistle/README.md", "whistle/README.md"],
  ["sounds/progress_loop.wav", "sounds/progress_loop.wav"],
  ["assets/Inter.ttf", "Inter.ttf"],
] as const

for (const [source, target] of files) {
  const from = join(app, source)
  if (!existsSync(from)) throw new Error(`Missing shared mobile asset: ${from}`)
  const to = join(root, "public", target)
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(from, to)
}
