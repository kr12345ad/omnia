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
			foreach (var path in new[] { Bun, Node, Npm, Git, Dotnet }) {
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
				"/opt/homebrew/bin",
				"/usr/local/bin",
				"/opt/local/bin",
				"/usr/local/share/dotnet",
				"/usr/bin"
			};

			AddVersionedDirectories (directories, Path.Combine (home, ".nvm", "versions", "node"));
			AddVersionedDirectories (directories, Path.Combine (home, ".fnm", "node-versions"));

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
