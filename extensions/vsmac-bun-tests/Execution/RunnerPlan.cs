using System;

namespace Omnia.BunNodeTests
{
	public enum RunnerKind
	{
		Bun,
		Node,
		NpmScript,
		BunScript
	}

	public sealed class ResolvedExecutable
	{
		public string Path { get; set; }
		public bool Found { get; set; }
		public string Hint { get; set; }

		public static ResolvedExecutable NotFound (string name, string hint)
		{
			return new ResolvedExecutable { Path = name, Found = false, Hint = hint };
		}
	}

	public sealed class RunnerPlan
	{
		public RunnerKind Kind { get; set; }
		public string Executable { get; set; }
		public bool ExecutableFound { get; set; }
		public string ExecutableHint { get; set; }
		public string WorkingDirectory { get; set; }
		public string PathPrepend { get; set; }
		public string ExtraArguments { get; set; }
		public int TimeoutSeconds { get; set; }
		public bool UseJUnit { get; set; }
		public string DisplayName { get; set; }
	}
}
