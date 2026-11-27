# Extensions

Omnia workspaces are TypeScript, so the modern extension path is VS Code; the
Visual Studio for Mac bridge exists because that IDE is still installed here.

| Extension | IDE | Status | Language engine |
| --- | --- | --- | --- |
| `vscode-omnia-typescript` | VS Code 1.90+ | Modern, maintained | `typescript-language-server` (tsserver) |
| `vscode-omnia-file-icons` | VS Code 1.5+ | Modern, theme-only | file-icons/vscode (MIT), monochrome default |
| `vsmac-typescript` | VS for Mac 17.x | Legacy bridge, frozen host | same server, same engine |
| `vsmac-file-icons` | VS for Mac 17.x | Legacy bridge | monochrome icons for the Solution pad |
| `vsmac-bun-tests` | VS for Mac 17.x | Legacy bridge | Bun/Node test detection in the Tests pad |

## Why VS for Mac is a bridge, not a target

Visual Studio for Mac was retired in 2024. Its addin host is MonoDevelop 8.1 on
Mono/.NET Framework 4.7.2 — it cannot load .NET 8/9/10 assemblies. "Modernizing"
it means moving the *editor* to VS Code (or VS 2026 on Windows), not porting the
addin. The bridge keeps the IDE usable with modern TypeScript while that
migration happens.

## One server, both IDEs

`typescript-language-server --stdio` wraps `tsserver`, the same engine behind
VS Code's built-in TS/JS IntelliSense. That is the practical backport: instead
of reimplementing VS Code's extension, both clients speak LSP to the same
server.

Install once:

```sh
npm i -g typescript-language-server typescript
```

The VS Code extension uses `omnia.typescript.serverPath` when set, otherwise
PATH. The VS for Mac addin uses `OMNIA_TYPESCRIPT_SERVER`, otherwise PATH.

## Adding more extensions

- Prefer VS Code extensions for new IDE work: TypeScript, one folder per
  extension, `bun run build` (esbuild), package with `vsce`.
- Keep language features in a language server, not in the client. A second IDE
  then only needs a thin client.
- VS for Mac addins are C#/Mono.Addins and need the AddinMaker + LSP client
  addin; treat them as maintenance-only.
