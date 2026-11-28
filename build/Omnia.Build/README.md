# Building Omnia from Visual Studio

Visual Studio cannot build a Bun + Electron + Capacitor workspace directly.
`omnia.sln` wraps it: a single MSBuild project (`Omnia.Build.csproj`) runs the
real Bun toolchain and surfaces its output in the VS build window and Error
List. The other solution folders are "Solution Items" for browsing — they are
not separate projects.

## Requirements

- Visual Studio 2022 with the **.NET desktop development** workload (MSBuild +
  .NET SDK). The wrapper targets **net7.0** by default because VS for Mac 17.6
  ships .NET 7; pass `-p:TargetFramework=net10.0` on a modern SDK.
- [Bun](https://bun.sh) 1.3+ on `PATH` (`bun --version` in a terminal).
- Optional, for Android: JDK 21 and the Android SDK.
- Optional, for Windows packaging: the Windows build tools electron-builder
  expects (it downloads the rest).

## Open and build

1. `File → Open → Project/Solution…` → `omnia.sln`.
2. Pick `Debug` (dev channel) or `Release` (prod channel).
3. `Build → Build Solution` (Ctrl+Shift+B).

What a build runs by default:

| Step | Command | Toggle |
| --- | --- | --- |
| Install | `bun install` | `BunRestore=false` to skip |
| App typecheck | `bun run typecheck` in `packages/app` | `BuildApp=false` |
| App bundle | `bun run build` in `packages/app` | `BuildApp=false` |
| Omnia typecheck | `bun run typecheck` in `packages/omnia` | `BuildOmnia=false` |
| Desktop bundle | `bun run --cwd packages/desktop build` | `BuildDesktop=false` |
| OpenCode node bundle | `bun run script/build-node.ts` | `BuildOpenCode=true` |
| Mobile web bundle | `bun run build` in `packages/mobile` | `BuildMobile=true` |
| Mobile APK | `bun run copy`, `cap sync`, `gradlew assembleDebug` | `BuildMobile=true` |
| Tests | `bun test` in `packages/app` | `RunTests=true` |

Toggle them in the MSBuild property grid or on the command line:

```bat
msbuild omnia.sln /p:Configuration=Debug /p:BuildMobile=true
msbuild omnia.sln /p:RunTests=true
```

## Extra targets

```bat
msbuild build\Omnia.Build\Omnia.Build.csproj /t:RunDesktop
msbuild build\Omnia.Build\Omnia.Build.csproj /t:PackageDesktop
msbuild build\Omnia.Build\Omnia.Build.csproj /t:TestAll
```

- `RunDesktop` starts `bun run dev:desktop` (electron-vite dev server).
- `PackageDesktop` runs electron-builder for the current OS (`package:win` on
  Windows).
- `TestAll` runs the app, omnia, and desktop suites.

`Clean Solution` removes the real outputs (`packages/*/out`, `dist`, `www`),
not just .NET intermediates.

## Caveats

- This is a wrapper, not a native port. IntelliSense for TypeScript still comes
  from VS Code / the TypeScript language server, not VS.
- A failed Bun step fails the solution build. If Bun is missing from the VS
  environment, fix `PATH` or set `Bun` to its absolute path:
  `msbuild omnia.sln /p:Bun="C:\Users\you\.bun\bin\bun.exe"`.
- Mobile/Android and macOS packaging are not meaningful on Windows; leave
  `BuildMobile` off unless the SDK is installed.
