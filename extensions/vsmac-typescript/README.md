# Omnia TypeScript for Visual Studio for Mac (legacy)

VS for Mac was retired in 2024 and its addin host is frozen on MonoDevelop 8.1
(Mono/.NET Framework 4.7.2). This bridge keeps modern TypeScript IntelliSense
available there by hosting the same `typescript-language-server` used by the
VS Code extension.

## Prerequisites

1. Visual Studio for Mac 17.x with the **AddinMaker** extension installed.
2. The LSP client addin source next to this repo:

   ```sh
   git clone https://github.com/mrward/monodevelop-language-server-addin ../monodevelop-language-server-addin
   ```

   Or pass `-p:LanguageServerAddinDir=/path/to/monodevelop-language-server-addin`.
3. The language server:

   ```sh
   npm i -g typescript-language-server typescript
   ```

## Build

```sh
msbuild extensions/vsmac-typescript/Omnia.TypeScript.LanguageServer.Client.csproj \
  -p:Configuration=Release
```

Or open the project in VS for Mac and Build. AddinMaker produces the `.mpack`
in `bin/Omnia.TypeScript` when you use **Pack** from the project menu.

## Install

```sh
"/Applications/Visual Studio.app/Contents/MacOS/vstool" \
  run /Applications/Visual\ Studio.app/Contents/Resources/lib/monodevelop/bin/vstool.exe \
  setup pack bin/Omnia.TypeScript/Omnia.TypeScript.LanguageServer.Client.dll
```

Then install the generated `.mpack` from **Visual Studio → Extensions →
Manage Extensions → Install from file**, and restart the IDE.

If the server is not on PATH, launch VS for Mac with:

```sh
OMNIA_TYPESCRIPT_SERVER="/usr/local/bin/typescript-language-server" \
  open -a "Visual Studio"
```

## Limits

- The addin cannot target modern .NET; the host cannot load it. Treat this as a
  maintenance bridge, not the long-term path.
- `OMNIA_WORKSPACE` can pin tsserver's workspace root; otherwise it uses the
  IDE process working directory.
- New language features belong in the server, so VS Code and VS for Mac stay in
  sync.
