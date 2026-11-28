using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;

namespace Omnia.Search
{
	/// <summary>
	/// Builds the candidate list used by the Search solution box. It scans only
	/// package.json scripts and test files; there is no editor or AppKit work
	/// here, so it can run on a worker thread.
	/// </summary>
	public sealed class SearchIndex
	{
		const int MaxDirectories = 4000;
		const int MaxDepth = 12;
		const int MaxTestFiles = 1200;
		const int MaxTestNames = 4000;
		const int MaxPackageFiles = 200;
		const int MaxFileTextBytes = 512 * 1024;

		static readonly Regex BunTestImport = new Regex (
			@"(?:from\s*|require\s*\(\s*)['""]bun:test['""]",
			RegexOptions.Compiled);
		static readonly Regex NodeTestImport = new Regex (
			@"(?:from\s*|require\s*\(\s*)['""]node:test['""]",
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
				var testFiles = new List<string> ();
				var truncated = false;

				foreach (var root in index.Roots) {
					token.ThrowIfCancellationRequested ();
					Walk (root, token, packageJsons, testFiles, ref truncated);
				}

				var packages = new Dictionary<string, PackageInfo> (StringComparer.Ordinal);
				foreach (var packageJson in packageJsons) {
					token.ThrowIfCancellationRequested ();
					var package = PackageJsonReader.Read (packageJson);
					if (!string.IsNullOrEmpty (package.Directory) && !packages.ContainsKey (package.Directory))
						packages[package.Directory] = package;
				}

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
					var package = FindPackage (testFile, packages, root);
					var workingDirectory = package != null ? package.Directory : root;
					var packageLabel = package != null ? PackageLabel (package, root) : WorkspaceLocator.RootName (root);
					var relative = PathUtil.Relative (root, testFile);
					var content = ReadTextLimited (testFile, MaxFileTextBytes);
					var framework = DetectFramework (content, package);
					var manager = package != null ? package.Manager : PackageJsonReader.DetectManager (root, "");

					var fileEntry = new SearchEntry {
						Kind = EntryKind.TestFile,
						Action = EntryAction.RunTestFile,
						Title = relative,
						Subtitle = "test file - " + packageLabel,
						Keywords = "test spec file " + relative + " " + packageLabel,
						WorkingDirectory = workingDirectory,
						FilePath = testFile,
						Framework = framework,
						PackageManager = manager
					};
					fileEntry.Finish ();
					entries.Add (fileEntry);

					if (content == null)
						continue;

					var cases = TestSourceParser.Parse (content);
					foreach (var testCase in cases) {
						if (testCase.IsSkipped || testCase.IsTodo)
							continue;
						if (testCount >= MaxTestNames) {
							truncated = true;
							break;
						}
						var testEntry = new SearchEntry {
							Kind = EntryKind.Test,
							Action = EntryAction.RunTest,
							Title = testCase.Name,
							Subtitle = "test - " + relative + ":" + testCase.Line + " - " + packageLabel,
							Keywords = "test spec run " + testCase.Name + " " + relative + " " + packageLabel,
							WorkingDirectory = workingDirectory,
							FilePath = testFile,
							TestName = testCase.Name,
							Framework = framework,
							PackageManager = manager
						};
						testEntry.Finish ();
						entries.Add (testEntry);
						testCount++;
					}
				}

				var primaryRoot = index.Roots[0];
				var rootLabel = WorkspaceLocator.RootName (primaryRoot);
				entries.InsertRange (0, new[] {
					SearchEntry.Command ("Build workspace", "build script or dotnet solution - " + rootLabel, EntryAction.Build, primaryRoot, "build compile"),
					SearchEntry.Command ("Rebuild workspace", "full build - " + rootLabel, EntryAction.Rebuild, primaryRoot, "rebuild recompile clean build"),
					SearchEntry.Command ("Run all tests", "package test script, bun test, or node --test - " + rootLabel, EntryAction.TestAll, primaryRoot, "test tests all run"),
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
					if (name.Equals ("package.json", StringComparison.OrdinalIgnoreCase)) {
						if (packageJsons.Count < MaxPackageFiles)
							packageJsons.Add (file);
						else
							truncated = true;
					}
					if (IsTestFile (name)) {
						if (testFiles.Count < MaxTestFiles)
							testFiles.Add (file);
						else
							truncated = true;
					}
				}
			}
		}

		static bool ShouldSkipDirectory (string name)
		{
			if (string.IsNullOrEmpty (name))
				return true;
			switch (name.ToLowerInvariant ()) {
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

		static bool IsTestFile (string name)
		{
			var lower = name.ToLowerInvariant ();
			return lower.IndexOf (".test.", StringComparison.Ordinal) >= 0 ||
				lower.IndexOf (".spec.", StringComparison.Ordinal) >= 0;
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

		static TestFramework DetectFramework (string content, PackageInfo package)
		{
			if (!string.IsNullOrEmpty (content)) {
				if (BunTestImport.IsMatch (content))
					return TestFramework.Bun;
				if (NodeTestImport.IsMatch (content))
					return TestFramework.Node;
			}
			if (package != null && package.Manager == PackageManager.Bun)
				return TestFramework.Bun;
			return TestFramework.Unknown;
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
			foreach (var root in roots) {
				if (PathUtil.Same (path, root) || PathUtil.IsUnder (path, root))
					return root;
			}
			return roots.Count > 0 ? roots[0] : PathUtil.DirectoryName (path);
		}

		static string PackageLabel (PackageInfo package, string root)
		{
			if (package == null)
				return WorkspaceLocator.RootName (root);
			var name = string.IsNullOrEmpty (package.Name) ? PathUtil.FileName (package.Directory) : package.Name;
			var relative = PathUtil.Relative (root, package.Directory);
			if (string.IsNullOrEmpty (relative) || relative == ".")
				return name;
			return name + " (" + relative + ")";
		}

		static string BuildSummary (SearchIndex index, long elapsedMilliseconds)
		{
			int tasks = 0, tests = 0, testFiles = 0, commands = 0;
			foreach (var entry in index.Entries) {
				switch (entry.Kind) {
				case EntryKind.Task: tasks++; break;
				case EntryKind.Test: tests++; break;
				case EntryKind.TestFile: testFiles++; break;
				case EntryKind.Command: commands++; break;
				}
			}

			var summary = "Indexed " + index.Entries.Count + " entries (" +
				tasks + " tasks, " + tests + " tests, " + testFiles + " test files, " +
				commands + " commands) in " + elapsedMilliseconds + " ms";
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
