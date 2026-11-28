using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using MonoDevelop.Components.MainToolbar;
using MonoDevelop.Core;
using MonoDevelop.Ide;

namespace Omnia.Search
{
	/// <summary>
	/// Search solution category. The IDE owns the toolbar search box and popup;
	/// this class only supplies ranked results and runs the selected command.
	/// No AppKit, Xwt, or window code lives in this addin.
	/// </summary>
	public class OmniaSearchCategory : SearchCategory
	{
		const int CacheSeconds = 5;
		const int MaxResults = 40;
		const int MaxMessageChars = 8000;

		static readonly object cacheGate = new object ();
		static readonly SemaphoreSlim indexLock = new SemaphoreSlim (1, 1);
		static readonly SemaphoreSlim commandLock = new SemaphoreSlim (1, 1);
		static SearchIndex cache;
		static DateTime cacheTime = DateTime.MinValue;
		static string cacheSignature = "";

		readonly EntryKind[] kinds;
		readonly string[] tags;

		public OmniaSearchCategory (string name, EntryKind[] kinds, string[] tags) : base (name)
		{
			this.kinds = kinds;
			this.tags = tags;
			sortOrder = SearchInSolutionOrder;
		}

		public override string[] Tags {
			get { return tags; }
		}

		public override bool IsValidTag (string tag)
		{
			if (string.IsNullOrEmpty (tag))
				return false;
			foreach (var known in tags) {
				if (string.Equals (known, tag, StringComparison.OrdinalIgnoreCase))
					return true;
			}
			return false;
		}

		public override async Task GetResults (
			ISearchResultCallback searchResultCallback,
			SearchPopupSearchPattern pattern,
			CancellationToken token)
		{
			try {
				var query = IntentParser.Parse (pattern.Tag, pattern.Pattern, pattern.UnparsedPattern);
				var index = await GetIndexAsync (token);
				if (token.IsCancellationRequested)
					return;

				var matches = SearchIndex.Match (index, query, MaxResults, kinds);
				for (int i = 0; i < matches.Count; i++) {
					if (token.IsCancellationRequested)
						return;
					var rank = Math.Max (1, 1000 - i);
					searchResultCallback.ReportResult (new EntrySearchResult (matches[i], query.Argument, rank));
				}
			} catch (OperationCanceledException) {
				// The search box moved on; nothing to report.
			} catch (Exception ex) {
				LoggingService.LogError ("Omnia search failed", ex);
			}
		}

		static async Task<SearchIndex> GetIndexAsync (CancellationToken token)
		{
			var roots = await Runtime.RunInMainThread (WorkspaceLocator.GetRoots);
			if (roots == null || roots.Count == 0)
				return SearchIndex.Empty ("No workspace open.");

			var signature = string.Join ("|", roots.ToArray ());
			lock (cacheGate) {
				if (IsCacheValid (signature))
					return cache;
			}

			await indexLock.WaitAsync (token);
			try {
				lock (cacheGate) {
					if (IsCacheValid (signature))
						return cache;
				}

				var built = await Task.Run (() => SearchIndex.Build (roots, CancellationToken.None));
				lock (cacheGate) {
					cache = built;
					cacheTime = DateTime.UtcNow;
					cacheSignature = signature;
				}
				return built;
			} finally {
				indexLock.Release ();
			}
		}

		static bool IsCacheValid (string signature)
		{
			return cache != null && string.Equals (cacheSignature, signature, StringComparison.Ordinal) &&
				(DateTime.UtcNow - cacheTime).TotalSeconds < CacheSeconds;
		}

		sealed class EntrySearchResult : SearchResult
		{
			readonly SearchEntry entry;

			public EntrySearchResult (SearchEntry entry, string match, int rank)
				: base (match ?? "", entry.Title, rank)
			{
				this.entry = entry;
				Weight = rank;
			}

			public override SearchResultType SearchResultType {
				get { return SearchResultType.Command; }
			}

			public override string PlainText {
				get { return entry.KindLabel + ": " + entry.Title; }
			}

			public override string Description {
				get {
					var description = entry.Subtitle;
					var hint = RunnerHint ();
					if (!string.IsNullOrEmpty (hint))
						description += " - " + hint;
					return description;
				}
			}

			public override string GetMarkupText (bool selected)
			{
				return EscapeForPopup (PlainText);
			}

			public override string GetDescriptionMarkupText ()
			{
				return EscapeForPopup (Description);
			}

			public override bool CanActivate {
				get { return true; }
			}

			public override void Activate ()
			{
				var title = "Omnia: " + entry.KindLabel + " " + entry.Title;
				Task.Run (() => {
					if (!commandLock.Wait (0)) {
						ShowMessage (title, "A command is already running. Wait for it to finish before starting another.");
						return;
					}
					try {
						RunEntry (title);
					} catch (Exception ex) {
						ShowMessage (title, "Could not run the selected item.\n" + ex.Message);
					} finally {
						commandLock.Release ();
					}
				});
			}

			void RunEntry (string title)
			{
				var executable = "";
				var arguments = new List<string> ();
				var hint = "";
				var workingDirectory = entry.WorkingDirectory;

				switch (entry.Action) {
				case EntryAction.RunScript:
					executable = ToolResolver.ScriptRunner (entry.PackageManager);
					if (string.IsNullOrEmpty (executable))
						hint = "bun/npm was not found. Install Bun (https://bun.sh) or Node.js, or set OMNIA_BUN_PATH/OMNIA_NPM_PATH.";
					else {
						arguments.Add ("run");
						arguments.Add (entry.ScriptName);
					}
					break;
				case EntryAction.RunTest:
				case EntryAction.RunTestFile:
					if (entry.Runner == TestRunnerKind.Unknown && IsJavaScriptEntry (entry)) {
						executable = ResolveTestRunner (entry.Framework, out var testIsBun);
						if (string.IsNullOrEmpty (executable)) {
							hint = MissingRunnerMessage (entry.Framework);
						} else if (entry.Action == EntryAction.RunTest && testIsBun) {
							arguments.Add ("test");
							arguments.Add ("-t");
							arguments.Add (Regex.Escape (entry.TestName));
							if (!string.IsNullOrEmpty (entry.FilePath))
								arguments.Add (entry.FilePath);
						} else if (entry.Action == EntryAction.RunTest) {
							arguments.Add ("--test");
							arguments.Add ("--test-name-pattern");
							arguments.Add (Regex.Escape (entry.TestName));
							if (!string.IsNullOrEmpty (entry.FilePath))
								arguments.Add (entry.FilePath);
						} else {
							arguments.Add (testIsBun ? "test" : "--test");
							if (!string.IsNullOrEmpty (entry.FilePath))
								arguments.Add (entry.FilePath);
						}
					} else {
						var command = TestCommandBuilder.Build (entry);
						if (!string.IsNullOrEmpty (command.Hint)) {
							hint = command.Hint;
							break;
						}
						executable = ResolveTestExecutable (command, out hint);
						if (!string.IsNullOrEmpty (executable)) {
							arguments.AddRange (command.Arguments);
							workingDirectory = command.WorkingDirectory;
						}
					}
					break;
				case EntryAction.Build:
					ResolveBuild (entry.WorkingDirectory, false, arguments, out executable, out hint);
					break;
				case EntryAction.Rebuild:
					ResolveBuild (entry.WorkingDirectory, true, arguments, out executable, out hint);
					break;
				case EntryAction.TestAll:
					ResolveTestAll (entry.WorkingDirectory, arguments, out executable, out hint, out workingDirectory);
					break;
				case EntryAction.GitStatus:
					ResolveGitStatus (arguments, out executable, out hint);
					break;
				}

				if (!string.IsNullOrEmpty (hint)) {
					ShowMessage (title, hint);
					return;
				}

				var result = CommandRunner.Run (executable, arguments, workingDirectory);
				ShowMessage (title, BuildMessage (executable, arguments, workingDirectory, result));
			}

			string RunnerHint ()
			{
				switch (entry.Action) {
				case EntryAction.RunScript:
					return string.IsNullOrEmpty (ToolResolver.ScriptRunner (entry.PackageManager))
						? "bun/npm not found; install Bun or Node.js"
						: null;
				case EntryAction.RunTest:
				case EntryAction.RunTestFile:
					if (entry.Runner == TestRunnerKind.Unknown && IsJavaScriptEntry (entry)) {
						if (entry.Framework == TestFramework.Bun && string.IsNullOrEmpty (ToolResolver.Bun))
							return "bun not found; install Bun from https://bun.sh";
						if (entry.Framework == TestFramework.Node && string.IsNullOrEmpty (ToolResolver.Node))
							return "node not found; install Node.js";
						if (entry.Framework == TestFramework.Unknown &&
						    string.IsNullOrEmpty (ToolResolver.Bun) && string.IsNullOrEmpty (ToolResolver.Node))
							return "bun/node not found; install Bun or Node.js";
						return null;
					}
					var command = TestCommandBuilder.Build (entry);
					if (!string.IsNullOrEmpty (command.Hint))
						return command.Hint;
					ResolveTestExecutable (command, out var hint);
					return hint;
				default:
					return null;
				}
			}
		}

		static bool IsJavaScriptEntry (SearchEntry entry)
		{
			if (entry == null)
				return false;
			if (entry.Language == TestLanguage.JavaScript)
				return true;
			if (entry.Language != TestLanguage.Unknown)
				return false;
			return entry.Framework == TestFramework.Bun ||
				entry.Framework == TestFramework.Node ||
				entry.Framework == TestFramework.Jest ||
				entry.Framework == TestFramework.Vitest ||
				entry.Framework == TestFramework.Mocha ||
				entry.Framework == TestFramework.Unknown;
		}

		static string ResolveTestExecutable (TestCommand command, out string hint)
		{
			hint = "";
			if (command == null || string.IsNullOrEmpty (command.Executable)) {
				hint = "No test runner was detected for this test.";
				return null;
			}

			var executable = command.Executable;
			if (IsPathLike (executable)) {
				if (File.Exists (executable))
					return executable;
				hint = "Test runner was not found: " + executable;
				return null;
			}

			switch (command.Runner) {
			case TestRunnerKind.Pytest:
				executable = ToolResolver.Python3;
				break;
			case TestRunnerKind.Cargo:
				executable = ToolResolver.Cargo;
				break;
			case TestRunnerKind.CTest:
				executable = ToolResolver.Ctest;
				break;
			case TestRunnerKind.Gradle:
				executable = ToolResolver.Gradle;
				break;
			case TestRunnerKind.Maven:
				executable = ToolResolver.Maven;
				break;
			case TestRunnerKind.Swift:
				executable = ToolResolver.Swift;
				break;
			case TestRunnerKind.Dotnet:
				executable = ToolResolver.Dotnet;
				break;
			case TestRunnerKind.Go:
				executable = ToolResolver.Go;
				break;
			case TestRunnerKind.RSpec:
				if (string.Equals (command.Executable, "bundle", StringComparison.Ordinal)) {
					executable = ToolResolver.Bundle;
					if (string.IsNullOrEmpty (executable)) {
						executable = ToolResolver.RSpec;
						if (!string.IsNullOrEmpty (executable) && command.Arguments.Count >= 2 &&
						    string.Equals (command.Arguments[0], "exec", StringComparison.Ordinal) &&
						    string.Equals (command.Arguments[1], "rspec", StringComparison.Ordinal)) {
							command.Arguments.RemoveAt (0);
							command.Arguments.RemoveAt (0);
						}
					}
				} else {
					executable = ToolResolver.RSpec;
				}
				break;
			case TestRunnerKind.Minitest:
				executable = ToolResolver.Ruby;
				break;
			case TestRunnerKind.PhpUnit:
				executable = ToolResolver.PhpUnit;
				break;
			case TestRunnerKind.Bun:
				executable = ToolResolver.Bun;
				break;
			case TestRunnerKind.Node:
				executable = ToolResolver.Node;
				break;
			case TestRunnerKind.Jest:
			case TestRunnerKind.Vitest:
			case TestRunnerKind.Mocha:
			default:
				executable = ToolResolver.Resolve (command.Executable);
				break;
			}

			if (string.IsNullOrEmpty (executable))
				hint = MissingTestRunnerMessage (command.Runner);
			return executable;
		}

		static bool IsPathLike (string value)
		{
			if (string.IsNullOrEmpty (value))
				return false;
			return Path.IsPathRooted (value) ||
				value.IndexOf ('/') >= 0 ||
				value.IndexOf ('\\') >= 0;
		}

		static string MissingTestRunnerMessage (TestRunnerKind runner)
		{
			switch (runner) {
			case TestRunnerKind.Bun:
				return "bun was not found. Install Bun from https://bun.sh or set OMNIA_BUN_PATH.";
			case TestRunnerKind.Node:
				return "node was not found. Install Node.js or set OMNIA_NODE_PATH.";
			case TestRunnerKind.Jest:
			case TestRunnerKind.Vitest:
			case TestRunnerKind.Mocha:
				return TestRunnerLabel (runner) + " was not found. Install it in the project (`npm install`) or globally, or add it to PATH.";
			case TestRunnerKind.Pytest:
				return "python3 was not found. Install Python 3 and pytest (`python3 -m pip install pytest`), or set OMNIA_PYTHON_PATH.";
			case TestRunnerKind.Cargo:
				return "cargo was not found. Install Rust from https://rustup.rs or set OMNIA_CARGO_PATH.";
			case TestRunnerKind.CTest:
				return "ctest was not found. Install CMake or set OMNIA_CTEST_PATH.";
			case TestRunnerKind.Gradle:
				return "gradle was not found and no ./gradlew exists. Install Gradle, add the wrapper, or set OMNIA_GRADLE_PATH.";
			case TestRunnerKind.Maven:
				return "mvn was not found and no ./mvnw exists. Install Maven or set OMNIA_MAVEN_PATH.";
			case TestRunnerKind.Swift:
				return "swift was not found. Install Xcode command line tools or set OMNIA_SWIFT_PATH.";
			case TestRunnerKind.Dotnet:
				return "dotnet was not found. Install the .NET SDK or set OMNIA_DOTNET_PATH.";
			case TestRunnerKind.Go:
				return "go was not found. Install Go or set OMNIA_GO_PATH.";
			case TestRunnerKind.RSpec:
				return "bundle/rspec was not found. Install Ruby and Bundler, run `bundle install`, or set OMNIA_BUNDLE_PATH/OMNIA_RSPEC_PATH.";
			case TestRunnerKind.Minitest:
				return "ruby was not found. Install Ruby or set OMNIA_RUBY_PATH.";
			case TestRunnerKind.PhpUnit:
				return "phpunit was not found. Run `composer install`, install PHPUnit, or set OMNIA_PHPUNIT_PATH.";
			default:
				return "No test runner was detected for this test.";
			}
		}

		static string TestRunnerLabel (TestRunnerKind runner)
		{
			return TestCommandBuilder.RunnerLabel (runner);
		}

		static string ResolveTestRunner (TestFramework framework, out bool isBun)
		{
			var bun = ToolResolver.Bun;
			var node = ToolResolver.Node;
			if (framework == TestFramework.Bun) {
				isBun = true;
				return bun;
			}
			if (framework == TestFramework.Node) {
				isBun = false;
				return node;
			}
			if (!string.IsNullOrEmpty (bun)) {
				isBun = true;
				return bun;
			}
			isBun = false;
			return node;
		}

		static string MissingRunnerMessage (TestFramework framework)
		{
			if (framework == TestFramework.Bun)
				return "bun was not found. This test imports bun:test; install Bun from https://bun.sh or set OMNIA_BUN_PATH.";
			if (framework == TestFramework.Node)
				return "node was not found. This test imports node:test; install Node.js or set OMNIA_NODE_PATH.";
			return "Neither bun nor node was found. Install Bun (https://bun.sh) or Node.js, or set OMNIA_BUN_PATH/OMNIA_NODE_PATH.";
		}

		static void ResolveBuild (string root, bool rebuild, List<string> arguments, out string executable, out string hint)
		{
			executable = "";
			hint = "";

			var package = ReadRootPackage (root);
			var hasBuildScript = package != null && !string.IsNullOrEmpty (package.BuildScript);
			if (hasBuildScript) {
				executable = ToolResolver.ScriptRunner (package.Manager);
				if (!string.IsNullOrEmpty (executable)) {
					arguments.Add ("run");
					arguments.Add ("build");
					return;
				}
			}

			var solution = FindFirstSolution (root);
			var dotnet = ToolResolver.Dotnet;
			if (!string.IsNullOrEmpty (solution) && !string.IsNullOrEmpty (dotnet)) {
				executable = dotnet;
				arguments.Add ("build");
				if (rebuild)
					arguments.Add ("--no-incremental");
				arguments.Add (solution);
				return;
			}

			hint = hasBuildScript
				? "A build script exists, but bun/npm was not found. Install Bun (https://bun.sh) or Node.js, or set OMNIA_BUN_PATH/OMNIA_NPM_PATH."
				: "No build script in the root package.json and no solution file at the workspace root.";
		}

		static void ResolveTestAll (
			string root,
			List<string> arguments,
			out string executable,
			out string hint,
			out string workingDirectory)
		{
			executable = "";
			hint = "";
			workingDirectory = root;

			var package = ReadRootPackage (root);
			if (package != null && !string.IsNullOrEmpty (package.TestScript)) {
				executable = ToolResolver.ScriptRunner (package.Manager);
				if (!string.IsNullOrEmpty (executable)) {
					arguments.Add ("run");
					arguments.Add ("test");
					return;
				}
			}

			if (File.Exists (Path.Combine (root, "Cargo.toml"))) {
				executable = ToolResolver.Cargo;
				if (string.IsNullOrEmpty (executable)) {
					hint = MissingTestRunnerMessage (TestRunnerKind.Cargo);
					return;
				}
				arguments.Add ("test");
				return;
			}

			if (HasAnyFile (root, "pyproject.toml", "setup.cfg", "pytest.ini")) {
				executable = ToolResolver.Python3;
				if (string.IsNullOrEmpty (executable)) {
					hint = MissingTestRunnerMessage (TestRunnerKind.Pytest);
					return;
				}
				arguments.Add ("-m");
				arguments.Add ("pytest");
				arguments.Add ("-q");
				return;
			}

			if (File.Exists (Path.Combine (root, "CMakeLists.txt"))) {
				var buildDirectory = TestCommandBuilder.FindBuildDirectory (root);
				if (string.IsNullOrEmpty (buildDirectory)) {
					hint = "CMake project found, but no build directory exists. Configure and build first (for example: cmake -S . -B build && cmake --build build).";
					return;
				}
				executable = ToolResolver.Ctest;
				if (string.IsNullOrEmpty (executable)) {
					hint = MissingTestRunnerMessage (TestRunnerKind.CTest);
					return;
				}
				arguments.Add ("--output-on-failure");
				workingDirectory = buildDirectory;
				return;
			}

			if (File.Exists (Path.Combine (root, "build.gradle")) ||
			    File.Exists (Path.Combine (root, "build.gradle.kts")) ||
			    File.Exists (Path.Combine (root, "gradlew"))) {
				var wrapper = Path.Combine (root, "gradlew");
				executable = File.Exists (wrapper) ? wrapper : ToolResolver.Gradle;
				if (string.IsNullOrEmpty (executable)) {
					hint = MissingTestRunnerMessage (TestRunnerKind.Gradle);
					return;
				}
				arguments.Add ("test");
				return;
			}

			if (File.Exists (Path.Combine (root, "pom.xml"))) {
				var wrapper = Path.Combine (root, "mvnw");
				executable = File.Exists (wrapper) ? wrapper : ToolResolver.Maven;
				if (string.IsNullOrEmpty (executable)) {
					hint = MissingTestRunnerMessage (TestRunnerKind.Maven);
					return;
				}
				arguments.Add ("test");
				return;
			}

			if (File.Exists (Path.Combine (root, "Package.swift"))) {
				executable = ToolResolver.Swift;
				if (string.IsNullOrEmpty (executable)) {
					hint = MissingTestRunnerMessage (TestRunnerKind.Swift);
					return;
				}
				arguments.Add ("test");
				return;
			}

			if (File.Exists (Path.Combine (root, "go.mod"))) {
				executable = ToolResolver.Go;
				if (string.IsNullOrEmpty (executable)) {
					hint = MissingTestRunnerMessage (TestRunnerKind.Go);
					return;
				}
				arguments.Add ("test");
				arguments.Add ("./...");
				return;
			}

			if (File.Exists (Path.Combine (root, "Gemfile")) || File.Exists (Path.Combine (root, ".rspec"))) {
				if (File.Exists (Path.Combine (root, "Gemfile"))) {
					executable = ToolResolver.Bundle;
					if (string.IsNullOrEmpty (executable)) {
						hint = MissingTestRunnerMessage (TestRunnerKind.RSpec);
						return;
					}
					arguments.Add ("exec");
					arguments.Add ("rspec");
				} else {
					executable = ToolResolver.RSpec;
					if (string.IsNullOrEmpty (executable)) {
						hint = MissingTestRunnerMessage (TestRunnerKind.RSpec);
						return;
					}
				}
				return;
			}

			if (File.Exists (Path.Combine (root, "composer.json"))) {
				var local = Path.Combine (root, "vendor", "bin", "phpunit");
				executable = File.Exists (local) ? local : ToolResolver.PhpUnit;
				if (string.IsNullOrEmpty (executable)) {
					hint = MissingTestRunnerMessage (TestRunnerKind.PhpUnit);
					return;
				}
				return;
			}

			if (HasDotnetProject (root)) {
				executable = ToolResolver.Dotnet;
				if (string.IsNullOrEmpty (executable)) {
					hint = MissingTestRunnerMessage (TestRunnerKind.Dotnet);
					return;
				}
				arguments.Add ("test");
				return;
			}

			executable = ToolResolver.Bun;
			if (!string.IsNullOrEmpty (executable)) {
				arguments.Add ("test");
				return;
			}

			executable = ToolResolver.Node;
			if (!string.IsNullOrEmpty (executable)) {
				arguments.Add ("--test");
				return;
			}

			hint = "No test runner found. Install a project toolchain or add a test script.";
		}

		static bool HasAnyFile (string root, params string[] names)
		{
			foreach (var name in names) {
				if (File.Exists (Path.Combine (root, name)))
					return true;
			}
			return false;
		}

		static bool HasDotnetProject (string root)
		{
			try {
				if (Directory.GetFiles (root, "*.csproj", SearchOption.TopDirectoryOnly).Length > 0 ||
				    Directory.GetFiles (root, "*.fsproj", SearchOption.TopDirectoryOnly).Length > 0 ||
				    Directory.GetFiles (root, "*.sln", SearchOption.TopDirectoryOnly).Length > 0 ||
				    Directory.GetFiles (root, "*.slnx", SearchOption.TopDirectoryOnly).Length > 0)
					return true;
			} catch {
				// Fall through to false.
			}
			return false;
		}

		static void ResolveGitStatus (List<string> arguments, out string executable, out string hint)
		{
			executable = ToolResolver.Git;
			hint = "";
			if (string.IsNullOrEmpty (executable)) {
				hint = "git was not found. Install Git or Xcode command line tools.";
				return;
			}
			arguments.Add ("status");
			arguments.Add ("--short");
			arguments.Add ("--branch");
		}

		static PackageInfo ReadRootPackage (string root)
		{
			if (string.IsNullOrEmpty (root))
				return null;
			var path = Path.Combine (root, "package.json");
			return File.Exists (path) ? PackageJsonReader.Read (path) : null;
		}

		static string FindFirstSolution (string root)
		{
			if (string.IsNullOrEmpty (root))
				return null;
			try {
				foreach (var pattern in new[] { "*.sln", "*.slnx" }) {
					var files = Directory.GetFiles (root, pattern, SearchOption.TopDirectoryOnly);
					if (files.Length > 0) {
						Array.Sort (files, StringComparer.OrdinalIgnoreCase);
						return files[0];
					}
				}
			} catch {
				// A missing or unreadable workspace root is reported by the hint.
			}
			return null;
		}

		static string BuildMessage (string executable, IList<string> arguments, string workingDirectory, CommandResult result)
		{
			var builder = new StringBuilder ();
			builder.Append ("Command: ");
			builder.Append (PathUtil.FileName (executable));
			builder.Append (' ');
			builder.Append (string.Join (" ", arguments.Select (PathUtil.QuoteForDisplay).ToArray ()));
			builder.Append ('\n');
			builder.Append ("Directory: ");
			builder.Append (workingDirectory);
			builder.Append ("\n\n");

			if (!result.Started) {
				builder.Append ("Could not start: ");
				builder.Append (string.IsNullOrEmpty (result.Error) ? "unknown error" : result.Error);
				return TruncateMessage (builder.ToString ());
			}

			if (result.TimedOut)
				builder.Append ("Timed out after ").Append (CommandRunner.DefaultTimeoutMilliseconds / 1000).Append (" seconds.\n\n");
			else if (result.ExitCode == 0)
				builder.Append ("Passed (exit 0).\n\n");
			else
				builder.Append ("Failed (exit ").Append (result.ExitCode).Append (").\n\n");

			builder.Append (string.IsNullOrEmpty (result.Output) ? "(no output)" : result.Output);
			return TruncateMessage (builder.ToString ());
		}

		static string TruncateMessage (string message)
		{
			if (string.IsNullOrEmpty (message) || message.Length <= MaxMessageChars)
				return message ?? "";
			return message.Substring (0, MaxMessageChars) + "\n\n[output truncated]";
		}

		static void ShowMessage (string title, string message)
		{
			Runtime.RunInMainThread (() => {
				try {
					MessageService.ShowMessage (message, title);
				} catch (Exception ex) {
					LoggingService.LogError ("Omnia search: could not show command output", ex);
				}
			});
		}

		/// <summary>
		/// SearchPopupWidget calls MarkupUtilities.UnescapeString on both markup
		/// strings, so escape twice to leave one layer of entities for Pango.
		/// </summary>
		static string EscapeForPopup (string value)
		{
			if (string.IsNullOrEmpty (value))
				return "";
			return SecurityElement.Escape (SecurityElement.Escape (value));
		}
	}
}
