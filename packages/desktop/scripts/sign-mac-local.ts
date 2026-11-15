#!/usr/bin/env bun
import { randomUUID } from "node:crypto"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"

// Local macOS builds used to ship completely unsigned. TCC stores the
// Accessibility grant against the app's code requirement, so an unsigned build
// can never match it: the entry stays visible in System Settings while every
// AX call still fails. Ad-hoc signing fixes a single build but stores its
// cdhash, so every rebuild invalidates the grant again. A stable local
// self-signed certificate keeps the same requirement across rebuilds without
// requiring a paid Apple certificate.
const DEFAULT_IDENTITY = "Omnia Local Signing"
const packageDir = join(import.meta.dir, "..")
const signingDir = process.env.OMNIA_LOCAL_SIGNING_DIR ?? join(homedir(), ".omnia", "signing")
const keychainPath =
  process.env.OMNIA_LOCAL_SIGNING_KEYCHAIN ??
  join(homedir(), "Library", "Keychains", "omnia-local-signing.keychain-db")
const passwordFile = join(signingDir, "keychain-password")

interface CommandResult {
  code: number
  stdout: string
  stderr: string
}

function run(command: string[], allowFailure = false): CommandResult {
  const result = Bun.spawnSync({ cmd: command, stdout: "pipe", stderr: "pipe" })
  const output = {
    code: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }
  if (output.code !== 0 && !allowFailure) {
    throw new Error(`${command[0]} failed (${output.code}): ${output.stderr.trim() || output.stdout.trim()}`)
  }
  return output
}

function usage(): never {
  console.log(`Usage: bun ./scripts/sign-mac-local.ts [--identity <name>] [--force] [app ...]

Signs a packaged macOS app with a stable local identity so macOS can remember
its Accessibility grant across rebuilds. Without arguments it signs every app
under packages/desktop/dist/mac.

OMNIA_MAC_SIGN_IDENTITY   use an existing code-signing identity instead of the
                          generated self-signed one
OMNIA_LOCAL_SIGNING_DIR   where the local identity files are kept
OMNIA_LOCAL_SIGNING_KEYCHAIN  keychain path for the local identity`)
  process.exit(0)
}

function parseArgs(argv: string[]) {
  let identity = process.env.OMNIA_MAC_SIGN_IDENTITY?.trim() || undefined
  let force = false
  const apps: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === "--help" || arg === "-h") usage()
    if (arg === "--force") {
      force = true
      continue
    }
    if (arg === "--identity") {
      identity = argv[index + 1]?.trim()
      if (identity === undefined || identity.length === 0) throw new Error("--identity requires a name")
      index += 1
      continue
    }
    apps.push(isAbsolute(arg) ? arg : join(process.cwd(), arg))
  }
  if (apps.length > 0) return { identity, force, apps }
  const directory = join(packageDir, "dist", "mac")
  if (!existsSync(directory)) {
    throw new Error(`No packaged app found at ${directory}; run bun run package:mac first.`)
  }
  return {
    identity,
    force,
    apps: readdirSync(directory)
      .filter((entry) => entry.endsWith(".app"))
      .map((entry) => join(directory, entry)),
  }
}

function keychainRun(command: string[]) {
  return run(["security", ...command], true)
}

function hasIdentity(keychain: string, identity: string) {
  // `-v` would exclude a self-signed certificate that is not in the trust
  // settings, but codesign can still use it. The private key presence is
  // checked by the signing command itself.
  const result = keychainRun(["find-identity", "-p", "codesigning", keychain])
  return result.code === 0 && result.stdout.includes(`"${identity}"`)
}

// Creates a self-signed code-signing identity in its own keychain. The private
// key never leaves this machine; only the certificate is exported next to the
// keychain for re-importing or removing the identity later.
function ensureIdentity(): { identity: string; keychain?: string } {
  const password = existsSync(passwordFile)
    ? readFileSync(passwordFile, "utf8").trim()
    : randomUUID()
  if (existsSync(keychainPath)) {
    keychainRun(["unlock-keychain", "-p", password, keychainPath])
    if (hasIdentity(keychainPath, DEFAULT_IDENTITY)) {
      return { identity: DEFAULT_IDENTITY, keychain: keychainPath }
    }
  }
  mkdirSync(signingDir, { recursive: true, mode: 0o700 })
  if (!existsSync(passwordFile)) {
    writeFileSync(passwordFile, password, { mode: 0o600 })
    chmodSync(passwordFile, 0o600)
  }
  if (!existsSync(keychainPath)) {
    const created = keychainRun(["create-keychain", "-p", password, keychainPath])
    if (created.code !== 0) throw new Error(`Could not create ${keychainPath}: ${created.stderr.trim()}`)
  }
  keychainRun(["set-keychain-settings", "-lut", "21600", keychainPath])
  keychainRun(["unlock-keychain", "-p", password, keychainPath])
  const temporary = mkdtempSync(join(tmpdir(), "omnia-signing-"))
  try {
    const key = join(temporary, "key.pem")
    const certificate = join(temporary, "certificate.pem")
    const identity = join(temporary, "identity.p12")
    run([
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      key,
      "-out",
      certificate,
      "-days",
      "3650",
      "-nodes",
      "-subj",
      `/CN=${DEFAULT_IDENTITY}`,
      "-addext",
      "keyUsage=critical,digitalSignature",
      "-addext",
      "extendedKeyUsage=critical,codeSigning",
    ])
    run([
      "openssl",
      "pkcs12",
      "-export",
      "-inkey",
      key,
      "-in",
      certificate,
      "-out",
      identity,
      "-passout",
      `pass:${password}`,
      "-name",
      DEFAULT_IDENTITY,
    ])
    const imported = keychainRun(["import", identity, "-k", keychainPath, "-P", password, "-T", "/usr/bin/codesign"])
    if (imported.code !== 0) throw new Error(`Could not import the signing identity: ${imported.stderr.trim()}`)
    const partitioned = keychainRun([
      "set-key-partition-list",
      "-S",
      "apple-tool:,apple:",
      "-s",
      "-k",
      password,
      keychainPath,
    ])
    if (partitioned.code !== 0) throw new Error(`Could not authorize codesign: ${partitioned.stderr.trim()}`)
    copyFileSync(certificate, join(signingDir, "certificate.pem"))
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
  if (!hasIdentity(keychainPath, DEFAULT_IDENTITY)) {
    throw new Error(`Created ${keychainPath}, but ${DEFAULT_IDENTITY} is not a valid signing identity.`)
  }
  return { identity: DEFAULT_IDENTITY, keychain: keychainPath }
}

function userKeychains(): string[] {
  return run(["security", "list-keychains", "-d", "user"])
    .stdout.split("\n")
    .map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter((line) => line.length > 0)
}

function withKeychain<T>(keychain: string | undefined, work: () => T): T {
  if (keychain === undefined) return work()
  const previous = userKeychains()
  if (!previous.includes(keychain)) run(["security", "list-keychains", "-d", "user", "-s", keychain, ...previous])
  try {
    return work()
  } finally {
    if (!previous.includes(keychain)) run(["security", "list-keychains", "-d", "user", "-s", ...previous])
  }
}

function bundleId(appPath: string): string {
  const info = join(appPath, "Contents", "Info.plist")
  if (!existsSync(info)) throw new Error(`${appPath} has no Contents/Info.plist`)
  const identifier = run(["plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-", info]).stdout.trim()
  if (identifier.length === 0) throw new Error(`${appPath} has no CFBundleIdentifier`)
  return identifier
}

function signatureDetails(appPath: string): string {
  const result = run(["codesign", "-dv", "--verbose=4", appPath], true)
  return `${result.stdout}\n${result.stderr}`
}

function signedWith(appPath: string, identifier: string): boolean {
  if (run(["codesign", "--verify", "--deep", "--strict", appPath], true).code !== 0) return false
  // A self-signed certificate has no Authority line in codesign -dv output, so
  // the identifier plus a valid deep verification is the portable check. An
  // identity change needs --force.
  return signatureDetails(appPath).includes(`Identifier=${identifier}`)
}

function hasDistributionSignature(appPath: string): boolean {
  return /Authority=(Developer ID Application|Apple Development|Mac Developer)/.test(signatureDetails(appPath))
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const signing = options.identity === undefined ? ensureIdentity() : { identity: options.identity, keychain: undefined }
  const identity = signing.identity
  withKeychain(signing.keychain, () => {
    for (const appPath of options.apps) {
      if (!existsSync(appPath)) throw new Error(`No app at ${appPath}`)
      const identifier = bundleId(appPath)
      if (!options.force && hasDistributionSignature(appPath)) {
        console.log(`${appPath} is signed with a distribution identity; leaving it unchanged (use --force to replace it)`)
        continue
      }
      if (!options.force && signedWith(appPath, identifier)) {
        console.log(`${appPath} is already signed with ${identity}`)
        continue
      }
      // Sign the helper first with the same identity as the app. It is not in
      // Frameworks, so a plain deep sign may leave its existing ad-hoc
      // signature in place and the app seal would then cover a mismatched
      // nested executable.
      const helper = join(appPath, "Contents", "Resources", "mac", "ax-helper")
      if (existsSync(helper)) {
        run(["codesign", "--force", "--sign", identity, "--identifier", `${identifier}.ax-helper`, helper])
      }
      run(["codesign", "--force", "--deep", "--sign", identity, "--identifier", identifier, appPath])
      const verified = run(["codesign", "--verify", "--deep", "--strict", "--verbose=2", appPath], true)
      if (verified.code !== 0) {
        throw new Error(`Signing ${appPath} did not verify: ${verified.stderr.trim()}`)
      }
      console.log(`Signed ${appPath}`)
      console.log(`  identifier: ${identifier}`)
      console.log(`  identity:   ${identity}`)
      console.log(`  requirement: ${run(["codesign", "-d", "-r-", appPath]).stderr.trim()}`)
      console.log("")
      console.log("The old TCC grant was stored for a different code identity. Remove it once, then grant access once:")
      console.log(`  tccutil reset Accessibility ${identifier}`)
      console.log(`  open ${JSON.stringify(appPath)}`)
    }
  })
}

main()
