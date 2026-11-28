using System;
using System.Collections.Generic;
using System.IO;

namespace Omnia.Search
{
	/// <summary>
	/// GUI apps on macOS do not inherit a login shell's PATH. Resolve the tools
	/// the search category needs from explicit environment overrides, PATH, and
	/// the usual Homebrew/Bun/nvm/Volta locations.
	/// </summary>
	internal static class ToolResolver
	{
		const int CacheSeconds = 10;
		static readonly object cacheGate = new object ();
		static readonly Dictionary<string, CacheItem> cache = new Dictionary<string, CacheItem> (StringComparer.Ordinal);

		public static string Resolve (string name)
		{
			if (string.IsNullOrEmpty (name))
				return null;

			lock (cacheGate) {
				CacheItem cached;
				if (cache.TryGetValue (name, out cached) &&
				    (DateTime.UtcNow - cached.Time).TotalSeconds < CacheSeconds)
					return cached.Path;
			}

			var resolved = ResolveUncached (name);
			lock (cacheGate) {
				cache[name] = new CacheItem { Path = resolved, Time = DateTime.UtcNow };
			}
			return resolved;
		}

		static string ResolveUncached (string name)
		{
			var overrideName = OverrideVariable (name);
			if (!string.IsNullOrEmpty (overrideName)) {
				var configured = Environment.GetEnvironmentVariable (overrideName);
				if (!string.IsNullOrEmpty (configured)) {
					var expanded = PathUtil.ExpandHome (configured.Trim ());
					if (File.Exists (expanded))
						return expanded;
				}
			}

			var path = Environment.GetEnvironmentVariable ("PATH");
			if (!string.IsNullOrEmpty (path)) {
				foreach (var directory in path.Split (new[] { Path.PathSeparator }, StringSplitOptions.RemoveEmptyEntries)) {
					var candidate = FindInDirectory (directory, name);
					if (candidate != null)
						return candidate;
				}
			}

			foreach (var directory in CommonDirectories ()) {
				var candidate = FindInDirectory (directory, name);
				if (candidate != null)
					return candidate;
				if (name == "npm") {
					var node = FindInDirectory (directory, "node");
					if (node != null) {
						var npm = FindInDirectory (PathUtil.DirectoryName (node), "npm");
						if (npm != null)
							return npm;
					}
				}
			}

			return null;
		}

		public static string Bun => Resolve ("bun");
		public static string Node => Resolve ("node");
		public static string Npm => Resolve ("npm");
		public static string Git => Resolve ("git") ?? (File.Exists ("/usr/bin/git") ? "/usr/bin/git" : null);
		public static string Dotnet => Resolve ("dotnet");
		public static string Python3 => Resolve ("python3") ?? Resolve ("python");
		public static string Cargo => Resolve ("cargo");
		public static string Ctest => Resolve ("ctest");
		public static string Gradle => Resolve ("gradle");
		public static string Maven => Resolve ("mvn");
		public static string Swift => Resolve ("swift") ?? (File.Exists ("/usr/bin/swift") ? "/usr/bin/swift" : null);
		public static string Go => Resolve ("go");
		public static string Ruby => Resolve ("ruby") ?? (File.Exists ("/usr/bin/ruby") ? "/usr/bin/ruby" : null);
		public static string Bundle => Resolve ("bundle");
		public static string Php => Resolve ("php");
		public static string PhpUnit => Resolve ("phpunit");
		public static string RSpec => Resolve ("rspec");
		public static string Open => File.Exists ("/usr/bin/open") ? "/usr/bin/open" : Resolve ("open");

		public static string ScriptRunner (PackageManager manager)
		{
			var bun = Bun;
			var npm = Npm;
			if (manager == PackageManager.Bun)
				return bun ?? npm;
			return npm ?? bun;
		}

		public static string TestRunner (TestFramework framework)
		{
			switch (framework) {
			case TestFramework.Bun:
				return Bun;
			case TestFramework.Node:
				return Node;
			default:
				return Bun ?? Node;
			}
		}

		public static string BuildPath ()
		{
			var directories = new List<string> ();
			foreach (var path in new[] {
				Bun, Node, Npm, Git, Dotnet, Python3, Cargo, Ctest, Gradle, Maven,
				Swift, Go, Ruby, Bundle, Php, PhpUnit, RSpec
			}) {
				if (!string.IsNullOrEmpty (path))
					PathUtil.AddUnique (directories, PathUtil.DirectoryName (path));
			}
			foreach (var directory in CommonDirectories ())
				PathUtil.AddUnique (directories, directory);

			var existing = Environment.GetEnvironmentVariable ("PATH");
			if (!string.IsNullOrEmpty (existing)) {
				foreach (var directory in existing.Split (new[] { Path.PathSeparator }, StringSplitOptions.RemoveEmptyEntries))
					PathUtil.AddUnique (directories, directory);
			}
			return string.Join (Path.PathSeparator.ToString (), directories.ToArray ());
		}

		static string OverrideVariable (string name)
		{
			switch (name) {
			case "bun": return "OMNIA_BUN_PATH";
			case "node": return "OMNIA_NODE_PATH";
			case "npm": return "OMNIA_NPM_PATH";
			case "git": return "OMNIA_GIT_PATH";
			case "dotnet": return "OMNIA_DOTNET_PATH";
			case "python":
			case "python3": return "OMNIA_PYTHON_PATH";
			case "cargo": return "OMNIA_CARGO_PATH";
			case "ctest": return "OMNIA_CTEST_PATH";
			case "cmake": return "OMNIA_CMAKE_PATH";
			case "gradle": return "OMNIA_GRADLE_PATH";
			case "mvn": return "OMNIA_MAVEN_PATH";
			case "swift": return "OMNIA_SWIFT_PATH";
			case "go": return "OMNIA_GO_PATH";
			case "ruby": return "OMNIA_RUBY_PATH";
			case "bundle": return "OMNIA_BUNDLE_PATH";
			case "php": return "OMNIA_PHP_PATH";
			case "phpunit": return "OMNIA_PHPUNIT_PATH";
			case "rspec": return "OMNIA_RSPEC_PATH";
			default: return null;
			}
		}

		static string FindInDirectory (string directory, string name)
		{
			if (string.IsNullOrEmpty (directory))
				return null;
			try {
				var candidate = Path.Combine (directory, name);
				if (File.Exists (candidate))
					return candidate;
				if (Path.DirectorySeparatorChar == '\\') {
					foreach (var extension in new[] { ".exe", ".cmd", ".bat" }) {
						candidate = Path.Combine (directory, name + extension);
						if (File.Exists (candidate))
							return candidate;
					}
				}
			} catch {
				// Ignore a malformed PATH entry.
			}
			return null;
		}

		static IEnumerable<string> CommonDirectories ()
		{
			var home = Environment.GetFolderPath (Environment.SpecialFolder.UserProfile);
			var directories = new List<string> {
				Path.Combine (home, ".bun", "bin"),
				Path.Combine (home, ".volta", "bin"),
				Path.Combine (home, ".local", "bin"),
				Path.Combine (home, ".asdf", "shims"),
				Path.Combine (home, ".npm-global", "bin"),
				Path.Combine (home, ".cargo", "bin"),
				Path.Combine (home, "go", "bin"),
				Path.Combine (home, ".pyenv", "shims"),
				Path.Combine (home, ".rbenv", "shims"),
				Path.Combine (home, ".swiftly", "bin"),
				Path.Combine (home, ".dotnet"),
				Path.Combine (home, ".sdkman", "candidates", "gradle", "current", "bin"),
				Path.Combine (home, ".sdkman", "candidates", "maven", "current", "bin"),
				Path.Combine (home, ".sdkman", "candidates", "java", "current", "bin"),
				"/opt/homebrew/bin",
				"/opt/homebrew/opt/php/bin",
				"/opt/homebrew/opt/maven/bin",
				"/opt/homebrew/opt/gradle/bin",
				"/opt/homebrew/opt/go/libexec/bin",
				"/usr/local/bin",
				"/usr/local/opt/php/bin",
				"/usr/local/opt/maven/bin",
				"/usr/local/opt/gradle/bin",
				"/usr/local/go/bin",
				"/opt/local/bin",
				"/usr/local/share/dotnet",
				"/usr/bin"
			};

			AddVersionedDirectories (directories, Path.Combine (home, ".nvm", "versions", "node"));
			AddVersionedDirectories (directories, Path.Combine (home, ".fnm", "node-versions"));
			AddVersionedDirectories (directories, Path.Combine (home, ".gem", "ruby"));

			foreach (var directory in directories) {
				if (Directory.Exists (directory))
					yield return directory;
			}
		}

		sealed class CacheItem
		{
			public string Path { get; set; }
			public DateTime Time { get; set; }
		}

		static void AddVersionedDirectories (List<string> directories, string root)
		{
			try {
				if (!Directory.Exists (root))
					return;
				var versions = Directory.GetDirectories (root);
				Array.Sort (versions, StringComparer.OrdinalIgnoreCase);
				Array.Reverse (versions);
				foreach (var version in versions) {
					var bin = Path.Combine (version, "bin");
					if (Directory.Exists (bin))
						directories.Add (bin);
					var installationBin = Path.Combine (version, "installation", "bin");
					if (Directory.Exists (installationBin))
						directories.Add (installationBin);
				}
			} catch {
				// Ignore an unreadable version manager directory.
			}
		}
	}
}
