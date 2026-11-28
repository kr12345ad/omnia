using System;
using System.Collections.Generic;

namespace Omnia.Search
{
	public enum EntryKind
	{
		Command,
		Task,
		Test,
		TestFile
	}

	public enum EntryAction
	{
		Build,
		Rebuild,
		TestAll,
		GitStatus,
		RunScript,
		RunTest,
		RunTestFile
	}

	public enum TestFramework
	{
		Unknown,
		Bun,
		Node,
		Jest,
		Vitest,
		Mocha,
		Pytest,
		Unittest,
		Cargo,
		CTest,
		GoogleTest,
		Catch2,
		Doctest,
		BoostTest,
		JUnit,
		KotlinJUnit,
		XCTest,
		SwiftTesting,
		NUnit,
		XUnit,
		MSTest,
		GoTest,
		RSpec,
		Minitest,
		PhpUnit
	}

	public enum TestLanguage
	{
		Unknown,
		JavaScript,
		Python,
		Rust,
		Cpp,
		Java,
		Kotlin,
		Swift,
		CSharp,
		FSharp,
		Go,
		Ruby,
		Php
	}

	/// <summary>
	/// How a test is executed. Discovery records this on every case and file so
	/// the activation path can dispatch without language-specific branching.
	/// </summary>
	public enum TestRunnerKind
	{
		Unknown,
		Bun,
		Node,
		Jest,
		Vitest,
		Mocha,
		Pytest,
		Cargo,
		CTest,
		Gradle,
		Maven,
		Swift,
		Dotnet,
		Go,
		RSpec,
		Minitest,
		PhpUnit
	}

	public enum PackageManager
	{
		Npm,
		Bun
	}

	/// <summary>
	/// Runner inputs discovered at index time. The command builder turns this
	/// into an executable plus ArgumentList; no shell string is ever produced.
	/// </summary>
	public sealed class TestCommandData
	{
		public TestRunnerKind Runner { get; set; }
		public string ProjectDirectory { get; set; } = "";
		public string RelativeFile { get; set; } = "";
		public string TestName { get; set; } = "";
		public string ClassName { get; set; } = "";
		public string BuildDirectory { get; set; } = "";
		public bool FileLevel { get; set; }

		public TestCommandData Copy ()
		{
			return new TestCommandData {
				Runner = Runner,
				ProjectDirectory = ProjectDirectory,
				RelativeFile = RelativeFile,
				TestName = TestName,
				ClassName = ClassName,
				BuildDirectory = BuildDirectory,
				FileLevel = FileLevel
			};
		}
	}

	/// <summary>
	/// One candidate shown in the IDE search popup. SearchText is precomputed
	/// on the indexing thread so each keystroke only scores strings.
	/// </summary>
	public sealed class SearchEntry
	{
		public EntryKind Kind { get; set; }
		public EntryAction Action { get; set; }
		public string Title { get; set; } = "";
		public string Subtitle { get; set; } = "";
		public string Keywords { get; set; } = "";
		public string WorkingDirectory { get; set; } = "";
		public string FilePath { get; set; } = "";
		public string ScriptName { get; set; } = "";
		public string TestName { get; set; } = "";
		public TestFramework Framework { get; set; }
		public TestLanguage Language { get; set; }
		public TestRunnerKind Runner { get; set; }
		public TestCommandData TestCommand { get; set; }
		public PackageManager PackageManager { get; set; }
		public string SearchText { get; private set; } = "";

		public string KindLabel {
			get {
				switch (Kind) {
				case EntryKind.Command: return "command";
				case EntryKind.Task: return "task";
				case EntryKind.Test: return "test";
				case EntryKind.TestFile: return "test file";
				default: return "item";
				}
			}
		}

		public void Finish ()
		{
			SearchText = (KindLabel + " " + Title + " " + Subtitle + " " + Keywords).ToLowerInvariant ();
		}

		public static SearchEntry Command (string title, string subtitle, EntryAction action, string root, string keywords)
		{
			var entry = new SearchEntry {
				Kind = EntryKind.Command,
				Action = action,
				Title = title,
				Subtitle = subtitle,
				WorkingDirectory = root,
				Keywords = keywords
			};
			entry.Finish ();
			return entry;
		}
	}

	public sealed class ScriptInfo
	{
		public string Name { get; set; } = "";
		public string Command { get; set; } = "";
	}

	public sealed class PackageInfo
	{
		public string Directory { get; set; } = "";
		public string Name { get; set; } = "";
		public PackageManager Manager { get; set; }
		public List<ScriptInfo> Scripts { get; } = new List<ScriptInfo> ();
		public List<string> Dependencies { get; } = new List<string> ();
		public string TestScript { get; set; } = "";
		public string BuildScript { get; set; } = "";

		public bool HasDependency (string name)
		{
			if (string.IsNullOrEmpty (name))
				return false;
			foreach (var dependency in Dependencies) {
				if (string.Equals (dependency, name, StringComparison.OrdinalIgnoreCase))
					return true;
			}
			return false;
		}
	}
}
