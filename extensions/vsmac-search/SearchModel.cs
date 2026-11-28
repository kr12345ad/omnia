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
		Node
	}

	public enum PackageManager
	{
		Npm,
		Bun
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
		public string TestScript { get; set; } = "";
		public string BuildScript { get; set; } = "";
	}
}
