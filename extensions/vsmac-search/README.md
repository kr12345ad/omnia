# Omnia Search for Visual Studio for Mac

An Omnia category for the IDE's existing **Search solution** box. It is not a
floating window and does not replace the toolbar search. The IDE owns the search
field and results popup; this addin contributes ranked results and runs the
selected item.

- **Categories:** `Cases` (tests), `Tasks` (package scripts), `Commands`
  (build/test-all/git). Names are configurable, not hardcoded.
- **Tags:** `test`/`case`/`spec`, `task`/`script`, `build`/`git`, plus `run`
  across all three.
- **Target host:** Visual Studio for Mac 17.6.14, .NET 7 addin host
- **Entry points:** `CasesSearchCategory`, `TasksSearchCategory`,
  `CommandsSearchCategory`, registered at `/MonoDevelop/Ide/SearchCategories`

## Category names

Resolution order:

1. Environment: `OMNIA_SEARCH_CASES_NAME`, `OMNIA_SEARCH_TASKS_NAME`,
   `OMNIA_SEARCH_COMMANDS_NAME`.
2. `~/.config/omnia/search-categories.conf`, one `key=value` per line
   (`cases=Scenarios`).
3. Defaults: `Cases`, `Tasks`, `Commands`.
- **How to open:** use the IDE's existing **Search solution** box. There is no
  separate menu item, floating window, or keybinding; the category appears
  alongside the built-in search providers.

## What it indexes

The index is built lazily on the first search and cached for about five
seconds. It scans each open workspace root and skips heavy/generated
directories such as `node_modules`, `.git`, `dist`, `build`, `out`, `bin`,
`obj`, `coverage`, `Pods`, `Library`, and `target`.

1. **Package scripts**: every script in every `package.json` becomes a `task`
   entry. The package directory is the working directory.
2. **Test files**: files whose names contain `.test.` or `.spec.` become
   `test file` entries.
3. **Literal test names**: `test('...')`, `it('...')`, and the
   `.only`/`.skip`/`.todo`/`.concurrent`/`.failing` modifiers are recognized
   with a small regex. Skipped and todo tests are not indexed.
4. **Framework detection**: `bun:test` imports mark a test as Bun; `node:test`
   imports mark it as Node. Otherwise a Bun lockfile marks the package as Bun.
   Unknown tests prefer Bun when it is installed, then Node.
5. **Workspace commands**: build, rebuild, run all tests, and git status.

This is deliberately a lightweight scanner, not a JavaScript parser. Dynamic
test names, `test.each` tables, and helper-generated tests fall back to a
file-level entry.

## Intent grammar

The IDE parses `tag:pattern` before the category sees it. The same verbs are
also accepted with a space because a plain `test foo` arrives as one pattern
string with no tag.

| Input | Intent | Result |
| --- | --- | --- |
| `test checkout` | test | Tests and test files matching `checkout` |
| `test:checkout` | test | Same, using the tag syntax |
| `task build` | task | Package scripts matching `build` |
| `task:build` | task | Same, using the tag syntax |
| `run checkout` | run | Tasks, tests, and commands matching `checkout` |
| `run:checkout` | run | Same, using the tag syntax |
| `build` | build | Build workspace command |
| `rebuild` | rebuild | Rebuild workspace command |
| `run tests` / `test all` | test all | Run all tests command |
| `git status` / `status` / `git:` | git | Git status command |
| anything else | plain | Fuzzy match across all entries |

`npm run build` and `bun run build` are accepted as task intent and normalize
to the script name `build`.

## Scoring

Matching is lexical and deterministic:

- exact title, title prefix, and title substring bonuses;
- per-token title and subtitle/keyword containment;
- a character-subsequence fallback on the title only;
- intent filtering and a small command/task/test ordering tie-break.

There are **no embeddings, no vector search, no language model, and no network
calls**. The category does not claim semantic search; it uses intent verbs,
synonyms, and fuzzy token scoring.

## Execution

Selecting a result starts one child process with `ProcessStartInfo.ArgumentList`
and `UseShellExecute = false`. User input is never concatenated into a shell
command.

- `test <name>`: `bun test -t "<escaped name>" <file>` in the package
  directory, or `node --test --test-name-pattern "<escaped name>" <file>` for
  Node tests.
- `task <name>`: `bun run <script>` or `npm run <script>` in the package
  directory.
- `build` / `rebuild`: the root package's `build` script, otherwise
  `dotnet build` on a root `.sln`/`.slnx` (`--no-incremental` for rebuild).
- `run tests`: the root `test` script, otherwise `bun test`, otherwise
  `node --test`.
- `git status`: `git status --short --branch`.

Output is captured for up to 120 seconds, then shown in a `MessageService`
dialog with the command, directory, exit status, and up to about 8000
characters of stdout/stderr. A timeout kills the process tree.

## Robustness

- No workspace: the category reports no results and does not throw.
- No Bun or Node: the affected result says the runner is missing, and
  activating it shows install/path hints instead of crashing.
- No Git: the git result shows an install hint.
- The addin does not depend on `gh` at all.
- Missing or malformed `package.json` files contribute no scripts; file and
  test detection continue.
- Indexing has directory/file/test-name caps so a very large workspace cannot
  stall the search box indefinitely.

Tool lookup checks `OMNIA_BUN_PATH`, `OMNIA_NODE_PATH`, `OMNIA_NPM_PATH`,
`OMNIA_GIT_PATH`, and `OMNIA_DOTNET_PATH`, then `PATH`, then common Homebrew,
Bun, nvm, fnm, Volta, asdf, and system locations.

## Limits

- Test discovery is a literal regex scan, not a JavaScript parser. Dynamic
  names, `test.each`, and helper-generated tests fall back to a file-level
  entry.
- Only Bun and npm are used to run package scripts. A pnpm/yarn-only workspace
  falls back to npm, which may not reproduce its intended script environment.
- Only Bun and Node test runners are supported. Other runners are expected to
  be wrapped by a package `test` script.
- The index is intentionally capped; very large monorepos may omit deep files
  or extra test names.

## Build and package

```sh
cd extensions/vsmac-search
/usr/local/share/dotnet/dotnet build Omnia.Search.csproj -c Release
./pack.sh
```

`pack.sh` writes `bin/Release/net7.0/addin.info` and produces
`bin/Release/net7.0/Omnia.Search.0.1.mpack`. Install with:

```sh
"/Applications/Visual Studio.app/Contents/MacOS/vstool" setup install \
  "/Users/krishnaarajesh/omnia/extensions/vsmac-search/bin/Release/net7.0/Omnia.Search.0.1.mpack"
```

The addin is not installed by this repository's build. Restarting Visual Studio
for Mac is left to the owner.

## Files

- `OmniaSearchCategory.cs`: SearchCategory implementation, result activation,
  output messages, cache.
- `SearchIndex.cs`: workspace scan, package/test entries, commands, matching.
- `SearchModel.cs`: entry and package model.
- `IntentParser.cs`: tag and space-prefix grammar.
- `FuzzyMatcher.cs`: lexical scoring.
- `TestSourceParser.cs`: literal test-name extraction.
- `PackageJsonReader.cs`: scripts, package name, package manager detection.
- `WorkspaceLocator.cs`: workspace root discovery.
- `ToolResolver.cs`: Bun/Node/npm/Git/dotnet lookup.
- `CommandRunner.cs`: argument-list process execution, capture, timeout.
- `Properties/Manifest.addin.xml`: SearchCategories extension.
- `Properties/AddinInfo.cs`: addin metadata and Core/Ide 17.6 dependencies.
- `pack.sh`: build, addin.info, mpack.
