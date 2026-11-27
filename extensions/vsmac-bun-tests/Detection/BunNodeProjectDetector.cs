using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace Omnia.BunNodeTests.Detection
{
	public enum PackageRunMode
	{
		Framework,
		Script
	}

	public enum FrameworkRunner
	{
		Bun,
		Node
	}

	public enum ScriptRunner
	{
		Npm,
		Bun
	}

	public sealed class TestCaseInfo
	{
		public string Name { get; set; }
		public string SourceName { get; set; }
		public int Line { get; set; }
		public bool IsSkipped { get; set; }
		public bool IsTodo { get; set; }
	}

	public sealed class TestFileInfo
	{
		public string Path { get; set; }
		public string RelativePath { get; set; }
		public string Content { get; set; }
		public bool ContentTruncated { get; set; }
		public bool UsesBunTest { get; set; }
		public bool UsesNodeTest { get; set; }
		public PackageInfo Package { get; set; }
	}

	public sealed class PackageInfo
	{
		public string Directory { get; set; }
		public string RelativeDirectory { get; set; }
		public string Name { get; set; }
		public string PackageJsonPath { get; set; }
		public string TestScript { get; set; }
		public bool HasPackageJson { get; set; }
		public bool HasBunLock { get; set; }
		public bool HasNodeModules { get; set; }
		public List<TestFileInfo> Files { get; set; }
		public PackageRunMode Mode { get; set; }
		public FrameworkRunner Framework { get; set; }
		public ScriptRunner Script { get; set; }
		public string ScriptLabel { get; set; }
		public RunnerPlan Plan { get; set; }

		public PackageInfo ()
		{
			Files = new List<TestFileInfo> ();
			Name = "";
			RelativeDirectory = "";
		}

		public string DisplayName {
			get {
				var name = string.IsNullOrEmpty (Name) ? "package" : Name;
				if (string.IsNullOrEmpty (RelativeDirectory))
					return name;
				return name + " (" + RelativeDirectory + ")";
			}
		}

		public bool HasTests {
			get { return Files.Count > 0 || !string.IsNullOrEmpty (TestScript); }
		}
	}

	public sealed class DetectionResult
	{
		public string Root { get; set; }
		public List<PackageInfo> Packages { get; set; }
		public uint Signature { get; set; }
		public bool Truncated { get; set; }

		public DetectionResult ()
		{
			Packages = new List<PackageInfo> ();
		}

		public bool HasTests {
			get { return Packages.Any (p => p.HasTests); }
		}
	}

	/// <summary>
	/// Filesystem-first detection. Nothing here requires a .NET project: the same
	/// scan is used for a Project, a SolutionFolder, a Solution, or a Workspace.
	/// </summary>
	public static class BunNodeProjectDetector
	{
		const int MaxFiles = 20000;

		static readonly string[] SkippedDirectoryNames = {
			"node_modules", ".git", ".hg", ".svn", "bin", "obj", "dist", "build", "out",
			"coverage", ".next", ".nuxt", ".svelte-kit", ".cache", ".turbo", ".yarn",
			".pnpm-store", "vendor", "target", "tmp", "temp"
		};

		static readonly Regex TestFileNameRegex = new Regex (
			@"(?i)\.(?:test|spec)\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$|(?i)_(?:test|spec)\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$",
			RegexOptions.Compiled);

		static readonly Regex TestSyntaxRegex = new Regex (
			@"(?:^|[^\w$.])(?:test|it|describe)\s*\(",
			RegexOptions.Compiled | RegexOptions.Multiline);

		static readonly Regex BunImportRegex = new Regex (
			@"(?:from\s*|require\s*\(\s*|import\s*)['""]bun:test['""]",
			RegexOptions.Compiled);

		static readonly Regex NodeImportRegex = new Regex (
			@"(?:from\s*|require\s*\(\s*|import\s*)['""]node:test['""]",
			RegexOptions.Compiled);

		public static DetectionResult Detect (string root, BunNodeTestSettings settings)
		{
			var result = new DetectionResult { Root = Path.GetFullPath (root) };
			if (!Directory.Exists (result.Root))
				return result;

			var packagesByDirectory = new Dictionary<string, PackageInfo> (StringComparer.Ordinal);
			var candidates = new List<TestFileInfo> ();
			var seenFiles = new HashSet<string> (StringComparer.Ordinal);
			var fileCount = 0;

			var rootBunLock = HasBunLock (result.Root);
			var truncated = false;
			ScanDirectory (new DirectoryInfo (result.Root), 0, settings.MaxSearchDepth, result.Root,
				packagesByDirectory, candidates, seenFiles, ref fileCount, ref truncated);
			result.Truncated = truncated;

			if (rootBunLock && !packagesByDirectory.ContainsKey (result.Root))
				packagesByDirectory[result.Root] = CreatePackage (result.Root, result.Root,
					File.Exists (Path.Combine (result.Root, "package.json")), rootBunLock);

			if (candidates.Count > 0 && packagesByDirectory.Count == 0)
				packagesByDirectory[result.Root] = CreatePackage (result.Root, result.Root, false, rootBunLock);

			var packages = packagesByDirectory.Values
				.OrderByDescending (p => p.Directory.Length)
				.ToList ();

			foreach (var file in candidates) {
				var owner = packages.FirstOrDefault (p => PathUtil.IsUnder (file.Path, p.Directory));
				if (owner == null) {
					if (!packagesByDirectory.ContainsKey (result.Root)) {
						owner = CreatePackage (result.Root, result.Root, false, rootBunLock);
						packagesByDirectory[result.Root] = owner;
						packages.Add (owner);
					} else {
						owner = packagesByDirectory[result.Root];
					}
				}

				file.Package = owner;
				file.RelativePath = PathUtil.ToForwardSlashes (PathUtil.GetRelativePath (owner.Directory, file.Path));
				owner.Files.Add (file);
			}

			var bunAvailable = ExecutableResolver.CanFind ("bun");
			var npmAvailable = ExecutableResolver.CanFind ("npm");

			var packageList = packagesByDirectory.Values.ToList ();
			foreach (var package in packageList) {
				if (package.Files.Count == 0 && string.IsNullOrEmpty (package.TestScript)) {
					packagesByDirectory.Remove (package.Directory);
					continue;
				}

				package.Files.Sort ((a, b) => string.Compare (a.RelativePath, b.RelativePath, StringComparison.Ordinal));
				ApplyMode (package, settings, rootBunLock, bunAvailable, npmAvailable);
			}

			result.Packages = packagesByDirectory.Values
				.Where (p => p.HasTests)
				.OrderBy (p => p.RelativeDirectory, StringComparer.Ordinal)
				.ToList ();

			result.Signature = ComputeSignature (result, settings);
			return result;
		}

		static void ApplyMode (PackageInfo package, BunNodeTestSettings settings, bool rootBunLock,
			bool bunAvailable, bool npmAvailable)
		{
			var hasBunImport = package.Files.Any (f => f.UsesBunTest);
			var hasNodeImport = package.Files.Any (f => f.UsesNodeTest);
			var hasBunLock = package.HasBunLock || rootBunLock;
			var hasTypeScript = package.Files.Any (f => IsTypeScript (f.Path));

			switch (settings.Runner) {
			case RunnerOverride.Bun:
				SetFramework (package, FrameworkRunner.Bun);
				break;
			case RunnerOverride.Node:
				SetFramework (package, FrameworkRunner.Node);
				break;
			case RunnerOverride.Npm:
				SetScript (package, ScriptRunner.Npm);
				break;
			case RunnerOverride.BunScript:
				SetScript (package, ScriptRunner.Bun);
				break;
			default:
				if (hasBunImport) {
					SetFramework (package, FrameworkRunner.Bun);
				} else if (hasNodeImport) {
					SetFramework (package, FrameworkRunner.Node);
				} else if (!string.IsNullOrEmpty (package.TestScript)) {
					var script = package.TestScript.Trim ().ToLowerInvariant ();
					if (script.StartsWith ("bun test", StringComparison.Ordinal)) {
						SetFramework (package, FrameworkRunner.Bun);
					} else if (script.StartsWith ("node --test", StringComparison.Ordinal)) {
						SetFramework (package, FrameworkRunner.Node);
					} else {
						var useBun = hasBunLock || (bunAvailable && !npmAvailable);
						SetScript (package, useBun ? ScriptRunner.Bun : ScriptRunner.Npm);
					}
				} else if (hasBunLock) {
					SetFramework (package, FrameworkRunner.Bun);
				} else if (hasTypeScript && bunAvailable && !package.HasNodeModules) {
					SetFramework (package, FrameworkRunner.Bun);
				} else {
					SetFramework (package, FrameworkRunner.Node);
				}
				break;
			}

			if (package.Mode == PackageRunMode.Framework && package.Files.Count == 0) {
				if (!string.IsNullOrEmpty (package.TestScript))
					SetScript (package, hasBunLock ? ScriptRunner.Bun : ScriptRunner.Npm);
			}

			if (package.Mode == PackageRunMode.Script && string.IsNullOrEmpty (package.TestScript) && package.Files.Count > 0)
				SetFramework (package, hasBunLock ? FrameworkRunner.Bun : FrameworkRunner.Node);
		}

		static void SetFramework (PackageInfo package, FrameworkRunner runner)
		{
			package.Mode = PackageRunMode.Framework;
			package.Framework = runner;
			package.ScriptLabel = null;
		}

		static void SetScript (PackageInfo package, ScriptRunner runner)
		{
			package.Mode = PackageRunMode.Script;
			package.Script = runner;
			package.ScriptLabel = runner == ScriptRunner.Bun ? "bun run test" : "npm test";
		}

		static bool IsTypeScript (string path)
		{
			var ext = Path.GetExtension (path);
			return string.Equals (ext, ".ts", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".tsx", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".mts", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".cts", StringComparison.OrdinalIgnoreCase);
		}

		static void ScanDirectory (DirectoryInfo dir, int depth, int maxDepth, string root,
			Dictionary<string, PackageInfo> packages, List<TestFileInfo> candidates,
			HashSet<string> seenFiles, ref int fileCount, ref bool truncated)
		{
			if (depth > maxDepth || truncated)
				return;
			if (depth > 0 && ShouldSkipDirectory (dir.Name))
				return;

			var packageJson = Path.Combine (dir.FullName, "package.json");
			var hasPackageJson = File.Exists (packageJson);
			var hasBunLock = HasBunLock (dir.FullName);
			var hasNodeModules = Directory.Exists (Path.Combine (dir.FullName, "node_modules"));

			if (hasPackageJson || hasBunLock)
				packages[dir.FullName] = CreatePackage (dir.FullName, root, hasPackageJson, hasBunLock, hasNodeModules);

			FileInfo[] files;
			try {
				files = dir.GetFiles ();
			} catch (Exception) {
				files = new FileInfo[0];
			}

			foreach (var file in files) {
				if (fileCount >= MaxFiles) {
					truncated = true;
					return;
				}

				if (!IsJavaScriptFile (file.Name))
					continue;

				var nameMatch = TestFileNameRegex.IsMatch (file.Name);
				var inTestDirectory = IsInTestDirectory (file.FullName, root);
				if (!nameMatch && !inTestDirectory)
					continue;

				var key = file.FullName;
				if (!seenFiles.Add (key))
					continue;

				fileCount++;
				string content;
				bool contentTruncated;
				if (!TryReadHead (file, out content, out contentTruncated))
					continue;

				var hasTestSyntax = TestSyntaxRegex.IsMatch (content);
				var usesBun = BunImportRegex.IsMatch (content);
				var usesNode = NodeImportRegex.IsMatch (content);

				if (!nameMatch && !hasTestSyntax && !usesBun && !usesNode)
					continue;

				candidates.Add (new TestFileInfo {
					Path = file.FullName,
					Content = content,
					ContentTruncated = contentTruncated,
					UsesBunTest = usesBun,
					UsesNodeTest = usesNode
				});
			}

			DirectoryInfo[] subdirs;
			try {
				subdirs = dir.GetDirectories ();
			} catch (Exception) {
				subdirs = new DirectoryInfo[0];
			}

			foreach (var subdir in subdirs)
				ScanDirectory (subdir, depth + 1, maxDepth, root, packages, candidates, seenFiles, ref fileCount, ref truncated);
		}

		static PackageInfo CreatePackage (string directory, string root, bool hasPackageJson, bool hasBunLock)
		{
			return CreatePackage (directory, root, hasPackageJson, hasBunLock, Directory.Exists (Path.Combine (directory, "node_modules")));
		}

		static PackageInfo CreatePackage (string directory, string root, bool hasPackageJson, bool hasBunLock, bool hasNodeModules)
		{
			var info = new PackageInfo {
				Directory = directory,
				RelativeDirectory = PathUtil.ToForwardSlashes (PathUtil.GetRelativePath (root, directory)),
				HasPackageJson = hasPackageJson,
				HasBunLock = hasBunLock,
				HasNodeModules = hasNodeModules
			};

			if (info.RelativeDirectory == ".")
				info.RelativeDirectory = "";

			if (hasPackageJson) {
				var packageJson = PackageJsonReader.Read (Path.Combine (directory, "package.json"));
				info.PackageJsonPath = packageJson.Path;
				info.Name = packageJson.Name;
				info.TestScript = packageJson.TestScript;
			}

			if (string.IsNullOrEmpty (info.Name))
				info.Name = new DirectoryInfo (directory).Name;

			return info;
		}

		static bool ShouldSkipDirectory (string name)
		{
			if (string.IsNullOrEmpty (name))
				return false;
			if (name[0] == '.')
				return true;
			for (int i = 0; i < SkippedDirectoryNames.Length; i++) {
				if (string.Equals (name, SkippedDirectoryNames[i], StringComparison.OrdinalIgnoreCase))
					return true;
			}
			return false;
		}

		static bool IsJavaScriptFile (string name)
		{
			var ext = Path.GetExtension (name);
			return string.Equals (ext, ".js", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".jsx", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".mjs", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".cjs", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".ts", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".tsx", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".mts", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".cts", StringComparison.OrdinalIgnoreCase);
		}

		static bool IsInTestDirectory (string path, string root)
		{
			var relative = PathUtil.ToForwardSlashes (PathUtil.GetRelativePath (root, path));
			var parts = relative.Split ('/');
			for (int i = 0; i < parts.Length - 1; i++) {
				var part = parts[i];
				if (string.Equals (part, "__tests__", StringComparison.OrdinalIgnoreCase)
					|| string.Equals (part, "test", StringComparison.OrdinalIgnoreCase)
					|| string.Equals (part, "tests", StringComparison.OrdinalIgnoreCase)
					|| string.Equals (part, "spec", StringComparison.OrdinalIgnoreCase)
					|| string.Equals (part, "specs", StringComparison.OrdinalIgnoreCase))
					return true;
			}
			return false;
		}

		static bool TryReadHead (FileInfo file, out string content, out bool truncated)
		{
			content = null;
			truncated = false;
			try {
				const long maxBytes = 1024 * 1024;
				const int headBytes = 256 * 1024;
				if (file.Length <= maxBytes) {
					content = File.ReadAllText (file.FullName);
					return true;
				}

				using (var stream = file.OpenRead ())
				using (var reader = new StreamReader (stream, Encoding.UTF8, true, 4096)) {
					var buffer = new char[headBytes];
					var read = reader.ReadBlock (buffer, 0, buffer.Length);
					content = new string (buffer, 0, read);
					truncated = true;
					return true;
				}
			} catch (Exception) {
				return false;
			}
		}

		static bool HasBunLock (string directory)
		{
			return File.Exists (Path.Combine (directory, "bun.lock"))
				|| File.Exists (Path.Combine (directory, "bun.lockb"));
		}

		static uint ComputeSignature (DetectionResult result, BunNodeTestSettings settings)
		{
			var sb = new StringBuilder ();
			sb.Append (settings.Runner).Append ('|').Append (settings.MaxSearchDepth).Append ('|');
			foreach (var package in result.Packages) {
				sb.Append (package.Directory).Append ('|')
					.Append (package.Mode).Append ('|')
					.Append (package.Framework).Append ('|')
					.Append (package.Script).Append ('|')
					.Append (package.TestScript ?? "").Append ('|');
				foreach (var file in package.Files) {
					sb.Append (file.Path).Append ('|');
					try {
						var info = new FileInfo (file.Path);
						sb.Append (info.Length).Append ('|').Append (info.LastWriteTimeUtc.Ticks).Append ('|');
					} catch (Exception) {
					}
				}
			}
			return PathUtil.StableHash (sb.ToString ());
		}
	}
}
