import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export const DARWIN_AX_HELPER_NAME = "ax-helper"
export const DARWIN_AX_HELPER_SOURCE_NAME = "ax-helper.swift"
// The helper runs as a child of the Electron app, so macOS TCC attributes its
// Accessibility request to the responsible app bundle. The helper still needs
// its own signature for notarization and for the accessing-process audit token.
export const DARWIN_AX_HELPER_IDENTIFIER = "io.omnia.ax-helper"

export function bundledDarwinAxHelperPath(resourcesPath?: string): string | undefined {
  const override = process.env.OMNIA_AX_HELPER
  if (override !== undefined && override.length > 0) return override
  if (resourcesPath === undefined) return undefined
  return join(resourcesPath, "mac", DARWIN_AX_HELPER_NAME)
}

export function cachedDarwinAxHelperPath(): string {
  return join(homedir(), ".omnia", "bin", DARWIN_AX_HELPER_NAME)
}

export function cachedDarwinAxHelperSourcePath(): string {
  return join(homedir(), ".omnia", "bin", DARWIN_AX_HELPER_SOURCE_NAME)
}

// The packaged helper wins over the runtime-compiled cache. Packaged builds
// ship a signed helper, while development builds compile the same source into
// ~/.omnia/bin and reuse it until the source changes.
export function resolveDarwinAxHelperPath(resourcesPath?: string): string | undefined {
  const bundled = bundledDarwinAxHelperPath(
    resourcesPath ?? (process as { resourcesPath?: string }).resourcesPath,
  )
  if (bundled !== undefined && existsSync(bundled)) return bundled
  const cached = cachedDarwinAxHelperPath()
  return existsSync(cached) ? cached : undefined
}
