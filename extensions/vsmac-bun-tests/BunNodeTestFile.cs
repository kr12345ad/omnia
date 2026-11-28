using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using MonoDevelop.UnitTesting;
using Omnia.BunNodeTests.Detection;
using Omnia.BunNodeTests.Execution;

namespace Omnia.BunNodeTests
{
	public sealed class BunNodeTestFile : UnitTestGroup
	{
		readonly PackageInfo package;
		readonly TestFileInfo file;

		public BunNodeTestFile (PackageInfo package, TestFileInfo file)
			: base (string.IsNullOrEmpty (file.RelativePath) ? Path.GetFileName (file.Path) : file.RelativePath)
		{
			this.package = package;
			this.file = file;
			Title = string.IsNullOrEmpty (file.RelativePath) ? Path.GetFileName (file.Path) : file.RelativePath;
			TestId = "bunnode-file:" + PathUtil.StableHash (file.Path).ToString ("x8");
		}

		public string AbsolutePath {
			get { return file.Path; }
		}

		public RunnerPlan Plan {
			get { return package.Plan; }
		}

		protected override void OnCreateTests ()
		{
			var cases = TestSourceParser.Parse (file.Content);
			if (cases.Count == 0) {
				Tests.Add (new BunNodeTestCase (this, "(file)", null, 1, false, false, true));
				return;
			}

			foreach (var testCase in cases)
				Tests.Add (new BunNodeTestCase (this, testCase.Name, testCase.SourceName, testCase.Line,
					testCase.IsSkipped, testCase.IsTodo, false));
		}

		protected override UnitTestResult OnRun (TestContext testContext)
		{
			var run = BunNodeTestRunner.Run (
				RunRequest.ForFile (package.Plan, file.Path, null),
				testContext.Monitor, testContext.Monitor.CancellationToken);

			var aggregate = run.ToUnitTestResult ();
			Distribute (run, testContext);
			return Decorate (aggregate);
		}

		void Distribute (ParsedTestRun run, TestContext testContext)
		{
			var used = new HashSet<ParsedTestResult> ();
			foreach (var test in Tests) {
				var testCase = test as BunNodeTestCase;
				if (testCase == null)
					continue;

				UnitTestResult result;
				if (!run.Started || run.Canceled || run.TimedOut) {
					result = run.ToUnitTestResult ();
				} else if (testCase.IsFallback) {
					result = run.ToUnitTestResult ();
				} else if (run.Tests.Count == 0 && run.HasSummary) {
					// A suite-level failure (missing module, syntax error, failed
					// before hook) reports only aggregate counts. Every case in the
					// file failed to run, so show failure — not inconclusive.
					if (run.SummaryFailed + run.SummaryErrors > 0) {
						var failure = UnitTestResult.CreateFailure (
							"The test file failed before individual results were reported.", null);
						failure.Failures = 1;
						failure.ConsoleOutput = run.Output;
						result = failure;
					} else {
						result = UnitTestResult.CreateInconclusive (
							"The runner reported only aggregate counts, so this test could not be mapped individually.");
						result.Inconclusive = 1;
						result.ConsoleOutput = run.Output;
					}
				} else if (run.Tests.Count == 0) {
					result = run.ToUnitTestResult ();
				} else {
					var match = run.Find (testCase.SourceName, used);
					if (match != null) {
						used.Add (match);
						result = testCase.MapResult (match);
					} else if (testCase.IsSkipped || testCase.IsTodo) {
						result = UnitTestResult.CreateIgnored ("Not reported by the runner; marked skip/todo in source.");
						result.Ignored = 1;
					} else {
						result = UnitTestResult.CreateInconclusive (
							"The runner did not report this test. Dynamic names, test.each and duplicate names cannot be mapped reliably.");
						result.Inconclusive = 1;
						result.ConsoleOutput = run.Output;
					}
				}

				try {
#if NETFRAMEWORK
					testContext.Monitor.BeginTest (testCase);
					testContext.Monitor.EndTest (testCase, result);
#else
					testContext.Monitor.ReportTestResult (testCase, result);
#endif
				} catch (Exception) {
				}
				testCase.RegisterResult (testContext, result);
			}
		}

		protected override Task OnBuild ()
		{
			return Task.CompletedTask;
		}

		UnitTestResult Decorate (UnitTestResult result)
		{
			if (result != null && result.IsFailure) {
				var frame = "at " + Name + " () [0.0] in " + file.Path + ":1";
				result.StackTrace = frame + "\n" + (result.StackTrace ?? "");
			}
			return result;
		}

#if NETFRAMEWORK
		public override SourceCodeLocation SourceCodeLocation {
			get { return new SourceCodeLocation (file.Path, 1, 1); }
		}
#else
		public override Task<SourceCodeLocation> GetSourceCodeLocationAsync (CancellationToken ct)
		{
			return Task.FromResult (new SourceCodeLocation (file.Path, 1, 1));
		}
#endif
	}
}
