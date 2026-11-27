using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace Omnia.BunNodeTests.Execution
{
	/// <summary>
	/// TAP parser used for `node --test --test-reporter=tap`. It understands the
	/// subset Node emits: "# Subtest:" suite markers, ok/not ok lines, SKIP/TODO/
	/// EXPECTED FAILURE directives, and the YAML diagnostic block that follows a
	/// test point. Suite points are not counted as tests; failing suites that did
	/// not fail because of a child (for example a describe callback that threw) are
	/// surfaced as errors.
	/// </summary>
	public static class TapParser
	{
		static readonly Regex TestLineRegex = new Regex (
			@"^(?<indent>[ \t]*)(?<status>not ok|ok)\b\s*(?<number>\d+)?\s*(?:-\s*)?(?<rest>.*)$",
			RegexOptions.Compiled);

		static readonly Regex SummaryRegex = new Regex (
			@"^#\s*(?<key>tests|pass|fail|cancelled|skipped|todo)\s+(?<count>\d+)\s*$",
			RegexOptions.Compiled | RegexOptions.IgnoreCase);

		public static ParsedTestRun Parse (string output, int exitCode, string workingDirectory)
		{
			var run = new ParsedTestRun {
				ExitCode = exitCode,
				Output = output ?? ""
			};

			if (string.IsNullOrEmpty (output))
				return run;

			var roots = new List<TapNode> ();
			var stack = new List<TapNode> ();
			TapNode last = null;
			var yaml = new List<string> ();
			var inYaml = false;

			var lines = output.Replace ("\r\n", "\n").Replace ('\r', '\n').Split ('\n');
			foreach (var raw in lines) {
				var line = raw.TrimEnd ();
				var trimmed = line.Trim ();
				if (trimmed.Length == 0)
					continue;

				if (trimmed.StartsWith ("TAP version", StringComparison.OrdinalIgnoreCase))
					continue;

				if (trimmed.StartsWith ("# Subtest:", StringComparison.OrdinalIgnoreCase)) {
					var indent = CountIndent (raw);
					var subtestName = trimmed.Substring ("# Subtest:".Length).Trim ();
					while (stack.Count > 0 && stack[stack.Count - 1].Indent >= indent)
						stack.RemoveAt (stack.Count - 1);
					var subtestNode = new TapNode { Name = subtestName, Indent = indent };
					Attach (roots, stack, subtestNode);
					stack.Add (subtestNode);
					last = null;
					continue;
				}

				if (trimmed == "---") {
					inYaml = true;
					yaml.Clear ();
					continue;
				}

				if (trimmed == "...") {
					inYaml = false;
					if (last != null)
						ApplyYaml (last, yaml);
					continue;
				}

				if (inYaml) {
					yaml.Add (raw);
					continue;
				}

				var summary = SummaryRegex.Match (trimmed);
				if (summary.Success) {
					var count = ParseInt (summary.Groups["count"].Value);
					switch (summary.Groups["key"].Value.ToLowerInvariant ()) {
					case "tests": run.SummaryTests = count; break;
					case "pass": run.SummaryPassed = count; break;
					case "fail": run.SummaryFailed = count; break;
					case "cancelled": run.SummaryErrors = count; break;
					case "skipped": run.SummarySkipped = count; break;
					case "todo": run.SummaryTodo = count; break;
					}
					run.HasSummary = true;
					continue;
				}

				var match = TestLineRegex.Match (raw);
				if (!match.Success)
					continue;

				var indent2 = CountIndent (raw);
				var status = match.Groups["status"].Value;
				var rest = match.Groups["rest"].Value.Trim ();
				string name;
				string directive;
				string reason;
				SplitDirective (rest, out name, out directive, out reason);

				while (stack.Count > 0 && stack[stack.Count - 1].Indent > indent2)
					stack.RemoveAt (stack.Count - 1);
				while (stack.Count > 0 && stack[stack.Count - 1].Indent == indent2 && stack[stack.Count - 1].HasResult)
					stack.RemoveAt (stack.Count - 1);

				TapNode node;
				if (stack.Count > 0 && stack[stack.Count - 1].Indent == indent2 &&
				    NamesEquivalent (stack[stack.Count - 1].Name, name)) {
					node = stack[stack.Count - 1];
					stack.RemoveAt (stack.Count - 1);
				} else {
					node = new TapNode { Name = name, Indent = indent2 };
					Attach (roots, stack, node);
				}

				node.Name = name;
				node.HasResult = true;
				node.Passed = string.Equals (status, "ok", StringComparison.OrdinalIgnoreCase);
				node.Directive = directive;
				node.Reason = reason;
				last = node;
				yaml.Clear ();
			}

			if (inYaml && last != null)
				ApplyYaml (last, yaml);

			var all = new List<TapNode> ();
			Collect (roots, all);

			foreach (var node in all) {
				if (!node.HasResult)
					continue;

				var isSuite = node.IsSuite;
				var hasType = !string.IsNullOrEmpty (node.Type);
				var isTest = hasType ? string.Equals (node.Type, "test", StringComparison.OrdinalIgnoreCase) : node.Children.Count == 0;
				if (isSuite)
					isTest = false;

				if (isTest) {
					run.Tests.Add (ToResult (node, workingDirectory));
					continue;
				}

				// A suite that failed for its own reason (for example a describe
				// callback threw) has no failing child to report. SubtestsFailed
				// suites are skipped because their children already carry the failure.
				if (!node.Passed && node.Children.Count == 0 &&
				    !string.Equals (node.FailureType, "subtestsFailed", StringComparison.OrdinalIgnoreCase)) {
					var result = ToResult (node, workingDirectory);
					result.Outcome = TestOutcome.Error;
					run.SuiteErrors.Add (result);
				}
			}

			if (!run.HasTests && run.HasSummary)
				run.HasSummary = true;

			return run;
		}

		static void Attach (List<TapNode> roots, List<TapNode> stack, TapNode node)
		{
			if (stack.Count == 0) {
				roots.Add (node);
				return;
			}

			var parent = stack[stack.Count - 1];
			node.Parent = parent;
			parent.Children.Add (node);
		}

		static void Collect (List<TapNode> nodes, List<TapNode> result)
		{
			foreach (var node in nodes) {
				result.Add (node);
				Collect (node.Children, result);
			}
		}

		static ParsedTestResult ToResult (TapNode node, string workingDirectory)
		{
			var outcome = TestOutcome.Passed;
			if (!string.IsNullOrEmpty (node.Directive)) {
				var directive = node.Directive.Trim ();
				if (directive.StartsWith ("SKIP", StringComparison.OrdinalIgnoreCase))
					outcome = TestOutcome.Skipped;
				else if (directive.StartsWith ("TODO", StringComparison.OrdinalIgnoreCase))
					outcome = TestOutcome.Todo;
				else if (directive.StartsWith ("EXPECTED FAILURE", StringComparison.OrdinalIgnoreCase))
					outcome = TestOutcome.Passed;
			}
			if (outcome == TestOutcome.Passed && !node.Passed)
				outcome = TestOutcome.Failed;

			var result = new ParsedTestResult {
				Name = node.Name,
				FullName = BuildFullName (node),
				Outcome = outcome,
				Duration = TimeSpan.FromMilliseconds (node.DurationMs),
				Message = node.Message,
				StackTrace = node.StackTrace,
				File = ResolveFile (node.File, workingDirectory),
				Line = node.Line
			};

			if (outcome == TestOutcome.Skipped && string.IsNullOrEmpty (result.Message))
				result.Message = node.Reason;
			if (outcome == TestOutcome.Todo && string.IsNullOrEmpty (result.Message))
				result.Message = node.Reason;
			return result;
		}

		static string BuildFullName (TapNode node)
		{
			var names = new List<string> ();
			var current = node.Parent;
			while (current != null) {
				if (!LooksLikeFileWrapper (current.Name))
					names.Add (current.Name);
				current = current.Parent;
			}
			names.Reverse ();
			names.Add (node.Name);
			return string.Join (" > ", names.ToArray ());
		}

		static bool LooksLikeFileWrapper (string name)
		{
			if (string.IsNullOrEmpty (name))
				return false;
			if (name.IndexOf ('/') < 0 && name.IndexOf ('\\') < 0)
				return false;
			var ext = Path.GetExtension (name);
			return string.Equals (ext, ".js", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".jsx", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".mjs", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".cjs", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".ts", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".tsx", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".mts", StringComparison.OrdinalIgnoreCase)
				|| string.Equals (ext, ".cts", StringComparison.OrdinalIgnoreCase);
		}

		static string ResolveFile (string file, string workingDirectory)
		{
			if (string.IsNullOrEmpty (file))
				return null;
			if (file.StartsWith ("file://", StringComparison.OrdinalIgnoreCase)) {
				try {
					return new Uri (file).LocalPath;
				} catch (Exception) {
				}
			}
			if (Path.IsPathRooted (file))
				return file;
			return Path.Combine (workingDirectory ?? "", file);
		}

		static void ApplyYaml (TapNode node, List<string> yaml)
		{
			for (int i = 0; i < yaml.Count; i++) {
				var line = yaml[i];
				var trimmed = line.Trim ();
				if (trimmed.Length == 0)
					continue;

				var colon = trimmed.IndexOf (':');
				if (colon <= 0)
					continue;

				var key = trimmed.Substring (0, colon).Trim ();
				var value = trimmed.Substring (colon + 1).Trim ();

				if (value == "|-" || value == "|" || value == ">-" || value == ">") {
					var block = new StringBuilder ();
					var baseIndent = CountIndent (line);
					for (int j = i + 1; j < yaml.Count; j++) {
						var next = yaml[j];
						if (next.Trim ().Length == 0) {
							block.AppendLine ();
							i = j;
							continue;
						}
						var nextIndent = CountIndent (next);
						if (nextIndent <= baseIndent)
							break;
						block.AppendLine (next.Substring (Math.Min (next.Length, nextIndent)));
						i = j;
					}
					value = block.ToString ().TrimEnd ();
				}

				switch (key.ToLowerInvariant ()) {
				case "type":
					node.Type = Unquote (value);
					node.IsSuite = string.Equals (node.Type, "suite", StringComparison.OrdinalIgnoreCase);
					break;
				case "duration_ms":
					double duration;
					if (double.TryParse (Unquote (value), NumberStyles.Float, CultureInfo.InvariantCulture, out duration))
						node.DurationMs = duration;
					break;
				case "failuretype":
					node.FailureType = Unquote (value);
					break;
				case "error":
					node.Message = Unquote (value);
					break;
				case "message":
					if (string.IsNullOrEmpty (node.Message))
						node.Message = Unquote (value);
					break;
				case "stack":
					node.StackTrace = value;
					break;
				case "location":
					ParseLocation (Unquote (value), node);
					break;
				}
			}
		}

		static void ParseLocation (string value, TapNode node)
		{
			if (string.IsNullOrEmpty (value))
				return;

			var lastColon = value.LastIndexOf (':');
			if (lastColon <= 0)
				return;
			var secondLastColon = value.LastIndexOf (':', lastColon - 1);
			if (secondLastColon <= 0)
				return;

			int line;
			if (int.TryParse (value.Substring (secondLastColon + 1, lastColon - secondLastColon - 1), NumberStyles.Integer, CultureInfo.InvariantCulture, out line))
				node.Line = line;
			node.File = value.Substring (0, secondLastColon);
		}

		static void SplitDirective (string rest, out string name, out string directive, out string reason)
		{
			name = rest.Trim ();
			directive = null;
			reason = null;

			var hash = -1;
			for (int i = 1; i < rest.Length; i++) {
				if (rest[i] == '#' && char.IsWhiteSpace (rest[i - 1])) {
					hash = i;
					break;
				}
			}
			if (hash < 0)
				return;

			name = rest.Substring (0, hash).Trim ();
			var tail = rest.Substring (hash + 1).Trim ();
			var space = tail.IndexOf (' ');
			if (space < 0) {
				directive = tail;
				return;
			}
			directive = tail.Substring (0, space).Trim ();
			reason = tail.Substring (space + 1).Trim ();
		}

		static bool NamesEquivalent (string a, string b)
		{
			return string.Equals ((a ?? "").Trim (), (b ?? "").Trim (), StringComparison.OrdinalIgnoreCase);
		}

		static int CountIndent (string line)
		{
			var count = 0;
			for (int i = 0; i < line.Length; i++) {
				if (line[i] == ' ')
					count++;
				else if (line[i] == '\t')
					count += 4;
				else
					break;
			}
			return count;
		}

		static int ParseInt (string value)
		{
			int result;
			int.TryParse (value, NumberStyles.Integer, CultureInfo.InvariantCulture, out result);
			return result;
		}

		static string Unquote (string value)
		{
			if (string.IsNullOrEmpty (value))
				return value;
			if (value.Length >= 2) {
				var first = value[0];
				var last = value[value.Length - 1];
				if ((first == '\'' && last == '\'') || (first == '"' && last == '"'))
					return value.Substring (1, value.Length - 2);
			}
			return value;
		}

		sealed class TapNode
		{
			public string Name { get; set; }
			public int Indent { get; set; }
			public bool HasResult { get; set; }
			public bool Passed { get; set; }
			public string Directive { get; set; }
			public string Reason { get; set; }
			public string Type { get; set; }
			public bool IsSuite { get; set; }
			public string FailureType { get; set; }
			public double DurationMs { get; set; }
			public string Message { get; set; }
			public string StackTrace { get; set; }
			public string File { get; set; }
			public int Line { get; set; }
			public TapNode Parent { get; set; }
			public List<TapNode> Children { get; } = new List<TapNode> ();
		}
	}
}
