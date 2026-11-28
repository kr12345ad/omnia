using System;
using System.Threading;
using System.Threading.Tasks;
using MonoDevelop.UnitTesting;
using Omnia.BunNodeTests.Detection;
using Omnia.BunNodeTests.Execution;

namespace Omnia.BunNodeTests
{
	public sealed class BunNodeTestCase : UnitTest
	{
		readonly BunNodeTestFile file;
		readonly string sourceName;
		readonly int line;
		readonly bool isSkipped;
		readonly bool isTodo;
		readonly bool isFallback;

		public BunNodeTestCase (BunNodeTestFile file, string name, string sourceName, int line,
			bool isSkipped, bool isTodo, bool isFallback)
			: base (name)
		{
			this.file = file;
			this.sourceName = sourceName;
			this.line = line;
			this.isSkipped = isSkipped;
			this.isTodo = isTodo;
			this.isFallback = isFallback;
			Title = name;
			TestId = "bunnode-case:" + PathUtil.StableHash (file.AbsolutePath + ":" + (sourceName ?? "") + ":" + line).ToString ("x8");
		}

		public string SourceName {
			get { return sourceName; }
		}

		public int Line {
			get { return line; }
		}

		public bool IsFallback {
			get { return isFallback; }
		}

		public bool IsSkipped {
			get { return isSkipped; }
		}

		public bool IsTodo {
			get { return isTodo; }
		}

		public override int CountTestCases ()
		{
			return 1;
		}

		protected override UnitTestResult OnRun (TestContext testContext)
		{
			if (isSkipped)
				return Ignored ("Skipped in source.");
			if (isTodo)
				return Ignored ("Marked todo in source.");

			if (isFallback) {
				var fallbackRun = BunNodeTestRunner.Run (
					RunRequest.ForFile (file.Plan, file.AbsolutePath, null),
					testContext.Monitor, testContext.Monitor.CancellationToken);
				return Decorate (fallbackRun.ToUnitTestResult ());
			}

			var filter = sourceName;
			// Run the whole file, not `-t <name>`. Bun marks every filtered-out
			// test as skipped, so per-case filtering made the pad look like it
			// skipped tests that were never run. Whole-file runs report every
			// test and we pick this case's result out of them.
			var request = RunRequest.ForFile (file.Plan, file.AbsolutePath, null);
			var run = BunNodeTestRunner.Run (request, testContext.Monitor, testContext.Monitor.CancellationToken);

			if (run.Canceled || run.TimedOut || !run.Started)
				return Decorate (run.ToUnitTestResult ());

			var match = run.Find (filter, null);
			if (match != null)
				return MapResult (match);

			if (run.Tests.Count == 1)
				return MapResult (run.Tests[0]);

			if (run.HasSummary && run.SummaryFailed + run.SummaryErrors > 0)
				return Decorate (run.ToUnitTestResult ());

			var inconclusive = UnitTestResult.CreateInconclusive (
				"The runner did not report this test. Dynamic names, test.each and duplicate names cannot be mapped reliably.");
			inconclusive.Inconclusive = 1;
			inconclusive.ConsoleOutput = Truncate (run.Output);
			return inconclusive;
		}

		protected override Task OnBuild ()
		{
			return Task.CompletedTask;
		}

		public UnitTestResult MapResult (ParsedTestResult parsed)
		{
			if (parsed == null)
				return null;
			if (isTodo && parsed.Outcome == TestOutcome.Skipped) {
				var todo = UnitTestResult.CreateIgnored ("Marked todo in source.");
				todo.Ignored = 1;
				return todo;
			}
			return Decorate (parsed.ToUnitTestResult ());
		}

		UnitTestResult Decorate (UnitTestResult result)
		{
			if (result == null)
				return null;

			if (result.IsFailure) {
				if (string.IsNullOrEmpty (result.Message))
					result.Message = "Test failed.";
				var frame = "at " + Name + " () [0.0] in " + file.AbsolutePath + ":" + Math.Max (1, line);
				result.StackTrace = frame + "\n" + (result.StackTrace ?? "");
			}
			return result;
		}

		static UnitTestResult Ignored (string message)
		{
			var result = UnitTestResult.CreateIgnored (message);
			result.Ignored = 1;
			return result;
		}

#if NETFRAMEWORK
		public override SourceCodeLocation SourceCodeLocation {
			get { return new SourceCodeLocation (file.AbsolutePath, Math.Max (1, line), 1); }
		}
#else
		public override Task<SourceCodeLocation> GetSourceCodeLocationAsync (CancellationToken ct)
		{
			return Task.FromResult (new SourceCodeLocation (file.AbsolutePath, Math.Max (1, line), 1));
		}
#endif

		static string Truncate (string value)
		{
			const int max = 32 * 1024;
			if (string.IsNullOrEmpty (value) || value.Length <= max)
				return value ?? "";
			return value.Substring (0, max) + "\n... output truncated ...";
		}
	}
}
