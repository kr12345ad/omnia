using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;

namespace Omnia.Search
{
	/// <summary>
	/// Builds the candidate list used by the Search solution box. It scans
	/// package scripts, test files, and project markers for every supported
	/// language; there is no editor or AppKit work here, so it can run on a
	/// worker thread.
	/// </summary>
	public sealed class SearchIndex
	{
		const int MaxDirectories = 4000;
		const int MaxDepth = 12;
		const int MaxTestFiles = 1600;
		const int MaxTestNames = 5000;
		const int MaxPackageFiles = 200;
		const int MaxProjectMarkers = 600;
		const int MaxFileTextBytes = 512 * 1024;

		static readonly Regex BunTestImport = new Regex (
			@"(?:from\s*|require\s*\(\s*)['""]bun:test['""]",
			RegexOptions.Compiled);
		static readonly Regex NodeTestImport = new Regex (
			@"(?:from\s*|require\s*\(\s*)['""]node:test['""]",
			RegexOptions.Compiled);
		static readonly Regex VitestImport = new Regex (
			@"(?:from\s*|require\s*\(\s*)['""]vitest['""]",
			RegexOptions.Compiled);
		static readonly Regex JestImport = new Regex (
			@"(?:from\s*|require\s*\(\s*)['""]@jest/globals['""]",
			RegexOptions.Compiled);
		static readonly Regex CSharpFactAttribute = new Regex (
			@"\[\s*(?:Fact|Theory)\b",
			RegexOptions.Compiled);
		static readonly Regex CSharpTestMethodAttribute = new Regex (
			@"\[\s*TestMethod\b",
			RegexOptions.Compiled);
		static readonly Regex CSharpNUnitAttribute = new Regex (
			@"\[\s*(?:Test|TestCase|TestCaseSource)\b",
			RegexOptions.Compiled);
		static readonly Regex FSharpFactAttribute = new Regex (
			@"\[\s*<\s*(?:Fact|Theory)\b",
			RegexOptions.Compiled);
		static readonly Regex FSharpNUnitAttribute = new Regex (
			@"\[\s*<\s*(?:Test|TestCase)\b",
			RegexOptions.Compiled);

		public List<SearchEntry> Entries { get; private set; } = new List<SearchEntry> ();
		public List<string> Roots { get; private set; } = new List<string> ();
		public string Summary { get; private set; } = "";
		public bool Truncated { get; private set; }

		public static SearchIndex Empty (string summary)
		{
			return new SearchIndex { Summary = summary ?? "" };
		}

		public static SearchIndex Build (IReadOnlyList<string> roots, CancellationToken token)
		{
			var index = new SearchIndex ();
			if (roots != null) {
				foreach (var root in roots) {
					if (!string.IsNullOrEmpty (root) && Directory.Exists (root))
						PathUtil.AddUnique (index.Roots, Path.GetFullPath (root));
				}
			}

			if (index.Roots.Count == 0) {
				index.Summary = "No workspace open.";
				return index;
			}

			var watch = Stopwatch.StartNew ();
			try {
				var packageJsons = new List<string> ();
				var markers = new List<ProjectMarker> ();
				var testFiles = new List<string> ();
				var truncated = false;

				foreach (var root in index.Roots) {
					token.ThrowIfCancellationRequested ();
					Walk (root, token, packageJsons, markers, testFiles, ref truncated);
				}

				packageJsons = Deduplicate (packageJsons);
				testFiles = Deduplicate (testFiles);

				var packages = new Dictionary<string, PackageInfo> (StringComparer.Ordinal);
				foreach (var packageJson in packageJsons) {
					token.ThrowIfCancellationRequested ();
					var package = PackageJsonReader.Read (packageJson);
					if (!string.IsNullOrEmpty (package.Directory) && !packages.ContainsKey (package.Directory))
						packages[package.Directory] = package;
				}

				var projectMarkers = new ProjectMarkerIndex ();
				foreach (var marker in markers)
					projectMarkers.Add (marker);

				var entries = new List<SearchEntry> ();

				var packageDirectories = new List<string> (packages.Keys);
				packageDirectories.Sort (StringComparer.OrdinalIgnoreCase);
				foreach (var directory in packageDirectories) {
					token.ThrowIfCancellationRequested ();
					var package = packages[directory];
					var root = FindRootForPath (directory, index.Roots);
					var packageLabel = PackageLabel (package, root);
					foreach (var script in package.Scripts) {
						var entry = new SearchEntry {
							Kind = EntryKind.Task,
							Action = EntryAction.RunScript,
							Title = script.Name,
							Subtitle = PathUtil.Truncate (script.Command, 90) + " - " + packageLabel,
							Keywords = "task script run npm bun " + package.Name + " " + script.Name + " " + script.Command,
							WorkingDirectory = package.Directory,
							ScriptName = script.Name,
							PackageManager = package.Manager
						};
						entry.Finish ();
						entries.Add (entry);
					}
				}

				var testCount = 0;
				foreach (var testFile in testFiles) {
					token.ThrowIfCancellationRequested ();
					var root = FindRootForPath (testFile, index.Roots);
					var language = TestFileClassifier.DetectLanguage (testFile);
					if (language == TestLanguage.Unknown)
						continue;

					var isCmake = TestFileClassifier.IsCMakeLists (testFile);
					var marker = projectMarkers.Find (testFile, root, language);
					var projectDirectory = marker != null ? marker.Directory : root;
					var package = FindPackage (testFile, packages, root);
					var relativeRoot = PathUtil.Relative (root, testFile);
					var relativeProject = PathUtil.Relative (projectDirectory, testFile);
					var content = ReadTextLimited (testFile, MaxFileTextBytes);
					var cases = isCmake
						? TestSourceParser.ParseCmake (content)
						: TestSourceParser.Parse (content, language);
					var likelyTestFile = TestFileClassifier.IsLikelyTestFile (testFile, root);
					if (cases.Count == 0 && !likelyTestFile)
						continue;

					var framework = DetectFramework (content, language, package, testFile, isCmake);
					var runner = DetectRunner (language, framework, marker, projectDirectory, testFile);
					var buildDirectory = runner == TestRunnerKind.CTest
						? TestCommandBuilder.FindBuildDirectory (projectDirectory)
						: "";
					var workingDirectory = runner == TestRunnerKind.CTest && !string.IsNullOrEmpty (buildDirectory)
						? buildDirectory
						: (language == TestLanguage.JavaScript && package != null ? package.Directory : projectDirectory);
					var packageLabel = ProjectLabel (marker, root, package, projectDirectory);
					var languageLabel = ProjectMarkerIndex.LanguageLabel (language);
					var languageKeywords = ProjectMarkerIndex.LanguageKeywords (language);
					var frameworkLabel = TestCommandBuilder.FrameworkLabel (framework);
					var runnerLabel = TestCommandBuilder.RunnerLabel (runner);
					var className = TestFileClassifier.ClassName (testFile);

					var fileEntry = new SearchEntry {
						Kind = EntryKind.TestFile,
						Action = EntryAction.RunTestFile,
						Title = relativeRoot,
						Subtitle = languageLabel + " test file - " + relativeRoot + " - " + packageLabel,
						Keywords = "test spec file " + languageKeywords + " " + frameworkLabel + " " +
							runnerLabel + " " + relativeRoot + " " + packageLabel,
						WorkingDirectory = workingDirectory,
						FilePath = testFile,
						Framework = framework,
						Language = language,
						Runner = runner,
						TestCommand = new TestCommandData {
							Runner = runner,
							ProjectDirectory = projectDirectory,
							RelativeFile = relativeProject,
							ClassName = className,
							BuildDirectory = buildDirectory,
							FileLevel = true
						}
					};
					fileEntry.Finish ();
					entries.Add (fileEntry);

					foreach (var testCase in cases) {
						if (testCase.IsSkipped || testCase.IsTodo)
							continue;
						if (testCount >= MaxTestNames) {
							truncated = true;
							break;
						}

						var runName = string.IsNullOrEmpty (testCase.RunName) ? testCase.Name : testCase.RunName;
						var testEntry = new SearchEntry {
							Kind = EntryKind.Test,
							Action = EntryAction.RunTest,
							Title = testCase.Name,
							Subtitle = languageLabel + " test - " + relativeRoot + ":" + testCase.Line + " - " + packageLabel,
							Keywords = "test spec case " + languageKeywords + " " + frameworkLabel + " " +
								runnerLabel + " " + testCase.Name + " " + relativeRoot + " " + packageLabel,
							WorkingDirectory = workingDirectory,
							FilePath = testFile,
							TestName = runName,
							Framework = framework,
							Language = language,
							Runner = runner,
							TestCommand = new TestCommandData {
								Runner = runner,
								ProjectDirectory = projectDirectory,
								RelativeFile = relativeProject,
								TestName = runName,
								ClassName = className,
								BuildDirectory = buildDirectory,
								FileLevel = false
							}
						};
						testEntry.Finish ();
						entries.Add (testEntry);
						testCount++;
					}
				}

				var primaryRoot = index.Roots[0];
				var rootLabel = PathUtil.RootName (primaryRoot);
				entries.InsertRange (0, new[] {
					SearchEntry.Command ("Build workspace", "build script or dotnet solution - " + rootLabel, EntryAction.Build, primaryRoot, "build compile"),
					SearchEntry.Command ("Rebuild workspace", "full build - " + rootLabel, EntryAction.Rebuild, primaryRoot, "rebuild recompile clean build"),
					SearchEntry.Command ("Run all tests", "package test script or detected runner (pytest, cargo, ctest, gradle, maven, swift, dotnet, go, rspec, phpunit, bun, node) - " + rootLabel, EntryAction.TestAll, primaryRoot, "test tests all run"),
					SearchEntry.Command ("Git status", "git status --short --branch - " + rootLabel, EntryAction.GitStatus, primaryRoot, "git status changes")
				});

				index.Entries = entries;
				index.Truncated = truncated;
				index.Summary = BuildSummary (index, watch.ElapsedMilliseconds);
				return index;
			} catch (OperationCanceledException) {
				throw;
			} catch (Exception ex) {
				index.Summary = "Indexing failed: " + ex.Message;
				return index;
			}
		}

		public static List<SearchEntry> Match (SearchIndex index, ParsedQuery query, int maxResults, EntryKind[] kinds = null)
		{
			var result = new List<SearchEntry> ();
			if (index == null || index.Entries.Count == 0)
				return result;

			var scored = new List<ScoredEntry> ();
			foreach (var entry in index.Entries) {
				if (kinds != null && Array.IndexOf (kinds, entry.Kind) < 0)
					continue;
				if (!MatchesIntent (entry, query.Intent))
					continue;
				var score = FuzzyMatcher.Score (query.Argument, entry);
				if (score > 0)
					scored.Add (new ScoredEntry { Entry = entry, Score = score });
			}

			scored.Sort ((left, right) => {
				var byScore = right.Score.CompareTo (left.Score);
				if (byScore != 0)
					return byScore;
				var byIntent = IntentRank (left.Entry, query.Intent).CompareTo (IntentRank (right.Entry, query.Intent));
				if (byIntent != 0)
					return byIntent;
				var byKind = KindRank (left.Entry.Kind).CompareTo (KindRank (right.Entry.Kind));
				if (byKind != 0)
					return byKind;
				return string.Compare (left.Entry.Title, right.Entry.Title, StringComparison.OrdinalIgnoreCase);
			});

			var count = Math.Min (Math.Max (1, maxResults), scored.Count);
			for (int i = 0; i < count; i++)
				result.Add (scored[i].Entry);
			return result;
		}

		static bool MatchesIntent (SearchEntry entry, SearchIntent intent)
		{
			switch (intent) {
			case SearchIntent.Test:
				return entry.Kind == EntryKind.Test || entry.Kind == EntryKind.TestFile;
			case SearchIntent.Task:
				return entry.Kind == EntryKind.Task;
			case SearchIntent.Run:
				return entry.Kind == EntryKind.Task || entry.Kind == EntryKind.Test ||
					entry.Kind == EntryKind.TestFile || entry.Kind == EntryKind.Command;
			case SearchIntent.Build:
				return entry.Action == EntryAction.Build || entry.Action == EntryAction.Rebuild;
			case SearchIntent.Rebuild:
				return entry.Action == EntryAction.Rebuild || entry.Action == EntryAction.Build;
			case SearchIntent.TestAll:
				return entry.Action == EntryAction.TestAll;
			case SearchIntent.GitStatus:
				return entry.Action == EntryAction.GitStatus;
			default:
				return true;
			}
		}

		static int IntentRank (SearchEntry entry, SearchIntent intent)
		{
			if (intent == SearchIntent.Build)
				return entry.Action == EntryAction.Build ? 0 : 1;
			if (intent == SearchIntent.Rebuild)
				return entry.Action == EntryAction.Rebuild ? 0 : 1;
			return 0;
		}

		static int KindRank (EntryKind kind)
		{
			switch (kind) {
			case EntryKind.Command: return 0;
			case EntryKind.Task: return 1;
			case EntryKind.Test: return 2;
			case EntryKind.TestFile: return 3;
			default: return 4;
			}
		}

		static void Walk (
			string root,
			CancellationToken token,
			List<string> packageJsons,
			List<ProjectMarker> markers,
			List<string> testFiles,
			ref bool truncated)
		{
			var stack = new Stack<DirectoryWork> ();
			stack.Push (new DirectoryWork { Path = root, Depth = 0 });
			var directoriesVisited = 0;

			while (stack.Count > 0) {
				token.ThrowIfCancellationRequested ();
				if (directoriesVisited >= MaxDirectories) {
					truncated = true;
					break;
				}

				var current = stack.Pop ();
				directoriesVisited++;

				string[] subdirectories;
				try {
					subdirectories = Directory.GetDirectories (current.Path);
				} catch {
					subdirectories = Array.Empty<string> ();
				}

				foreach (var subdirectory in subdirectories) {
					if (current.Depth >= MaxDepth) {
						truncated = true;
						continue;
					}
					var name = PathUtil.FileName (subdirectory);
					if (ShouldSkipDirectory (name))
						continue;
					try {
						var attributes = File.GetAttributes (subdirectory);
						if ((attributes & FileAttributes.ReparsePoint) != 0)
							continue;
					} catch {
						continue;
					}
					stack.Push (new DirectoryWork { Path = subdirectory, Depth = current.Depth + 1 });
				}

				string[] directoryFiles;
				try {
					directoryFiles = Directory.GetFiles (current.Path);
				} catch {
					directoryFiles = Array.Empty<string> ();
				}

				foreach (var file in directoryFiles) {
					token.ThrowIfCancellationRequested ();
					var name = PathUtil.FileName (file);
					ProjectMarkerKind markerKind;
					if (IsMarkerFile (name, out markerKind)) {
						if (markers.Count < MaxProjectMarkers)
							markers.Add (CreateMarker (file, markerKind));
						else
							truncated = true;
					}
					if (name.Equals ("package.json", StringComparison.OrdinalIgnoreCase)) {
						if (packageJsons.Count < MaxPackageFiles)
							packageJsons.Add (file);
						else
							truncated = true;
					}
					if (TestFileClassifier.IsCandidate (file, root)) {
						if (testFiles.Count < MaxTestFiles)
							testFiles.Add (file);
						else
							truncated = true;
					}
				}
			}
		}

		static bool IsMarkerFile (string name, out ProjectMarkerKind kind)
		{
			kind = ProjectMarkerKind.PackageJson;
			if (name.Equals ("package.json", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.PackageJson;
				return true;
			}
			if (name.Equals ("pyproject.toml", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.PyProject;
				return true;
			}
			if (name.Equals ("setup.cfg", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.SetupCfg;
				return true;
			}
			if (name.Equals ("pytest.ini", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.PytestIni;
				return true;
			}
			if (name.Equals ("Cargo.toml", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.Cargo;
				return true;
			}
			if (name.Equals ("CMakeLists.txt", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.CMake;
				return true;
			}
			if (name.Equals ("build.gradle", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.Gradle;
				return true;
			}
			if (name.Equals ("build.gradle.kts", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.GradleKts;
				return true;
			}
			if (name.Equals ("pom.xml", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.Maven;
				return true;
			}
			if (name.Equals ("Package.swift", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.SwiftPackage;
				return true;
			}
			if (name.EndsWith (".csproj", StringComparison.OrdinalIgnoreCase) ||
			    name.EndsWith (".fsproj", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.DotnetProject;
				return true;
			}
			if (name.EndsWith (".sln", StringComparison.OrdinalIgnoreCase) ||
			    name.EndsWith (".slnx", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.DotnetSolution;
				return true;
			}
			if (name.Equals ("go.mod", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.GoMod;
				return true;
			}
			if (name.Equals ("Gemfile", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.Gemfile;
				return true;
			}
			if (name.Equals (".rspec", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.RSpecConfig;
				return true;
			}
			if (name.Equals ("composer.json", StringComparison.OrdinalIgnoreCase)) {
				kind = ProjectMarkerKind.Composer;
				return true;
			}
			return false;
		}

		static ProjectMarker CreateMarker (string file, ProjectMarkerKind kind)
		{
			var directory = PathUtil.DirectoryName (file);
			var name = PathUtil.RootName (directory);
			if (kind == ProjectMarkerKind.DotnetProject) {
				var fileName = PathUtil.FileName (file);
				var extension = Path.GetExtension (fileName);
				if (!string.IsNullOrEmpty (extension))
					name = fileName.Substring (0, fileName.Length - extension.Length);
			}
			return new ProjectMarker {
				Kind = kind,
				Path = file,
				Directory = directory,
				Name = name
			};
		}

		static bool ShouldSkipDirectory (string name)
		{
			if (string.IsNullOrEmpty (name))
				return true;
			var lower = name.ToLowerInvariant ();
			if (lower.StartsWith ("cmake-build-", StringComparison.Ordinal))
				return true;
			switch (lower) {
			case ".git":
			case ".svn":
			case ".hg":
			case ".vs":
			case ".idea":
			case ".gradle":
			case ".next":
			case ".nuxt":
			case ".cache":
			case ".turbo":
			case ".parcel-cache":
			case ".venv":
			case ".pytest_cache":
			case ".mypy_cache":
			case ".ruff_cache":
			case ".swiftpm":
			case ".build":
			case "__pycache__":
			case "node_modules":
			case "bower_components":
			case "vendor":
			case "pods":
			case "deriveddata":
			case "bin":
			case "obj":
			case "dist":
			case "build":
			case "out":
			case "target":
			case "coverage":
			case "test-results":
			case "playwright-report":
			case "allure-results":
			case "htmlcov":
			case "library":
			case "temp":
			case "logs":
				return true;
			default:
				return false;
			}
		}

		static string ReadTextLimited (string path, int maxBytes)
		{
			try {
				var file = new FileInfo (path);
				if (!file.Exists || file.Length > maxBytes)
					return null;
				return File.ReadAllText (path);
			} catch {
				return null;
			}
		}

		static TestFramework DetectFramework (string content, TestLanguage language, PackageInfo package, string testFile, bool isCmake)
		{
			if (isCmake)
				return TestFramework.CTest;
			var text = content ?? "";
			switch (language) {
			case TestLanguage.JavaScript:
				if (BunTestImport.IsMatch (text))
					return TestFramework.Bun;
				if (NodeTestImport.IsMatch (text))
					return TestFramework.Node;
				if (VitestImport.IsMatch (text) || text.IndexOf ("vitest", StringComparison.OrdinalIgnoreCase) >= 0)
					return TestFramework.Vitest;
				if (JestImport.IsMatch (text) || text.IndexOf ("jest.", StringComparison.OrdinalIgnoreCase) >= 0)
					return TestFramework.Jest;
				if (package != null) {
					if (package.HasDependency ("vitest"))
						return TestFramework.Vitest;
					if (package.HasDependency ("jest"))
						return TestFramework.Jest;
					if (package.HasDependency ("mocha"))
						return TestFramework.Mocha;
					if (package.Manager == PackageManager.Bun)
						return TestFramework.Bun;
				}
				return TestFramework.Unknown;
			case TestLanguage.Python:
				if (text.IndexOf ("unittest", StringComparison.OrdinalIgnoreCase) >= 0 ||
				    text.IndexOf ("TestCase", StringComparison.Ordinal) >= 0)
					return TestFramework.Unittest;
				return TestFramework.Pytest;
			case TestLanguage.Rust:
				return TestFramework.Cargo;
			case TestLanguage.Cpp:
				if (text.IndexOf ("BOOST_", StringComparison.Ordinal) >= 0)
					return TestFramework.BoostTest;
				if (text.IndexOf ("TEST_CASE", StringComparison.Ordinal) >= 0) {
					if (text.IndexOf ("doctest", StringComparison.OrdinalIgnoreCase) >= 0)
						return TestFramework.Doctest;
					return TestFramework.Catch2;
				}
				if (text.IndexOf ("TEST(", StringComparison.Ordinal) >= 0 ||
				    text.IndexOf ("TEST_F(", StringComparison.Ordinal) >= 0 ||
				    text.IndexOf ("TEST_P(", StringComparison.Ordinal) >= 0)
					return TestFramework.GoogleTest;
				return TestFramework.CTest;
			case TestLanguage.Java:
				return TestFramework.JUnit;
			case TestLanguage.Kotlin:
				return TestFramework.KotlinJUnit;
			case TestLanguage.Swift:
				if (text.IndexOf ("import Testing", StringComparison.Ordinal) >= 0 ||
				    text.IndexOf ("@Test", StringComparison.Ordinal) >= 0)
					return TestFramework.SwiftTesting;
				return TestFramework.XCTest;
			case TestLanguage.CSharp:
				if (CSharpFactAttribute.IsMatch (text))
					return TestFramework.XUnit;
				if (CSharpTestMethodAttribute.IsMatch (text))
					return TestFramework.MSTest;
				if (CSharpNUnitAttribute.IsMatch (text))
					return TestFramework.NUnit;
				return TestFramework.Unknown;
			case TestLanguage.FSharp:
				if (FSharpFactAttribute.IsMatch (text))
					return TestFramework.XUnit;
				if (FSharpNUnitAttribute.IsMatch (text))
					return TestFramework.NUnit;
				return TestFramework.Unknown;
			case TestLanguage.Go:
				return TestFramework.GoTest;
			case TestLanguage.Ruby:
				if (IsRSpecFile (testFile) || text.IndexOf ("RSpec", StringComparison.Ordinal) >= 0 ||
				    text.IndexOf ("describe", StringComparison.Ordinal) >= 0)
					return TestFramework.RSpec;
				return TestFramework.Minitest;
			case TestLanguage.Php:
				return TestFramework.PhpUnit;
			default:
				return TestFramework.Unknown;
			}
		}

		static TestRunnerKind DetectRunner (
			TestLanguage language,
			TestFramework framework,
			ProjectMarker marker,
			string projectDirectory,
			string testFile)
		{
			switch (language) {
			case TestLanguage.JavaScript:
				switch (framework) {
				case TestFramework.Bun: return TestRunnerKind.Bun;
				case TestFramework.Node: return TestRunnerKind.Node;
				case TestFramework.Jest: return TestRunnerKind.Jest;
				case TestFramework.Vitest: return TestRunnerKind.Vitest;
				case TestFramework.Mocha: return TestRunnerKind.Mocha;
				default: return TestRunnerKind.Unknown;
				}
			case TestLanguage.Python:
				return TestRunnerKind.Pytest;
			case TestLanguage.Rust:
				return TestRunnerKind.Cargo;
			case TestLanguage.Cpp:
				return TestRunnerKind.CTest;
			case TestLanguage.Java:
			case TestLanguage.Kotlin:
				if (marker != null && marker.Kind == ProjectMarkerKind.Maven)
					return TestRunnerKind.Maven;
				if (marker != null && (marker.Kind == ProjectMarkerKind.Gradle || marker.Kind == ProjectMarkerKind.GradleKts))
					return TestRunnerKind.Gradle;
				if (File.Exists (Path.Combine (projectDirectory, "build.gradle")) ||
				    File.Exists (Path.Combine (projectDirectory, "build.gradle.kts")) ||
				    File.Exists (Path.Combine (projectDirectory, "gradlew")))
					return TestRunnerKind.Gradle;
				if (File.Exists (Path.Combine (projectDirectory, "pom.xml")))
					return TestRunnerKind.Maven;
				return TestRunnerKind.Gradle;
			case TestLanguage.Swift:
				return TestRunnerKind.Swift;
			case TestLanguage.CSharp:
			case TestLanguage.FSharp:
				return TestRunnerKind.Dotnet;
			case TestLanguage.Go:
				return TestRunnerKind.Go;
			case TestLanguage.Ruby:
				if (framework == TestFramework.RSpec || IsRSpecFile (testFile) ||
				    (marker != null && marker.Kind == ProjectMarkerKind.RSpecConfig))
					return TestRunnerKind.RSpec;
				return TestRunnerKind.Minitest;
			case TestLanguage.Php:
				return TestRunnerKind.PhpUnit;
			default:
				return TestRunnerKind.Unknown;
			}
		}

		static bool IsRSpecFile (string testFile)
		{
			if (string.IsNullOrEmpty (testFile))
				return false;
			var normalized = testFile.Replace ('\\', '/').ToLowerInvariant ();
			return normalized.EndsWith ("_spec.rb", StringComparison.Ordinal) ||
				normalized.IndexOf ("/spec/", StringComparison.Ordinal) >= 0;
		}

		static PackageInfo FindPackage (string file, Dictionary<string, PackageInfo> packages, string root)
		{
			var directory = PathUtil.DirectoryName (file);
			while (!string.IsNullOrEmpty (directory)) {
				PackageInfo package;
				if (packages.TryGetValue (directory, out package))
					return package;
				if (PathUtil.Same (directory, root))
					break;
				var parent = PathUtil.DirectoryName (directory);
				if (string.IsNullOrEmpty (parent) || string.Equals (parent, directory, StringComparison.Ordinal))
					break;
				directory = parent;
			}
			return null;
		}

		static string FindRootForPath (string path, IReadOnlyList<string> roots)
		{
			string best = null;
			foreach (var root in roots) {
				if (PathUtil.Same (path, root) || PathUtil.IsUnder (path, root)) {
					if (best == null || root.Length > best.Length)
						best = root;
				}
			}
			return best ?? (roots.Count > 0 ? roots[0] : PathUtil.DirectoryName (path));
		}

		static string PackageLabel (PackageInfo package, string root)
		{
			if (package == null)
				return PathUtil.RootName (root);
			var name = string.IsNullOrEmpty (package.Name) ? PathUtil.FileName (package.Directory) : package.Name;
			var relative = PathUtil.Relative (root, package.Directory);
			if (string.IsNullOrEmpty (relative) || relative == ".")
				return name;
			return name + " (" + relative + ")";
		}

		static string ProjectLabel (ProjectMarker marker, string root, PackageInfo package, string projectDirectory)
		{
			if (marker == null)
				return PathUtil.RootName (root);
			var name = package != null && !string.IsNullOrEmpty (package.Name)
				? package.Name
				: marker.Name;
			if (string.IsNullOrEmpty (name))
				name = PathUtil.RootName (projectDirectory);
			var relative = PathUtil.Relative (root, marker.Directory);
			if (string.IsNullOrEmpty (relative) || relative == "." ||
			    string.Equals (name, relative, StringComparison.OrdinalIgnoreCase))
				return name;
			return name + " (" + relative + ")";
		}

		static List<string> Deduplicate (List<string> values)
		{
			var result = new List<string> ();
			var seen = new HashSet<string> (PathUtil.Comparer);
			foreach (var value in values) {
				if (!string.IsNullOrEmpty (value) && seen.Add (value))
					result.Add (value);
			}
			return result;
		}

		static string BuildSummary (SearchIndex index, long elapsedMilliseconds)
		{
			int tasks = 0, tests = 0, testFiles = 0, commands = 0;
			var languages = new HashSet<TestLanguage> ();
			foreach (var entry in index.Entries) {
				switch (entry.Kind) {
				case EntryKind.Task: tasks++; break;
				case EntryKind.Test:
					tests++;
					if (entry.Language != TestLanguage.Unknown)
						languages.Add (entry.Language);
					break;
				case EntryKind.TestFile:
					testFiles++;
					if (entry.Language != TestLanguage.Unknown)
						languages.Add (entry.Language);
					break;
				case EntryKind.Command: commands++; break;
				}
			}

			var summary = "Indexed " + index.Entries.Count + " entries (" +
				tasks + " tasks, " + tests + " tests, " + testFiles + " test files, " +
				commands + " commands";
			if (languages.Count > 0)
				summary += ", " + languages.Count + " languages";
			summary += ") in " + elapsedMilliseconds + " ms";
			if (index.Truncated)
				summary += " - index capped for speed";
			return summary;
		}

		sealed class DirectoryWork
		{
			public string Path { get; set; } = "";
			public int Depth { get; set; }
		}

		sealed class ScoredEntry
		{
			public SearchEntry Entry { get; set; }
			public int Score { get; set; }
		}
	}
}
