using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using MonoDevelop.UnitTesting;
using Omnia.BunNodeTests.Detection;
using Omnia.BunNodeTests.Execution;

namespace Omnia.BunNodeTests
{
	public sealed class BunNodeTestScript : UnitTest
	{
		readonly PackageInfo package;

		public BunNodeTestScript (PackageInfo package)
			: base (string.IsNullOrEmpty (package.ScriptLabel) ? "test script" : package.ScriptLabel)
		{
			this.package = package;
			Title = string.IsNullOrEmpty (package.TestScript)
				? Name
				: Name + ": " + package.TestScript;
			TestId = "bunnode-script:" + PathUtil.StableHash (package.Directory).ToString ("x8");
		}

		public override int CountTestCases ()
		{
			return 1;
		}

		protected override UnitTestResult OnRun (TestContext testContext)
		{
			if (package.Plan == null || !package.Plan.ExecutableFound) {
				var result = UnitTestResult.CreateFailure (
					package.Plan != null && !string.IsNullOrEmpty (package.Plan.ExecutableHint)
						? package.Plan.ExecutableHint
						: "The test script executable was not found.", null);
				result.Errors = 1;
				return result;
			}

			var run = BunNodeTestRunner.Run (
				RunRequest.ForScript (package.Plan),
				testContext.Monitor, testContext.Monitor.CancellationToken);
			var aggregate = run.ToUnitTestResult ();
			if (aggregate != null && aggregate.IsFailure)
				aggregate.StackTrace = "at " + Name + " () [0.0] in " + package.PackageJsonPath + ":1\n" + (aggregate.StackTrace ?? "");
			return aggregate;
		}

		protected override Task OnBuild ()
		{
			return Task.CompletedTask;
		}

#if NETFRAMEWORK
		public override SourceCodeLocation SourceCodeLocation {
			get {
				return string.IsNullOrEmpty (package.PackageJsonPath) ? null
					: new SourceCodeLocation (package.PackageJsonPath, 1, 1);
			}
		}
#else
		public override Task<SourceCodeLocation> GetSourceCodeLocationAsync (CancellationToken ct)
		{
			return Task.FromResult (string.IsNullOrEmpty (package.PackageJsonPath) ? null
				: new SourceCodeLocation (package.PackageJsonPath, 1, 1));
		}
#endif
	}
}
