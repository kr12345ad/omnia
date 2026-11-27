using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace Omnia.BunNodeTests
{
	/// <summary>
	/// GUI apps on macOS do not inherit the PATH from a login shell. This resolver
	/// checks the configured path, PATH, and the usual Homebrew/Bun/nvm/Volta/asdf
	/// locations so the Tests pad works without launching VS for Mac from a terminal.
	/// </summary>
	public static class ExecutableResolver
	{
		public static bool CanFind (string name)
		{
			string path;
			return TryFind (name, out path);
		}

		public static ResolvedExecutable Resolve (RunnerKind kind, BunNodeTestSettings settings)
		{
			string configured;
			string name;
			switch (kind) {
			case RunnerKind.Bun:
			case RunnerKind.BunScript:
				configured = settings.BunPath;
				name = "bun";
				break;
			case RunnerKind.Node:
				configured = settings.NodePath;
				name = "node";
				break;
			default:
				configured = settings.NpmPath;
				name = "npm";
				break;
			}

			string path;
			if (TryResolveConfigured (configured, name, out path)) {
				return new ResolvedExecutable {
					Path = path,
					Found = true,
					Hint = ""
				};
			}

			var envName = name == "bun" ? "OMNIA_BUN_PATH" : name == "node" ? "OMNIA_NODE_PATH" : "OMNIA_NPM_PATH";
			return ResolvedExecutable.NotFound (name,
				name + " was not found. Set " + (name == "bun" ? "bunPath" : name == "node" ? "nodePath" : "npmPath") +
				" in " + BunNodeTestSettings.UserConfigPath + " or set " + envName + ".");
		}

		public static string BuildPath (params ResolvedExecutable[] executables)
		{
			var dirs = new List<string> ();
			foreach (var exe in executables) {
				if (exe == null || !exe.Found || string.IsNullOrEmpty (exe.Path))
					continue;
				var dir = Path.GetDirectoryName (exe.Path);
				if (!string.IsNullOrEmpty (dir))
					AddUnique (dirs, dir);
			}

			var existing = Environment.GetEnvironmentVariable ("PATH");
			if (!string.IsNullOrEmpty (existing)) {
				foreach (var dir in existing.Split (new[] { Path.PathSeparator }, StringSplitOptions.RemoveEmptyEntries))
					AddUnique (dirs, dir);
			}

			return string.Join (Path.PathSeparator.ToString (), dirs.ToArray ());
		}

		static void AddUnique (List<string> list, string value)
		{
			for (int i = 0; i < list.Count; i++) {
				if (string.Equals (list[i], value, PathUtil.PathComparison))
					return;
			}
			list.Add (value);
		}

		static bool TryResolveConfigured (string configured, string name, out string path)
		{
			path = null;
			if (!string.IsNullOrEmpty (configured)) {
				var expanded = ExpandHome (configured.Trim ());
				if (File.Exists (expanded)) {
					path = expanded;
					return true;
				}
				if (Path.IsPathRooted (expanded))
					return false;
				if (TryFind (expanded, out path))
					return true;
			}
			return TryFind (name, out path);
		}

		static bool TryFind (string name, out string path)
		{
			path = null;
			if (string.IsNullOrEmpty (name))
				return false;

			var candidates = new List<string> ();

			var pathEnv = Environment.GetEnvironmentVariable ("PATH");
			if (!string.IsNullOrEmpty (pathEnv)) {
				foreach (var dir in pathEnv.Split (new[] { Path.PathSeparator }, StringSplitOptions.RemoveEmptyEntries))
					AddExecutableCandidates (candidates, dir, name);
			}

			foreach (var dir in CommonDirectories ()) {
				AddExecutableCandidates (candidates, dir, name);
				if (name == "npm") {
					var node = FindInDirectory (dir, "node");
					if (node != null)
						AddExecutableCandidates (candidates, Path.GetDirectoryName (node), "npm");
				}
			}

			foreach (var candidate in candidates) {
				if (File.Exists (candidate)) {
					path = candidate;
					return true;
				}
			}
			return false;
		}

		static string FindInDirectory (string dir, string name)
		{
			foreach (var candidate in ExecutableNames (dir, name)) {
				if (File.Exists (candidate))
					return candidate;
			}
			return null;
		}

		static void AddExecutableCandidates (List<string> candidates, string dir, string name)
		{
			if (string.IsNullOrEmpty (dir))
				return;
			foreach (var candidate in ExecutableNames (dir, name)) {
				for (int i = 0; i < candidates.Count; i++) {
					if (string.Equals (candidates[i], candidate, PathUtil.PathComparison))
						return;
				}
				candidates.Add (candidate);
			}
		}

		static IEnumerable<string> ExecutableNames (string dir, string name)
		{
			yield return Path.Combine (dir, name);
			if (Path.DirectorySeparatorChar == '\\') {
				yield return Path.Combine (dir, name + ".exe");
				yield return Path.Combine (dir, name + ".cmd");
				yield return Path.Combine (dir, name + ".bat");
			}
		}

		static IEnumerable<string> CommonDirectories ()
		{
			var home = Environment.GetFolderPath (Environment.SpecialFolder.UserProfile);
			var dirs = new List<string> {
				Path.Combine (home, ".bun", "bin"),
				Path.Combine (home, ".volta", "bin"),
				Path.Combine (home, ".local", "bin"),
				Path.Combine (home, ".asdf", "shims"),
				"/opt/homebrew/bin",
				"/usr/local/bin",
				"/opt/local/bin",
				"/usr/bin"
			};

			AddVersionedDirectories (dirs, Path.Combine (home, ".nvm", "versions", "node"));
			AddVersionedDirectories (dirs, Path.Combine (home, ".fnm", "node-versions"));

			foreach (var dir in dirs) {
				if (Directory.Exists (dir))
					yield return dir;
			}
		}

		static void AddVersionedDirectories (List<string> dirs, string versionsRoot)
		{
			try {
				if (!Directory.Exists (versionsRoot))
					return;
				var versionDirs = Directory.GetDirectories (versionsRoot)
					.OrderByDescending (d => d, StringComparer.OrdinalIgnoreCase)
					.ToArray ();
				foreach (var versionDir in versionDirs) {
					var bin = Path.Combine (versionDir, "bin");
					if (Directory.Exists (bin))
						dirs.Add (bin);
					var installationBin = Path.Combine (versionDir, "installation", "bin");
					if (Directory.Exists (installationBin))
						dirs.Add (installationBin);
				}
			} catch (Exception) {
			}
		}

		static string ExpandHome (string path)
		{
			if (path == "~")
				return Environment.GetFolderPath (Environment.SpecialFolder.UserProfile);
			if (path.StartsWith ("~/", StringComparison.Ordinal) || path.StartsWith ("~\\", StringComparison.Ordinal)) {
				return Path.Combine (Environment.GetFolderPath (Environment.SpecialFolder.UserProfile), path.Substring (2));
			}
			return path;
		}
	}
}
