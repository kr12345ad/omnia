# OpenCode Desktop

The OpenCode Desktop app, built with Electron.

## Development

```bash
bun install
bun dev
```

## Build

Run the `build` script to build the app's JS assets, then `package` to
bundle the assets as an application. The resulting app will be in `dist/`.

```bash
bun run build && bun run package
```

## macOS Accessibility permission

The app reads accessibility trees through a small helper binary
(`resources/mac/ax-helper`). macOS attributes the helper's Accessibility request
to the Omnia app bundle, so the app itself must have a stable code identity.
Unsigned local builds cannot match the TCC requirement, which makes the
Accessibility entry look enabled while every element lookup still fails.

After packaging a local build, sign it once with a stable local identity:

```bash
bun run sign:mac
# or a specific app, including an installed copy
bun run sign:mac -- "/Applications/Omnia Dev.app"
```

The first run creates a self-signed `Omnia Local Signing` certificate in
`~/Library/Keychains/omnia-local-signing.keychain-db`. The same identity is
reused across rebuilds, so the Accessibility grant survives them. Pass
`--identity <name>` or set `OMNIA_MAC_SIGN_IDENTITY` to use an existing
certificate instead. Quit Omnia before signing an installed copy.

If the app was previously granted while unsigned, remove the stale entry once:

```bash
tccutil reset Accessibility io.omnia.desktop.dev
```

Then open the app and enable it once under System Settings > Privacy & Security
> Accessibility. Development builds run as Electron itself, so grant
`Electron` instead.

To verify what the actual AX client sees, ask the helper itself:

```bash
"/Applications/Omnia Dev.app/Contents/Resources/mac/ax-helper" trust \
  '{"appPath":"/Applications/Omnia Dev.app/Contents/MacOS/Omnia Dev"}'
```

`trusted` is the permission answer for the process that reads the tree; the
`app` object reports whether that bundle is validly signed and whether its
signature is ad-hoc.
