#!/usr/bin/env bun
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { $ } from "bun"
import { DARWIN_AX_HELPER } from "../../omnia/src/cua/backends/darwin-ax"

// Ship a prebuilt accessibility helper so installed apps never need Xcode.
if (process.platform !== "darwin") process.exit(0)
if (
  await $`which swiftc`
    .quiet()
    .nothrow()
    .then((result) => result.exitCode !== 0)
) {
  console.warn("swiftc not found; the app will compile the AX helper on first use")
  process.exit(0)
}
const directory = join(import.meta.dir, "..", "resources", "mac")
mkdirSync(directory, { recursive: true })
const source = join(directory, "ax-helper.swift")
const binary = join(directory, "ax-helper")
writeFileSync(source, DARWIN_AX_HELPER)
await $`swiftc -O ${source} -o ${binary}`.quiet()
if (!existsSync(binary)) {
  console.error(`swiftc reported success but ${binary} does not exist`)
  process.exit(1)
}
chmodSync(binary, 0o755)
// An unsigned child executable has an invalid code identity. TCC attributes
// the AX request to the responsible app bundle, but signing the helper keeps
// the accessing process auditable and lets packaged builds notarize it.
const signed = await $`codesign --force --sign - --identifier io.omnia.ax-helper ${binary}`
  .quiet()
  .nothrow()
if (signed.exitCode !== 0) {
  console.warn("could not ad-hoc sign the macOS accessibility helper; packaging must sign it")
} else {
  console.log("built and ad-hoc signed the macOS accessibility helper")
}
