# Omnia File Icons

Monochrome (default) and colour file icon themes for VS Code, adapted from
[file-icons/vscode](https://github.com/file-icons/vscode) (MIT, see
`LICENSE.md`). The monochrome theme strips every `fontColor` so all icons
render in the editor foreground — the same neutral grey as VS for Mac's
default file glyphs — while keeping the full ~2000-icon mapping.

## Included themes

- **Omnia File Icons (Monochrome)** — default, single colour.
- **Omnia File Icons (Colour)** — upstream colours.
- **Omnia File Icons (Colourless)** — upstream's reduced colourless set.

## Omnia additions

`AGENTS.md`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE`,
`bun.lock`, `bun.lockb`, `omnia.sln`, `Omnia.Build.csproj`, `Dockerfile`,
`Makefile`, `.gitignore`, `.gitattributes`, `.env`, `.env.local`, plus
`lockb`, `mpack`, `vsix`, `kts`, `csproj`, and `sln` extensions.

## Install

Package and install like any theme-only extension:

```sh
cd extensions/vscode-omnia-file-icons
bunx @vscode/vsce package --no-dependencies
code --install-extension omnia-file-icons-0.1.0.vsix
```

Then `File → Preferences → File Icon Theme → Omnia File Icons (Monochrome)`.

## VS for Mac

Icon themes are VS Code-specific. VS for Mac's solution pad uses its own icon
service; that is a separate addin (`extensions/vsmac-file-icons`).
