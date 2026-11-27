# Bun / Node Tests for Visual Studio for Mac

This addin fills the Visual Studio for Mac **Tests** pad with Bun and Node.js tests. It does not open a terminal and does not use VS Code's Test Explorer. It registers a MonoDevelop `ITestProvider`, builds a `UnitTest`/`UnitTestGroup` tree, and runs `bun test`, `node --test`, or the package's own test script when the pad's **Run**, **Run All**, or **Stop** buttons are used.

The important case is a web/JS solution with no C# project. The built-in `SystemTestProvider` returns `null` when a solution has no .NET tests; this provider then claims the solution, scans its directory, and populates the pad. No `DotNetProject` is required.

## Host compatibility

VS for Mac 17.x has two addin generations:

| Host | Runtime | Project to use |
| --- | --- | --- |
| VS for Mac 17.6.x | .NET 7 addin host, `Microsoft.VisualStudioMac.Sdk` | `Omnia.BunNodeTests.csproj` |
| VS for Mac 17.0-17.5 / MonoDevelop 8.1 | Mono / .NET Framework 4.7.2, AddinMaker | `Omnia.BunNodeTests.Legacy.csproj` |

The test-provider API (`ITestProvider`, `UnitTest`, `UnitTestGroup`, `UnitTestResult`, `TestContext`) is the same in both generations. Two small differences are handled with `#if NETFRAMEWORK`:

- 8.1's `ITestProgressMonitor` has `BeginTest`/`EndTest`; 17.6 has `ReportTestResult`.
- 8.1's `UnitTest` exposes `SourceCodeLocation`; 17.6 exposes `GetSourceCodeLocationAsync`.

The 17.6 project was compiled in this workspace with `dotnet` 7 against the installed VS for Mac 17.6.14 assemblies. The legacy net472 project could not be compiled here because no Mono/msbuild/csc is installed; it follows the 8.1 source API and is meant for AddinMaker inside 17.0-17.5.

## How the pad discovers and runs the tests

Registration is the standard MonoDevelop unit-testing extension point:

```xml
<Extension path="/MonoDevelop/UnitTesting/TestProviders">
  <Class id="OmniaBunNodeTestProvider" class="Omnia.BunNodeTests.BunNodeTestProvider" />
</Extension>
```

`UnitTestService` listens to that extension point and calls `ITestProvider.CreateUnitTest(WorkspaceObject)` for each object the Tests pad walks: `Workspace`, `Solution`, `SolutionFolder`, and `Project`. Returning `null` lets the next provider try.

The run path is:

```
Tests pad Run / Run All
  -> UnitTestService.RunTest(s)
  -> TestSession
  -> UnitTest.Run(TestContext)
  -> our UnitTestGroup.OnRun / UnitTest.OnRun
  -> BunNodeTestRunner
  -> ProcessRunner (bun test / node --test / npm test)
  -> TAP or JUnit parser
  -> UnitTestResult + RegisterResult
```

The Stop button cancels the session's `CancellationToken`. `ProcessRunner` registers on `TestContext.Monitor.CancellationToken` and kills the runner process (the whole process tree on .NET 7; only the direct process on net472).

### Tree shape

```
Solution or Project (Bun/Node)
  package (package.json name or directory)
    src/math.test.ts
      adds
      subtracts
      (file)          <- fallback when no literal test names were found
    package with a test script but no framework runner
      npm test        <- one script node; the script is run at the package root
```

Framework mode runs one process per test file. Script mode runs one process per package. This is slower than one `bun test` for the whole repo, but it gives each file/package a working directory and a clear result boundary.

## Detection

The detector walks the project/solution/folder root and skips `node_modules`, `.git`, `dist`, `build`, `coverage`, `.next`, `bin`, `obj`, and similar generated directories. It does not follow hidden directories.

Test files are recognized by:

- `*.test.js|jsx|mjs|cjs|ts|tsx|mts|cts`
- `*.spec.js|jsx|mjs|cjs|ts|tsx|mts|cts`
- `*_test.*` / `*_spec.*` with the same extensions
- files under `__tests__/`, `test/`, `tests/`, `spec/`, or `specs/` when they contain `test(`, `it(`, `describe(`, `bun:test`, or `node:test`
- literal `test(`/`it(` calls or `bun:test`/`node:test` imports in a candidate file (one that already matches a test filename pattern or lives under a test directory); these confirm the candidate and choose the runner

Supporting signals:

- `package.json` with a non-empty `scripts.test` (the default npm `"no test specified"` placeholder is ignored)
- `bun.lock` or `bun.lockb`
- `node_modules`
- `bun:test` / `node:test` imports

`node_modules` and lock files are not enough on their own: they never create an empty test group. A group appears only when a test file or a real test script is found.

### Runner selection (Auto)

1. `bun:test` import -> `bun test`.
2. `node:test` import -> `node --test`.
3. `package.json` script starts with `bun test` -> `bun test`.
4. `package.json` script starts with `node --test` -> `node --test`.
5. Other test script (Jest, Vitest, Mocha, etc.) -> `npm test` (or `bun run test` when a Bun lock is present or npm is unavailable). The script is run at the package root.
6. `bun.lock`/`bun.lockb` -> `bun test`.
7. TypeScript test files, Bun available, and no `node_modules` -> `bun test`.
8. Otherwise -> `node --test`.

Override the choice with `runner=` in the settings file. `runner=bun`/`node` forces per-file framework mode; `runner=npm`/`bun-script` forces package script mode. When Auto sees a `bun:test`/`node:test` import it prefers the framework runner and does not run the package script; force script mode with `runner=npm` or `runner=bun-script` if the script does required setup.

## Settings

There is no GTK/Xwt preferences panel. VS for Mac 17.0-17.5 use the GTK `OptionsPanel` API while 17.6 uses native view controllers, so a single panel implementation cannot compile against both. Settings are plain text and work on every 17.x host.

Files, lowest to highest precedence:

1. built-in defaults
2. `~/.config/omnia/bun-node-tests.conf`
3. `<project root>/.omnia-bun-node-tests.conf`
4. environment variables

Example:

```ini
# ~/.config/omnia/bun-node-tests.conf
runner=auto
extraArgs=--timeout 15000
bunPath=/Users/me/.bun/bin/bun
nodePath=/opt/homebrew/bin/node
npmPath=/opt/homebrew/bin/npm
timeoutSeconds=0
maxSearchDepth=8
```

Keys:

| Key | Values |
| --- | --- |
| `runner` | `auto`, `bun`, `node`, `npm`, `bun-script` |
| `extraArgs` | raw arguments appended to the runner command |
| `bunPath` / `nodePath` / `npmPath` | absolute executable paths |
| `timeoutSeconds` | `0` disables the timeout; otherwise kills the runner |
| `maxSearchDepth` | directory depth for detection, default `8` |

Environment variables: `OMNIA_BUN_NODE_RUNNER`, `OMNIA_BUN_NODE_ARGS`, `OMNIA_BUN_PATH`, `OMNIA_NODE_PATH`, `OMNIA_NPM_PATH`, `OMNIA_BUN_NODE_TIMEOUT`, `OMNIA_BUN_NODE_MAX_DEPTH`.

VS for Mac launched from Finder does not inherit a login shell's PATH. The addin searches PATH plus `~/.bun/bin`, `~/.volta/bin`, `~/.nvm/versions/node/*/bin`, `~/.fnm/...`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, and `/usr/bin`. If the runner still is not found, set the path explicitly.

`extraArgs` is appended raw. If it contains `--reporter`, the addin does not add its own Bun JUnit reporter, and Bun results fall back to console parsing.

## Build

### VS for Mac 17.6 (.NET 7)

```sh
dotnet build extensions/vsmac-bun-tests/Omnia.BunNodeTests.csproj -c Release
```

This uses `Microsoft.VisualStudioMac.Sdk` 17.5.0 and resolves `MonoDevelop.UnitTesting` from the installed IDE. To make an `.mpack`:

```sh
dotnet build extensions/vsmac-bun-tests/Omnia.BunNodeTests.csproj -c Release -t:PackageAddin
```

or, from the build output:

```sh
"/Applications/Visual Studio.app/Contents/MacOS/vstool" \
  setup pack "$PWD/bin/Release/net7.0/Omnia.BunNodeTests.dll" \
  -d:"$PWD/bin/Release/net7.0"
```

### VS for Mac 17.0-17.5 / MonoDevelop 8.1 (net472, AddinMaker)

1. Install **AddinMaker** in VS for Mac.
2. Open `Omnia.BunNodeTests.Legacy.csproj`.
3. Restore `packages.config` (NuGet package `MonoDevelop.Addins` 0.4.7).
4. If your IDE is not at the default location, set `MDBinDir` and `MDProfileVersion`:
   ```sh
   msbuild Omnia.BunNodeTests.Legacy.csproj \
     -p:MDBinDir="/Applications/Visual Studio.app/Contents/Resources/lib/monodevelop/bin/" \
     -p:MDProfileVersion=8.1
   ```
5. Build/Pack from VS for Mac. AddinMaker produces the `.mpack`.

Do not use the legacy project against 17.6 and expect a net472 addin to load in the .NET 7 host; use the modern project there.

## Install (verified)

```sh
./pack.sh
"/Applications/Visual Studio.app/Contents/MacOS/vstool" setup install "$PWD/bin/Release/net7.0/Omnia.BunNodeTests.0.1.mpack"
```

Restart Visual Studio for Mac afterwards. `vstool setup list` should show
`[Enabled] Omnia.BunNodeTests`.

## Install (manual)

```sh
"/Applications/Visual Studio.app/Contents/MacOS/vstool" \
  setup install -y "$PWD/bin/Release/net7.0/Omnia.BunNodeTests.0.1.mpack"
```

Or use **Visual Studio -> Extensions -> Manage Extensions -> Install from file**, then restart VS for Mac.

After restart, open a solution that contains the JS/TS files. The **Tests** pad should show `Solution (Bun/Node)` or `Project (Bun/Node)` with package/file/case nodes. If it does not, check **View -> Pads -> Tests** and the IDE log for `Omnia Bun/Node tests`.

### JS-only solutions

The pad is populated from `IdeApp.Workspace.Items`, so there must be an open solution or workspace item. A solution with no C# project is fine, including an empty `.sln` with a solution folder that points at the JS directory. A bare folder opened without a solution/workspace item may produce no root node because the host never calls providers for it; that is a host limitation, not a detection failure.

## Limitations and compromises

- **Bun has no TAP reporter.** Node uses `node --test --test-reporter=tap` and the TAP parser. Bun runs use `--reporter=junit` because Bun's console reporter omits passing tests. JUnit is written at the end of the run, so per-test results are applied when the file finishes, not live. Console output is streamed to the results pad.
- **Bun's JUnit reporter omits assertion messages.** The pad shows pass/fail/skip and the console output; a failed case gets a generic message and a synthetic source frame. The detailed assertion text is in the file's console output.
- **Node version.** `--test-reporter=tap` requires Node 18.17+ (or a Node version whose default non-TTY reporter is TAP). Older Node versions may need `runner=node` with adjusted `extraArgs`, or a Node upgrade.
- **Per-file processes.** Framework mode starts one runner per file. This is intentional for working directories and result boundaries, but it is slower than a single repo-wide `bun test`.
- **Static case discovery is heuristic.** Only literal `test('name')` / `it('name')` calls are parsed. `test.each`, computed names, helper-generated tests, and names built by concatenation fall back to the file-level `(file)` node or appear only in the file aggregate. `describe` blocks are not modeled as tree levels; cases are flat within a file.
- **Duplicate names.** Cases with the same name are deduplicated in the tree, but a name filter can still match more than one runner test. The first unused matching result is assigned.
- **Mixed .NET/JS projects.** Providers are tried in order. If a .NET test provider (NUnit/xUnit/VsTest) claims a project first, the JS group for that project will not appear. A JS-only solution is not claimed by those providers and works. A solution with .NET tests plus loose JS files at the solution root may not show the loose files because the built-in solution group wins for the solution; project-level JS tests still appear.
- **Solution folders are left to the built-in solution group.** Their nested projects are still handled individually. JS files sitting directly in a solution folder (not inside a project) are found in a JS-only solution because the solution itself is scanned, but may be missed in a mixed solution that also has .NET tests.
- **Build before run.** `UnitTestService` may build the owning `IBuildTarget` before running when the IDE preference is enabled. `OnBuild` is a no-op here, but the service builds owner objects directly. A pure JS solution has nothing to build; a mixed .NET project may build first.
- **Stop on net472** kills only the direct runner process, not its descendants. The .NET 7 build uses `Kill(entireProcessTree: true)`.
- **No live per-test status.** The host's test session is synchronous; console lines stream, but TAP/JUnit results are parsed and registered at file completion. This is a deliberate simplification.
- **Source navigation.** Cases and files expose a source location. Failure results get a synthetic NUnit-style stack frame so the host's "Go to failure" parser can find the file/line; the raw runner stack follows.

## Troubleshooting

- **The Tests pad is still empty.** Confirm a solution/workspace is open (not just a loose folder) and that the folder contains `package.json`/test files. Check that the addin is enabled under **Extensions -> Manage Extensions**, then look for `Omnia Bun/Node tests` in the IDE log.
- **The group appears but has no cases.** The static parser only understands literal `test('name')`/`it('name')`. Use the `(file)` node, or rely on the file/package aggregate. Dynamic tests are still executed.
- **`bun`/`node`/`npm` was not found.** Set `bunPath`/`nodePath`/`npmPath` in the settings file or the `OMNIA_*_PATH` environment variables. VS for Mac launched from Finder has a minimal PATH.
- **Only aggregate results, no per-test statuses.** The package is in script mode (`npm test`/`bun run test`), or the runner's output could not be mapped. Force `runner=bun` or `runner=node` for TAP/JUnit per-test results.
- **A mixed .NET/JS project does not show JS tests.** A .NET test provider may have claimed the project first. Put the JS tests in a project/solution that has no .NET test provider, or use a JS-only solution.
- **Bun failures show a generic message.** Bun's JUnit reporter omits assertion text; the detailed output is in the file's console output in the Test Results pad.

## References

- Extension point and provider registration: `MonoDevelop.UnitTesting.addin.xml`, `ITestProvider.cs`, `UnitTestService.cs` in `mono/monodevelop`.
- Test model: `UnitTest.cs`, `UnitTestGroup.cs`, `UnitTestResult.cs`, `TestContext.cs`.
- Reference providers: `xunit/xamarinstudio.xunit` (`SystemTestProvider`, `Manifest.addin.xml`) and `jwosty/MonoDevelop.UnitTests.Expecto`.
- Bun reporters: <https://bun.com/docs/test/reporters>
- Node test runner/TAP: <https://nodejs.org/api/test.html>
