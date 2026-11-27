# Omnia TypeScript for VS Code

TypeScript/JavaScript IntelliSense backed by `typescript-language-server`
(tsserver), the same engine VS Code's built-in extension uses.

## Develop

```sh
cd extensions/vscode-omnia-typescript
bun install
bun run build
```

Then `F5` from VS Code (Run Extension) or:

```sh
code --extensionDevelopmentPath="$PWD"
```

## Package

```sh
bunx @vscode/vsce package --no-dependencies
code --install-extension omnia-typescript-0.1.0.vsix
```

## Settings

- `omnia.typescript.serverPath` — absolute path to `typescript-language-server`
  (empty = PATH).
- `omnia.typescript.trace` — `off` / `messages` / `verbose`.

Commands: **Omnia: Restart TypeScript Language Server**, **Omnia: Open Desktop
App**.

## Notes

- The extension only starts the server; all language features (completion,
  hover, diagnostics, rename, code actions) come from LSP.
- If the server is missing, the extension shows the install command instead of
  failing silently.
