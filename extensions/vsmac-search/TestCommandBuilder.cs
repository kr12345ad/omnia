using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;

namespace Omnia.Search
{
	public sealed class TestCommand
	{
		public TestRunnerKind Runner { get; set; }
		public string Executable { get; set; } = "";
		public List<string> Arguments { get; } = new List<string> ();
		public string WorkingDirectory { get; set; } = "";
		public string Hint { get; set; } = "";
	}

	/// <summary>
	/// Builds a runner command as an executable plus ArgumentList. Names are
	/// passed as single arguments and regex-based filters are escaped; there is
	/// no shell string, so test names cannot inject commands.
	/// </summary>
	public static class TestCommandBuilder
	{
		public static TestCommand Build (SearchEntry entry)
		{
			var command = new TestCommand ();
			if (entry == null)
				return command;

			var data = entry.TestCommand;
			var runner = data != null ? data.Runner : entry.Runner;
			var projectDirectory = data != null && !string.IsNullOrEmpty (data.ProjectDirectory)
				? data.ProjectDirectory
				: entry.WorkingDirectory;
			var file = data != null ? data.RelativeFile : "";
			var name = CleanName (data != null ? data.TestName : entry.TestName);
			var className = data != null ? data.ClassName : "";
			var fileLevel = data != null ? data.FileLevel : entry.Action == EntryAction.RunTestFile;

			command.Runner = runner;
			command.WorkingDirectory = projectDirectory;

			switch (runner) {
			case TestRunnerKind.Bun:
				command.Executable = "bun";
				command.Arguments.Add ("test");
				if (!fileLevel) {
					command.Arguments.Add ("-t");
					command.Arguments.Add (Regex.Escape (name));
				}
				AddFile (command.Arguments, entry, file);
				break;

			case TestRunnerKind.Node:
				command.Executable = "node";
				command.Arguments.Add ("--test");
				if (!fileLevel) {
					command.Arguments.Add ("--test-name-pattern");
					command.Arguments.Add (Regex.Escape (name));
				}
				AddFile (command.Arguments, entry, file);
				break;

			case TestRunnerKind.Jest:
				command.Executable = LocalJavaScriptTool (projectDirectory, "jest");
				if (!fileLevel) {
					command.Arguments.Add ("-t");
					command.Arguments.Add (Regex.Escape (name));
				}
				AddFile (command.Arguments, entry, file);
				break;

			case TestRunnerKind.Vitest:
				command.Executable = LocalJavaScriptTool (projectDirectory, "vitest");
				command.Arguments.Add ("run");
				if (!fileLevel) {
					command.Arguments.Add ("-t");
					command.Arguments.Add (Regex.Escape (name));
				}
				AddFile (command.Arguments, entry, file);
				break;

			case TestRunnerKind.Mocha:
				command.Executable = LocalJavaScriptTool (projectDirectory, "mocha");
				if (!fileLevel) {
					command.Arguments.Add ("--grep");
					command.Arguments.Add (Regex.Escape (name));
				}
				AddFile (command.Arguments, entry, file);
				break;

			case TestRunnerKind.Pytest:
				command.Executable = "python3";
				command.Arguments.Add ("-m");
				command.Arguments.Add ("pytest");
				command.Arguments.Add ("-q");
				if (fileLevel) {
					if (!string.IsNullOrEmpty (file))
						command.Arguments.Add (file);
				} else if (!string.IsNullOrEmpty (name)) {
					command.Arguments.Add ("-k");
					command.Arguments.Add (name);
				}
				break;

			case TestRunnerKind.Cargo:
				command.Executable = "cargo";
				command.Arguments.Add ("test");
				if (!fileLevel && !string.IsNullOrEmpty (name))
					command.Arguments.Add (name);
				break;

			case TestRunnerKind.CTest:
				command.Executable = "ctest";
				command.Arguments.Add ("--output-on-failure");
				if (!fileLevel && !string.IsNullOrEmpty (name)) {
					command.Arguments.Add ("-R");
					command.Arguments.Add (Regex.Escape (name));
				}
				var buildDirectory = data != null && !string.IsNullOrEmpty (data.BuildDirectory)
					? data.BuildDirectory
					: FindBuildDirectory (projectDirectory);
				if (!string.IsNullOrEmpty (buildDirectory) && Directory.Exists (buildDirectory)) {
					command.WorkingDirectory = buildDirectory;
				} else {
					command.Hint = "No CMake build directory was found. Configure and build first (for example: cmake -S . -B build && cmake --build build).";
				}
				break;

			case TestRunnerKind.Gradle:
				command.Executable = WrapperOrTool (projectDirectory, "gradlew", "gradle");
				command.Arguments.Add ("test");
				if (!fileLevel && !string.IsNullOrEmpty (name)) {
					command.Arguments.Add ("--tests");
					command.Arguments.Add (name);
				} else if (fileLevel && !string.IsNullOrEmpty (className)) {
					command.Arguments.Add ("--tests");
					command.Arguments.Add (className);
				}
				break;

			case TestRunnerKind.Maven:
				command.Executable = WrapperOrTool (projectDirectory, "mvnw", "mvn");
				var testFilter = !fileLevel ? name : className;
				if (!string.IsNullOrEmpty (testFilter))
					command.Arguments.Add ("-Dtest=" + testFilter);
				command.Arguments.Add ("test");
				break;

			case TestRunnerKind.Swift:
				command.Executable = "swift";
				command.Arguments.Add ("test");
				var swiftFilter = !fileLevel ? name : className;
				if (!string.IsNullOrEmpty (swiftFilter)) {
					command.Arguments.Add ("--filter");
					command.Arguments.Add (swiftFilter);
				}
				break;

			case TestRunnerKind.Dotnet:
				command.Executable = "dotnet";
				command.Arguments.Add ("test");
				var dotnetFilter = !fileLevel ? name : className;
				if (!string.IsNullOrEmpty (dotnetFilter)) {
					command.Arguments.Add ("--filter");
					command.Arguments.Add (dotnetFilter);
				}
				break;

			case TestRunnerKind.Go:
				command.Executable = "go";
				command.Arguments.Add ("test");
				if (!fileLevel && !string.IsNullOrEmpty (name)) {
					command.Arguments.Add ("-run");
					command.Arguments.Add ("^" + Regex.Escape (name) + "$");
				}
				command.Arguments.Add ("./...");
				break;

			case TestRunnerKind.RSpec:
				var gemfile = Path.Combine (projectDirectory ?? "", "Gemfile");
				if (!string.IsNullOrEmpty (projectDirectory) && File.Exists (gemfile)) {
					command.Executable = "bundle";
					command.Arguments.Add ("exec");
					command.Arguments.Add ("rspec");
				} else {
					command.Executable = "rspec";
				}
				if (fileLevel) {
					if (!string.IsNullOrEmpty (file))
						command.Arguments.Add (file);
				} else if (!string.IsNullOrEmpty (name)) {
					command.Arguments.Add ("-e");
					command.Arguments.Add (name);
				}
				break;

			case TestRunnerKind.Minitest:
				command.Executable = "ruby";
				command.Arguments.Add ("-Itest");
				if (!string.IsNullOrEmpty (file))
					command.Arguments.Add (file);
				if (!fileLevel && !string.IsNullOrEmpty (name)) {
					command.Arguments.Add ("-n");
					command.Arguments.Add (name);
				}
				break;

			case TestRunnerKind.PhpUnit:
				command.Executable = LocalTool (projectDirectory, Path.Combine ("vendor", "bin", "phpunit"), "phpunit");
				if (fileLevel) {
					if (!string.IsNullOrEmpty (file))
						command.Arguments.Add (file);
				} else if (!string.IsNullOrEmpty (name)) {
					command.Arguments.Add ("--filter");
					command.Arguments.Add (name);
				}
				break;

			default:
				command.Hint = "No test runner was detected for this test file.";
				break;
			}

			return command;
		}

		public static string FindBuildDirectory (string projectDirectory)
		{
			if (string.IsNullOrEmpty (projectDirectory) || !Directory.Exists (projectDirectory))
				return null;

			var candidates = new[] {
				"build", "Build", "cmake-build-debug", "cmake-build-release",
				"cmake-build-relwithdebinfo", Path.Combine ("out", "build"),
				Path.Combine ("out", "build", "Debug"), Path.Combine ("out", "build", "Release"),
				".build"
			};

			foreach (var candidate in candidates) {
				var directory = Path.Combine (projectDirectory, candidate);
				if (File.Exists (Path.Combine (directory, "CTestTestfile.cmake")))
					return directory;
			}
			foreach (var candidate in candidates) {
				var directory = Path.Combine (projectDirectory, candidate);
				if (Directory.Exists (directory))
					return directory;
			}
			return null;
		}

		public static string RunnerLabel (TestRunnerKind runner)
		{
			switch (runner) {
			case TestRunnerKind.Bun: return "bun";
			case TestRunnerKind.Node: return "node";
			case TestRunnerKind.Jest: return "jest";
			case TestRunnerKind.Vitest: return "vitest";
			case TestRunnerKind.Mocha: return "mocha";
			case TestRunnerKind.Pytest: return "pytest";
			case TestRunnerKind.Cargo: return "cargo";
			case TestRunnerKind.CTest: return "ctest";
			case TestRunnerKind.Gradle: return "gradle";
			case TestRunnerKind.Maven: return "maven";
			case TestRunnerKind.Swift: return "swift";
			case TestRunnerKind.Dotnet: return "dotnet";
			case TestRunnerKind.Go: return "go";
			case TestRunnerKind.RSpec: return "rspec";
			case TestRunnerKind.Minitest: return "minitest";
			case TestRunnerKind.PhpUnit: return "phpunit";
			default: return "test";
			}
		}

		public static string FrameworkLabel (TestFramework framework)
		{
			switch (framework) {
			case TestFramework.Bun: return "bun:test";
			case TestFramework.Node: return "node:test";
			case TestFramework.Jest: return "jest";
			case TestFramework.Vitest: return "vitest";
			case TestFramework.Mocha: return "mocha";
			case TestFramework.Pytest: return "pytest";
			case TestFramework.Unittest: return "unittest";
			case TestFramework.Cargo: return "cargo test";
			case TestFramework.CTest: return "ctest";
			case TestFramework.GoogleTest: return "googletest";
			case TestFramework.Catch2: return "catch2";
			case TestFramework.Doctest: return "doctest";
			case TestFramework.BoostTest: return "boost.test";
			case TestFramework.JUnit: return "junit";
			case TestFramework.KotlinJUnit: return "kotlin junit";
			case TestFramework.XCTest: return "xctest";
			case TestFramework.SwiftTesting: return "swift testing";
			case TestFramework.NUnit: return "nunit";
			case TestFramework.XUnit: return "xunit";
			case TestFramework.MSTest: return "mstest";
			case TestFramework.GoTest: return "go test";
			case TestFramework.RSpec: return "rspec";
			case TestFramework.Minitest: return "minitest";
			case TestFramework.PhpUnit: return "phpunit";
			default: return "";
			}
		}

		static void AddFile (List<string> arguments, SearchEntry entry, string relativeFile)
		{
			if (!string.IsNullOrEmpty (entry.FilePath))
				arguments.Add (entry.FilePath);
			else if (!string.IsNullOrEmpty (relativeFile))
				arguments.Add (relativeFile);
		}

		static string LocalJavaScriptTool (string projectDirectory, string name)
		{
			return LocalTool (projectDirectory, Path.Combine ("node_modules", ".bin", name), name);
		}

		static string LocalTool (string projectDirectory, string relativePath, string fallback)
		{
			if (!string.IsNullOrEmpty (projectDirectory)) {
				try {
					var path = Path.Combine (projectDirectory, relativePath);
					if (File.Exists (path))
						return path;
					if (Path.DirectorySeparatorChar == '\\' && File.Exists (path + ".cmd"))
						return path + ".cmd";
				} catch {
					// Fall through to the PATH-resolved tool name.
				}
			}
			return fallback;
		}

		static string WrapperOrTool (string projectDirectory, string wrapper, string fallback)
		{
			if (!string.IsNullOrEmpty (projectDirectory)) {
				try {
					var path = Path.Combine (projectDirectory, wrapper);
					if (File.Exists (path))
						return path;
					if (Path.DirectorySeparatorChar == '\\' && File.Exists (path + ".bat"))
						return path + ".bat";
				} catch {
					// Fall through to the PATH-resolved tool name.
				}
			}
			return fallback;
		}

		static string CleanName (string value)
		{
			if (string.IsNullOrEmpty (value))
				return "";
			var buffer = new char[value.Length];
			var length = 0;
			foreach (var c in value) {
				if (c == '\r' || c == '\n' || c == '\t' || char.IsControl (c))
					buffer[length++] = ' ';
				else
					buffer[length++] = c;
			}
			var cleaned = new string (buffer, 0, length).Trim ();
			return cleaned.Length > 300 ? cleaned.Substring (0, 300) : cleaned;
		}
	}
}
