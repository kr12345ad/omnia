using System;
using System.Collections.Generic;
using System.Text;
using MonoDevelop.UnitTesting;

namespace Omnia.BunNodeTests.Execution
{
	public enum TestOutcome
	{
		Passed,
		Failed,
		Error,
		Skipped,
		Todo
	}

	public sealed class ParsedTestResult
	{
		public string Name { get; set; }
		public string FullName { get; set; }
		public TestOutcome Outcome { get; set; }
		public TimeSpan Duration { get; set; }
		public string Message { get; set; }
		public string StackTrace { get; set; }
		public string File { get; set; }
		public int Line { get; set; }

		public ParsedTestResult ()
		{
			Name = "";
			FullName = "";
		}

		public UnitTestResult ToUnitTestResult ()
		{
			var result = new UnitTestResult { Time = Duration };
			switch (Outcome) {
			case TestOutcome.Passed:
				result.Status = ResultStatus.Success;
				result.Passed = 1;
				break;
			case TestOutcome.Failed:
				result.Status = ResultStatus.Failure;
				result.Failures = 1;
				result.Message = Message;
				result.StackTrace = StackTrace;
				break;
			case TestOutcome.Error:
				result.Status = ResultStatus.Failure;
				result.Errors = 1;
				result.Message = Message;
				result.StackTrace = StackTrace;
				break;
			case TestOutcome.Skipped:
				result.Status = ResultStatus.Ignored;
				result.Skipped = 1;
				result.Message = Message;
				break;
			default:
				result.Status = ResultStatus.Ignored;
				result.Ignored = 1;
				result.Message = Message;
				break;
			}
			return result;
		}
	}

	public sealed class ParsedTestRun
	{
		public List<ParsedTestResult> Tests { get; set; }
		public List<ParsedTestResult> SuiteErrors { get; set; }
		public int ExitCode { get; set; }
		public string Output { get; set; }
		public string Error { get; set; }
		public bool TimedOut { get; set; }
		public bool Canceled { get; set; }
		public bool Started { get; set; }

		public bool HasSummary { get; set; }
		public int SummaryTests { get; set; }
		public int SummaryPassed { get; set; }
		public int SummaryFailed { get; set; }
		public int SummaryErrors { get; set; }
		public int SummarySkipped { get; set; }
		public int SummaryTodo { get; set; }

		public ParsedTestRun ()
		{
			Tests = new List<ParsedTestResult> ();
			SuiteErrors = new List<ParsedTestResult> ();
			Started = true;
			Output = "";
			Error = "";
		}

		public bool HasTests {
			get { return Tests.Count > 0; }
		}

		public bool HasAnyResult {
			get { return HasTests || SuiteErrors.Count > 0 || HasSummary; }
		}

		public static ParsedTestRun Failure (string message, string output)
		{
			return new ParsedTestRun {
				Started = false,
				Error = message ?? "",
				Output = output ?? ""
			};
		}

		public ParsedTestResult Find (string name, HashSet<ParsedTestResult> used)
		{
			if (string.IsNullOrEmpty (name))
				return null;

			var wanted = Normalize (name);
			ParsedTestResult suffixMatch = null;

			foreach (var test in Tests) {
				if (used != null && used.Contains (test))
					continue;

				if (string.Equals (test.Name, wanted, StringComparison.Ordinal) ||
				    string.Equals (test.FullName, wanted, StringComparison.Ordinal))
					return test;

				if (string.Equals (test.Name, wanted, StringComparison.OrdinalIgnoreCase) ||
				    string.Equals (test.FullName, wanted, StringComparison.OrdinalIgnoreCase))
					return test;

				if (!string.IsNullOrEmpty (test.FullName) &&
				    (test.FullName.EndsWith (" > " + wanted, StringComparison.Ordinal) ||
				     test.FullName.EndsWith (" > " + wanted, StringComparison.OrdinalIgnoreCase)))
					suffixMatch = suffixMatch ?? test;
			}

			if (suffixMatch != null)
				return suffixMatch;

			if (Tests.Count == 1 && (used == null || !used.Contains (Tests[0])))
				return Tests[0];

			return null;
		}

		public UnitTestResult ToUnitTestResult ()
		{
			var result = new UnitTestResult ();
			if (Canceled) {
				result.Status = ResultStatus.Inconclusive;
				result.Inconclusive = 1;
				result.Message = "Test run canceled.";
				result.ConsoleOutput = Truncate (Output);
				return result;
			}

			if (!Started) {
				result.Status = ResultStatus.Failure;
				result.Errors = 1;
				result.Message = string.IsNullOrEmpty (Error) ? "The test runner could not be started." : Error;
				result.ConsoleOutput = Truncate (Output);
				return result;
			}

			int passed = 0;
			int failed = 0;
			int errors = 0;
			int skipped = 0;
			int todo = 0;
			var time = TimeSpan.Zero;
			ParsedTestResult firstFailure = null;

			if (HasSummary) {
				passed = SummaryPassed;
				failed = SummaryFailed;
				errors = SummaryErrors;
				skipped = SummarySkipped;
				todo = SummaryTodo;
			} else {
				foreach (var test in Tests) {
					time += test.Duration;
					switch (test.Outcome) {
					case TestOutcome.Passed:
						passed++;
						break;
					case TestOutcome.Failed:
						failed++;
						if (firstFailure == null)
							firstFailure = test;
						break;
					case TestOutcome.Error:
						errors++;
						if (firstFailure == null)
							firstFailure = test;
						break;
					case TestOutcome.Skipped:
						skipped++;
						break;
					default:
						todo++;
						break;
					}
				}
				foreach (var suiteError in SuiteErrors) {
					errors++;
					if (firstFailure == null)
						firstFailure = suiteError;
				}
			}

			if (TimedOut) {
				errors++;
				if (string.IsNullOrEmpty (Error))
					Error = "The test runner timed out.";
			}

			if (!HasSummary && !HasTests && SuiteErrors.Count == 0 && !TimedOut && string.IsNullOrEmpty (Error)) {
				if (ExitCode == 0) {
					result.Status = ResultStatus.Inconclusive;
					result.Inconclusive = 1;
					result.Message = "The runner completed but did not produce parseable per-test results.";
				} else {
					result.Status = ResultStatus.Failure;
					result.Errors = 1;
					result.Message = "The runner exited with code " + ExitCode + " but did not produce parseable test results.";
				}
				result.ConsoleOutput = Truncate (Output);
				return result;
			}

			result.Passed = passed;
			result.Failures = failed;
			result.Errors = errors;
			result.Skipped = skipped;
			result.Ignored = todo;
			result.Time = time;

			if (failed + errors > 0) {
				result.Status = ResultStatus.Failure;
				result.Message = firstFailure != null ? firstFailure.Message : (Error ?? "");
				result.StackTrace = firstFailure != null ? firstFailure.StackTrace : null;
			} else if (passed > 0) {
				result.Status = ResultStatus.Success;
			} else if (skipped + todo > 0) {
				result.Status = ResultStatus.Ignored;
			} else {
				result.Status = ResultStatus.Inconclusive;
				result.Inconclusive = 1;
				if (string.IsNullOrEmpty (result.Message))
					result.Message = "No tests were reported.";
			}

			if (string.IsNullOrEmpty (result.Message) && !string.IsNullOrEmpty (Error))
				result.Message = Error;
			result.ConsoleOutput = Truncate (Output);
			return result;
		}

		static string Normalize (string name)
		{
			var value = name.Trim ();
			if (value.StartsWith ("- ", StringComparison.Ordinal))
				value = value.Substring (2).Trim ();
			return value;
		}

		static string Truncate (string value)
		{
			const int max = 64 * 1024;
			if (string.IsNullOrEmpty (value) || value.Length <= max)
				return value ?? "";
			return value.Substring (0, max) + "\n... output truncated ...";
		}
	}
}
