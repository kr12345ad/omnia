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

Use the IDE's existing **Search solution** box. There is no separate menu item,
floating window, or keybinding; the category appears alongside the built-in
search providers.

## Coverage matrix

The index is built lazily on the first search and cached for about five
seconds. It scans each open workspace root and skips heavy/generated
directories such as `node_modules`, `.git`, `dist`, `build`, `out`, `bin`,
`obj`, `target`, `Pods`, `Library`, `.venv`, `vendor`, and `__pycache__`.

| Language | Test file discovery | Cases extracted | Project markers | Runner |
| --- | --- | --- | --- | --- |
| JavaScript/TypeScript | `.test.` / `.spec.` files, `test/`, `tests/`, `__tests__/` | `test('...')`, `it('...')` and `.only`/`.skip`/`.todo`/`.concurrent`/`.failing` | `package.json` | Bun, Node, Jest, Vitest, Mocha |
| Python | `test_*.py`, `*_test.py`, `test/`, `tests/` | `def test_*`, `class Test*`, `unittest.TestCase` classes | `pyproject.toml`, `setup.cfg`, `pytest.ini` | pytest |
| Rust | all `.rs` files (inline unit tests), `tests/` | `#[test]`, `#[tokio::test]`, `#[async_std::test]`, `#[actix_rt::test]`, `#[rstest]`, `fn` | `Cargo.toml` | cargo test |
| C/C++ | `CMakeLists.txt`, test-like `.c`/`.cc`/`.cpp`/`.cxx`/headers, `test/`, `tests/` | CTest `add_test(NAME ...)`, GoogleTest `TEST`/`TEST_F`/`TEST_P`, Catch2 and doctest `TEST_CASE`, Boost.Test `BOOST_AUTO_TEST_CASE` | `CMakeLists.txt` | ctest |
| Java | `src/test/**`, `*Test.java`, `*Tests.java`, `*IT.java`, `*Spec.java` | JUnit `@Test`, `@ParameterizedTest`, `@RepeatedTest`, `@TestFactory`, `@TestTemplate` | `build.gradle`, `build.gradle.kts`, `pom.xml` | Gradle, Maven |
| Kotlin | `src/test/**`, `*Test.kt`, `*Tests.kt`, `*Spec.kt` | JUnit `@Test` on `fun`, including backtick names | `build.gradle`, `build.gradle.kts`, `pom.xml` | Gradle, Maven |
| Swift | `Tests/**`, `*Tests.swift`, `*Test.swift` | XCTest `func test...`, Swift Testing `@Test` | `Package.swift` | swift test |
| C# | test projects, `*Test.cs`, `*Tests.cs`, `*Spec.cs` | NUnit `[Test]`/`[TestCase]`, xUnit `[Fact]`/`[Theory]`, MSTest `[TestMethod]` | `*.csproj`, `*.sln`/`*.slnx` | dotnet test |
| F# | test projects, `*Test.fs`, `*Tests.fs` | NUnit `[<Test>]`, xUnit `[<Fact>]`/`[<Theory>]`, MSTest `[<TestMethod>]` | `*.fsproj`, `*.sln`/`*.slnx` | dotnet test |
| Go | `*_test.go` | `func Test...` (`TestMain` excluded) | `go.mod` | go test |
| Ruby | `*_spec.rb`, `*_test.rb`, `spec/`, `test/` | RSpec `it`/`specify`/`describe`/`context`, Minitest `def test_` | `Gemfile`, `.rspec` | RSpec, Minitest |
| PHP | `*Test.php`, `test/`, `tests/` | PHPUnit `function test...`, `#[Test]`, `/** @test */` | `composer.json` | PHPUnit |

Each test file also gets a file-level entry, so a file with dynamic,
table-driven, or generated test names remains runnable. Case subtitles include
the language, relative file and line, and project label, for example:

```
python test - tests/test_math.py:4 - billing-service (services/billing)
rust test - src/lib.rs:12 - fixture_rust
c/c++ test - tests/math_test.cpp:3 - fixture_cpp
```

Project roots are the nearest language-appropriate marker above each test file,
so nested Python/Rust/Java/Swift/.NET projects run in their own directory
instead of the workspace root. `package.json` scripts still appear as `task`
entries.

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
| anything else | plain | Fuzzy match across all entries, all languages |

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
command. Regex-based filters are escaped, and every test name remains one
argument, so names containing spaces or shell-looking text cannot inject a
command.

| Runner | Case command | File-level command |
| --- | --- | --- |
| Bun | `bun test -t "<escaped name>" <file>` | `bun test <file>` |
| Node | `node --test --test-name-pattern "<escaped name>" <file>` | `node --test <file>` |
| Jest | `jest -t "<escaped name>" <file>` (local `node_modules/.bin/jest` preferred) | `jest <file>` |
| Vitest | `vitest run -t "<escaped name>" <file>` (local binary preferred) | `vitest run <file>` |
| Mocha | `mocha --grep "<escaped name>" <file>` (local binary preferred) | `mocha <file>` |
| pytest | `python3 -m pytest -q -k "<name>"` in the project directory | `python3 -m pytest -q <relative file>` |
| cargo | `cargo test <name>` | `cargo test` |
| ctest | `ctest --output-on-failure -R "<escaped name>"` in the build directory | `ctest --output-on-failure` |
| Gradle | `./gradlew test --tests "<name>"` (or `gradle`) | `./gradlew test --tests "<class>"` |
| Maven | `mvn -Dtest=<name> test` (or `./mvnw`) | `mvn -Dtest=<class> test` |
| Swift | `swift test --filter <name>` | `swift test --filter <class>` |
| .NET | `dotnet test --filter "<name>"` | `dotnet test --filter "<class>"` |
| Go | `go test -run ^<escaped name>$ ./...` | `go test ./...` |
| RSpec | `bundle exec rspec -e "<name>"` (or `rspec`) | `bundle exec rspec <file>` |
| Minitest | `ruby -Itest <file> -n <name>` | `ruby -Itest <file>` |
| PHPUnit | `vendor/bin/phpunit --filter "<name>"` (or `phpunit`) | `vendor/bin/phpunit <file>` |

CTest uses `build`, `cmake-build-debug`, `cmake-build-release`,
`out/build`, or `.build` when present. If no build directory exists, the result
shows a hint instead of running ctest from the source directory.

`run tests` detects the root project type and runs its test command:
`Cargo.toml` → `cargo test`, Python markers → `python3 -m pytest -q`,
`CMakeLists.txt` → ctest in the build directory, Gradle/Maven, Swift,
`go.mod` → `go test ./...`, Ruby, PHPUnit, .NET, then Bun/Node as a fallback.
A root `package.json` test script still wins.

`build` / `rebuild` use the root package's `build` script, otherwise
`dotnet build` on a root `.sln`/`.slnx` (`--no-incremental` for rebuild).

Output is captured for up to 120 seconds, then shown in a `MessageService`
dialog with the command, directory, exit status, and up to about 8000
characters of stdout/stderr. A timeout kills the process tree.

## Tool lookup

Tool lookup checks explicit overrides, then `PATH`, then common Homebrew,
Cargo, Go, pyenv, rbenv, SDKMAN, Bun, nvm, fnm, Volta, asdf, .NET, and system
locations:

| Tool | Override |
| --- | --- |
| Bun / Node / npm | `OMNIA_BUN_PATH` / `OMNIA_NODE_PATH` / `OMNIA_NPM_PATH` |
| Git / dotnet | `OMNIA_GIT_PATH` / `OMNIA_DOTNET_PATH` |
| Python 3 / pytest | `OMNIA_PYTHON_PATH` |
| cargo / ctest / cmake | `OMNIA_CARGO_PATH` / `OMNIA_CTEST_PATH` / `OMNIA_CMAKE_PATH` |
| gradle / mvn | `OMNIA_GRADLE_PATH` / `OMNIA_MAVEN_PATH` |
| swift / go | `OMNIA_SWIFT_PATH` / `OMNIA_GO_PATH` |
| ruby / bundle / rspec | `OMNIA_RUBY_PATH` / `OMNIA_BUNDLE_PATH` / `OMNIA_RSPEC_PATH` |
| php / phpunit | `OMNIA_PHP_PATH` / `OMNIA_PHPUNIT_PATH` |

## Fixtures

`tests/Omnia.Search.Fixtures` is a console harness that links the pure addin
sources and creates temporary workspaces for every supported language. It
asserts discovery, project-root selection, subtitles, runner kind, executable,
arguments, working directory, and missing-tool hints.

It also runs real commands when the toolchain exists:

- Python: `python3 -m pytest -q -k test_add`
- Rust: `cargo test test_add`
- JavaScript: `bun test -t adds <file>`

Run it with:

```sh
cd extensions/vsmac-search
./tests/run.sh
```

The harness uses `dotnet` from `PATH`, or `/usr/local/share/dotnet/dotnet` when
the GUI-style PATH does not include the SDK.

## Robustness and limits

- No workspace: the category reports no results and does not throw.
- Missing runner: the affected result says which tool is missing and how to
  install or point to it; activation shows the hint instead of crashing.
- No Git: the git result shows an install hint.
- The addin does not depend on `gh` at all.
- Missing or malformed `package.json` files contribute no scripts; file and
  test detection continue.
- Indexing has directory/file/test-name caps so a very large workspace cannot
  stall the search box indefinitely.
- Test discovery is a set of literal regex scanners, not full language parsers.
  Dynamic names, generated tests, and table-driven tests fall back to a
  file-level entry.
- CTest needs a configured build directory; CMake configure/build is not
  performed by the addin.
- Test-all uses root-level project markers; nested projects can still be run
  case-by-case from their own Cases entries.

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
  runner dispatch, output messages, cache.
- `SearchIndex.cs`: workspace scan, project/test entries, commands, matching.
- `SearchModel.cs`: entry, package, language, runner, and command-data models.
- `TestSourceParser.cs`: literal test-name extraction for every language.
- `TestFileClassifier.cs`: test-file and language classification.
- `TestProjectLocator.cs`: nearest project marker resolution.
- `TestCommandBuilder.cs`: runner kind → executable + ArgumentList.
- `IntentParser.cs`: tag and space-prefix grammar.
- `FuzzyMatcher.cs`: lexical scoring.
- `PackageJsonReader.cs`: scripts, package name, dependencies, manager detection.
- `WorkspaceLocator.cs`: workspace root discovery.
- `ToolResolver.cs`: tool lookup and PATH construction.
- `CommandRunner.cs`: argument-list process execution, capture, timeout.
- `tests/Omnia.Search.Fixtures`: multi-language fixture harness.
- `Properties/Manifest.addin.xml`: SearchCategories extension.
- `Properties/AddinInfo.cs`: addin metadata and Core/Ide 17.6 dependencies.
- `pack.sh`: build, addin.info, mpack.
