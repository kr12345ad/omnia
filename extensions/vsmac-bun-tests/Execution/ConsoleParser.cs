using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text.RegularExpressions;

namespace Omnia.BunNodeTests.Execution
{
	/// <summary>
	/// Fallback parser for package.json scripts and for Bun runs where the JUnit
	/// reporter is unavailable or disabled. Bun's console reporter does not print
	/// passing tests, so the pass count usually comes from the summary line; only
	/// failing/skipped tests have per-test detail here.
	/// </summary>
	public static class ConsoleParser
	{
		static readonly Regex MarkerRegex = new Regex (
			@"^\s*(?:\((?<paren>pass|fail|skip|todo)\)|(?<mark>✓|✔|✗|✖|»|×))\s+(?<name>.+?)(?:\s+\[(?<ms>[\d.]+)ms\]|\s+\((?<ms2>[\d.]+)ms\))?\s*$",
			RegexOptions.Compiled);

		static readonly Regex BunSummaryRegex = new Regex (
			@"^\s*(?<count>\d+)\s+(?<kind>pass|fail|skip|todo)\s*$",
			RegexOptions.Compiled | RegexOptions.IgnoreCase);

		static readonly Regex NodeSummaryRegex = new Regex (
			@"^\s*ℹ\s+(?<kind>tests|pass|fail|skipped|todo|cancelled)\s+(?<count>\d+)\s*$",
			RegexOptions.Compiled | RegexOptions.IgnoreCase);

		static readonly Regex JestSummaryRegex = new Regex (
			@"^\s*Tests:\s+(?<parts>.+)$",
			RegexOptions.Compiled | RegexOptions.IgnoreCase);

		static readonly Regex AnsiRegex = new Regex (
			@"\x1B\[[0-9;?]*[ -/]*[@-~]",
			RegexOptions.Compiled);

		public static ParsedTestRun Parse (string output, int exitCode, string workingDirectory)
		{
			var run = new ParsedTestRun {
				ExitCode = exitCode,
				Output = output ?? ""
			};

			if (string.IsNullOrEmpty (output))
				return run;

			var lines = output.Replace ("\r\n", "\n").Replace ('\r', '\n').Split ('\n');
			foreach (var rawLine in lines) {
				var line = AnsiRegex.Replace (rawLine, "");
				var marker = MarkerRegex.Match (line);
				if (marker.Success) {
					var kind = marker.Groups["paren"].Success ? marker.Groups["paren"].Value : marker.Groups["mark"].Value;
					var name = marker.Groups["name"].Value.Trim ();
					if (name.Length == 0)
						continue;

					var outcome = OutcomeFromMarker (kind);
					var durationText = marker.Groups["ms"].Success ? marker.Groups["ms"].Value : marker.Groups["ms2"].Value;
					double duration;
					double.TryParse (durationText, NumberStyles.Float, CultureInfo.InvariantCulture, out duration);

					var fullName = name;
					var leaf = name;
					var separator = name.LastIndexOf (" > ", StringComparison.Ordinal);
					if (separator >= 0)
						leaf = name.Substring (separator + 3).Trim ();

					run.Tests.Add (new ParsedTestResult {
						Name = leaf,
						FullName = fullName,
						Outcome = outcome,
						Duration = TimeSpan.FromMilliseconds (duration)
					});
					continue;
				}

				var bun = BunSummaryRegex.Match (line);
				if (bun.Success) {
					var count = ParseInt (bun.Groups["count"].Value);
					switch (bun.Groups["kind"].Value.ToLowerInvariant ()) {
					case "pass": run.SummaryPassed = count; break;
					case "fail": run.SummaryFailed = count; break;
					case "skip": run.SummarySkipped = count; break;
					case "todo": run.SummaryTodo = count; break;
					}
					run.HasSummary = true;
					continue;
				}

				var node = NodeSummaryRegex.Match (line);
				if (node.Success) {
					var count = ParseInt (node.Groups["count"].Value);
					switch (node.Groups["kind"].Value.ToLowerInvariant ()) {
					case "tests": run.SummaryTests = count; break;
					case "pass": run.SummaryPassed = count; break;
					case "fail": run.SummaryFailed = count; break;
					case "skipped": run.SummarySkipped = count; break;
					case "todo": run.SummaryTodo = count; break;
					case "cancelled": run.SummaryErrors = count; break;
					}
					run.HasSummary = true;
					continue;
				}

				var jest = JestSummaryRegex.Match (line);
				if (jest.Success) {
					ParseJestSummary (jest.Groups["parts"].Value, run);
				}
			}

			return run;
		}

		static TestOutcome OutcomeFromMarker (string marker)
		{
			switch (marker) {
			case "pass":
			case "✓":
			case "✔":
				return TestOutcome.Passed;
			case "skip":
			case "»":
				return TestOutcome.Skipped;
			case "todo":
				return TestOutcome.Todo;
			default:
				return TestOutcome.Failed;
			}
		}

		static void ParseJestSummary (string parts, ParsedTestRun run)
		{
			foreach (var rawPart in parts.Split (',')) {
				var part = rawPart.Trim ();
				var match = Regex.Match (part, @"(?<count>\d+)\s+(?<kind>failed|passed|skipped|todo|pending|total)", RegexOptions.IgnoreCase);
				if (!match.Success)
					continue;
				var count = ParseInt (match.Groups["count"].Value);
				switch (match.Groups["kind"].Value.ToLowerInvariant ()) {
				case "failed": run.SummaryFailed = count; break;
				case "passed": run.SummaryPassed = count; break;
				case "skipped":
				case "pending": run.SummarySkipped = count; break;
				case "todo": run.SummaryTodo = count; break;
				case "total": run.SummaryTests = count; break;
				}
				run.HasSummary = true;
			}
		}

		static int ParseInt (string value)
		{
			int result;
			int.TryParse (value, NumberStyles.Integer, CultureInfo.InvariantCulture, out result);
			return result;
		}
	}
}
