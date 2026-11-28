using System;
using System.Collections.Generic;
using System.IO;

namespace Omnia.Search
{
	public enum ProjectMarkerKind
	{
		PackageJson,
		PyProject,
		SetupCfg,
		PytestIni,
		Cargo,
		CMake,
		Gradle,
		GradleKts,
		Maven,
		SwiftPackage,
		DotnetProject,
		DotnetSolution,
		GoMod,
		Gemfile,
		RSpecConfig,
		Composer
	}

	public sealed class ProjectMarker
	{
		public ProjectMarkerKind Kind { get; set; }
		public string Path { get; set; } = "";
		public string Directory { get; set; } = "";
		public string Name { get; set; } = "";
	}

	/// <summary>
	/// Finds the nearest language-appropriate project marker for a test file.
	/// This is what makes a nested Python/Rust/Java project run in its own
	/// directory instead of the workspace root.
	/// </summary>
	public sealed class ProjectMarkerIndex
	{
		readonly Dictionary<string, List<ProjectMarker>> byDirectory =
			new Dictionary<string, List<ProjectMarker>> (PathUtil.Comparer);

		public int Count { get; private set; }

		public void Add (ProjectMarker marker)
		{
			if (marker == null || string.IsNullOrEmpty (marker.Directory))
				return;
			var directory = PathUtil.TrimSeparator (Path.GetFullPath (marker.Directory));
			marker.Directory = directory;
			List<ProjectMarker> markers;
			if (!byDirectory.TryGetValue (directory, out markers)) {
				markers = new List<ProjectMarker> ();
				byDirectory[directory] = markers;
			}
			foreach (var existing in markers) {
				if (existing.Kind == marker.Kind && PathUtil.Same (existing.Path, marker.Path))
					return;
			}
			markers.Add (marker);
			Count++;
		}

		public ProjectMarker Find (string file, string workspaceRoot, TestLanguage language)
		{
			if (string.IsNullOrEmpty (file))
				return null;

			var start = PathUtil.TrimSeparator (PathUtil.DirectoryName (file));
			var stop = PathUtil.TrimSeparator (workspaceRoot ?? "");
			var preferred = PreferredKinds (language);

			var current = start;
			while (!string.IsNullOrEmpty (current)) {
				List<ProjectMarker> markers;
				if (byDirectory.TryGetValue (current, out markers)) {
					foreach (var kind in preferred) {
						foreach (var marker in markers) {
							if (marker.Kind == kind)
								return marker;
						}
					}
				}
				if (!string.IsNullOrEmpty (stop) && PathUtil.Same (current, stop))
					break;
				var parent = PathUtil.TrimSeparator (PathUtil.DirectoryName (current));
				if (string.IsNullOrEmpty (parent) || PathUtil.Same (parent, current))
					break;
				current = parent;
			}

			// No language-specific marker: use the nearest marker of any kind.
			current = start;
			while (!string.IsNullOrEmpty (current)) {
				List<ProjectMarker> markers;
				if (byDirectory.TryGetValue (current, out markers) && markers.Count > 0)
					return markers[0];
				if (!string.IsNullOrEmpty (stop) && PathUtil.Same (current, stop))
					break;
				var parent = PathUtil.TrimSeparator (PathUtil.DirectoryName (current));
				if (string.IsNullOrEmpty (parent) || PathUtil.Same (parent, current))
					break;
				current = parent;
			}
			return null;
		}

		public static ProjectMarkerKind[] PreferredKinds (TestLanguage language)
		{
			switch (language) {
			case TestLanguage.JavaScript:
				return new[] { ProjectMarkerKind.PackageJson };
			case TestLanguage.Python:
				return new[] { ProjectMarkerKind.PyProject, ProjectMarkerKind.SetupCfg, ProjectMarkerKind.PytestIni };
			case TestLanguage.Rust:
				return new[] { ProjectMarkerKind.Cargo };
			case TestLanguage.Cpp:
				return new[] { ProjectMarkerKind.CMake };
			case TestLanguage.Java:
			case TestLanguage.Kotlin:
				return new[] { ProjectMarkerKind.Gradle, ProjectMarkerKind.GradleKts, ProjectMarkerKind.Maven };
			case TestLanguage.Swift:
				return new[] { ProjectMarkerKind.SwiftPackage };
			case TestLanguage.CSharp:
			case TestLanguage.FSharp:
				return new[] { ProjectMarkerKind.DotnetProject, ProjectMarkerKind.DotnetSolution };
			case TestLanguage.Go:
				return new[] { ProjectMarkerKind.GoMod };
			case TestLanguage.Ruby:
				return new[] { ProjectMarkerKind.Gemfile, ProjectMarkerKind.RSpecConfig };
			case TestLanguage.Php:
				return new[] { ProjectMarkerKind.Composer };
			default:
				return new[] {
					ProjectMarkerKind.PackageJson, ProjectMarkerKind.PyProject, ProjectMarkerKind.SetupCfg,
					ProjectMarkerKind.PytestIni, ProjectMarkerKind.Cargo, ProjectMarkerKind.CMake,
					ProjectMarkerKind.Gradle, ProjectMarkerKind.GradleKts, ProjectMarkerKind.Maven,
					ProjectMarkerKind.SwiftPackage, ProjectMarkerKind.DotnetProject,
					ProjectMarkerKind.DotnetSolution, ProjectMarkerKind.GoMod,
					ProjectMarkerKind.Gemfile, ProjectMarkerKind.RSpecConfig, ProjectMarkerKind.Composer
				};
			}
		}

		public static string LanguageLabel (TestLanguage language)
		{
			switch (language) {
			case TestLanguage.JavaScript: return "javascript";
			case TestLanguage.Python: return "python";
			case TestLanguage.Rust: return "rust";
			case TestLanguage.Cpp: return "c/c++";
			case TestLanguage.Java: return "java";
			case TestLanguage.Kotlin: return "kotlin";
			case TestLanguage.Swift: return "swift";
			case TestLanguage.CSharp: return "c#";
			case TestLanguage.FSharp: return "f#";
			case TestLanguage.Go: return "go";
			case TestLanguage.Ruby: return "ruby";
			case TestLanguage.Php: return "php";
			default: return "test";
			}
		}

		public static string LanguageKeywords (TestLanguage language)
		{
			switch (language) {
			case TestLanguage.JavaScript: return "javascript typescript js ts bun node jest vitest mocha";
			case TestLanguage.Python: return "python py pytest unittest";
			case TestLanguage.Rust: return "rust rs cargo tokio";
			case TestLanguage.Cpp: return "c c++ cpp cmake ctest gtest googletest catch2 doctest boost";
			case TestLanguage.Java: return "java junit gradle maven";
			case TestLanguage.Kotlin: return "kotlin junit gradle maven";
			case TestLanguage.Swift: return "swift xctest swift testing";
			case TestLanguage.CSharp: return "c# csharp dotnet nunit xunit mstest";
			case TestLanguage.FSharp: return "f# fsharp dotnet nunit xunit";
			case TestLanguage.Go: return "go golang";
			case TestLanguage.Ruby: return "ruby rspec minitest";
			case TestLanguage.Php: return "php phpunit composer";
			default: return "";
			}
		}
	}
}
