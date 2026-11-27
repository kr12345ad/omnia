using System;
using System.IO;
using System.Threading;
using MonoDevelop.UnitTesting;

namespace Omnia.BunNodeTests.Execution
{
	public static class BunNodeTestRunner
	{
		public static ParsedTestRun Run (RunRequest request, ITestProgressMonitor monitor, CancellationToken token)
		{
			if (request == null || request.Plan == null)
				return ParsedTestRun.Failure ("No Bun/Node runner plan was available.", "");

			if (!request.Plan.ExecutableFound) {
				var message = string.IsNullOrEmpty (request.Plan.ExecutableHint)
					? request.Plan.Executable + " was not found."
					: request.Plan.ExecutableHint;
				return ParsedTestRun.Failure (message, "");
			}

			var spec = RunnerCommandBuilder.Build (request);
			var process = ProcessRunner.Run (spec, monitor, token);
			if (!process.Started) {
				var message = string.IsNullOrEmpty (process.StartError)
					? "The test runner could not be started."
					: process.StartError;
				return ParsedTestRun.Failure (message, process.Output);
			}

			// Older Bun versions may not know --reporter=junit. If the flag was
			// rejected, retry once without it and use the console parser.
			if (request.Plan.Kind == RunnerKind.Bun && request.Plan.UseJUnit &&
			    !process.TimedOut && !process.Canceled &&
			    (string.IsNullOrEmpty (spec.JUnitPath) || !File.Exists (spec.JUnitPath)) &&
			    LooksLikeUnsupportedReporter (process.Output)) {
				if (!string.IsNullOrEmpty (spec.JUnitPath)) {
					try { if (File.Exists (spec.JUnitPath)) File.Delete (spec.JUnitPath); } catch (Exception) { }
				}
				var fallbackPlan = ClonePlan (request.Plan);
				fallbackPlan.UseJUnit = false;
				var fallbackRequest = RunRequest.ForFile (fallbackPlan, request.FilePath, request.Filter);
				spec = RunnerCommandBuilder.Build (fallbackRequest);
				process = ProcessRunner.Run (spec, monitor, token);
				if (!process.Started) {
					var message = string.IsNullOrEmpty (process.StartError)
						? "The test runner could not be started."
						: process.StartError;
					return ParsedTestRun.Failure (message, process.Output);
				}
			}

			ParsedTestRun run = null;
			try {
				if (request.Plan.Kind == RunnerKind.Bun && !string.IsNullOrEmpty (spec.JUnitPath) && File.Exists (spec.JUnitPath)) {
					try {
						run = JUnitParser.Parse (spec.JUnitPath, process.ExitCode, process.Output, request.Plan.WorkingDirectory);
					} catch (Exception ex) {
						run = TapParser.Parse (process.Output, process.ExitCode, request.Plan.WorkingDirectory);
						run.Error = "JUnit output could not be parsed: " + ex.Message;
					}
				}

				if (run == null || (!run.HasAnyResult && !process.TimedOut && !process.Canceled)) {
					var tap = TapParser.Parse (process.Output, process.ExitCode, request.Plan.WorkingDirectory);
					if (tap.HasAnyResult || process.TimedOut || process.Canceled) {
						run = tap;
					} else {
						var console = ConsoleParser.Parse (process.Output, process.ExitCode, request.Plan.WorkingDirectory);
						run = console.HasAnyResult ? console : tap;
					}
				}
			} finally {
				if (!string.IsNullOrEmpty (spec.JUnitPath)) {
					try {
						if (File.Exists (spec.JUnitPath))
							File.Delete (spec.JUnitPath);
					} catch (Exception) {
					}
				}
			}

			if (run == null)
				run = new ParsedTestRun ();
			run.ExitCode = process.ExitCode;
			run.Output = process.Output;
			run.TimedOut = process.TimedOut;
			run.Canceled = process.Canceled;
			run.Started = true;
			if (process.TimedOut && string.IsNullOrEmpty (run.Error))
				run.Error = "The test runner timed out after " + request.Plan.TimeoutSeconds + " seconds.";
			return run;
		}

		static bool LooksLikeUnsupportedReporter (string output)
		{
			if (string.IsNullOrEmpty (output))
				return false;
			var text = output.ToLowerInvariant ();
			if (text.IndexOf ("reporter", StringComparison.Ordinal) < 0)
				return false;
			return text.IndexOf ("unknown", StringComparison.Ordinal) >= 0
				|| text.IndexOf ("unrecognized", StringComparison.Ordinal) >= 0
				|| text.IndexOf ("invalid", StringComparison.Ordinal) >= 0
				|| text.IndexOf ("unexpected", StringComparison.Ordinal) >= 0;
		}

		static RunnerPlan ClonePlan (RunnerPlan plan)
		{
			return new RunnerPlan {
				Kind = plan.Kind,
				Executable = plan.Executable,
				ExecutableFound = plan.ExecutableFound,
				ExecutableHint = plan.ExecutableHint,
				WorkingDirectory = plan.WorkingDirectory,
				PathPrepend = plan.PathPrepend,
				ExtraArguments = plan.ExtraArguments,
				TimeoutSeconds = plan.TimeoutSeconds,
				UseJUnit = plan.UseJUnit,
				DisplayName = plan.DisplayName
			};
		}
	}
}
