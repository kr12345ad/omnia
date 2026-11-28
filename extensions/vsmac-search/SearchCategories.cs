namespace Omnia.Search
{
	/// <summary>Test cases: literal test('...')/it('...') names and test files.</summary>
	public sealed class CasesSearchCategory : OmniaSearchCategory
	{
		public CasesSearchCategory ()
			: base (SearchCategoryNames.Cases,
				new[] { EntryKind.Test, EntryKind.TestFile },
				new[] { "test", "tests", "case", "cases", "spec", "specs", "run" })
		{
		}
	}

	/// <summary>Package scripts (build, dev, test, custom tasks).</summary>
	public sealed class TasksSearchCategory : OmniaSearchCategory
	{
		public TasksSearchCategory ()
			: base (SearchCategoryNames.Tasks,
				new[] { EntryKind.Task },
				new[] { "task", "tasks", "script", "scripts", "run" })
		{
		}
	}

	/// <summary>Build, rebuild, test-all, and Git commands.</summary>
	public sealed class CommandsSearchCategory : OmniaSearchCategory
	{
		public CommandsSearchCategory ()
			: base (SearchCategoryNames.Commands,
				new[] { EntryKind.Command },
				new[] { "command", "commands", "build", "rebuild", "git", "run" })
		{
		}
	}
}
