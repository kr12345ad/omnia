using System;
using System.Collections.Generic;

namespace Omnia.Search
{
	public enum SearchIntent
	{
		Plain,
		Test,
		Task,
		Run,
		Build,
		Rebuild,
		TestAll,
		GitStatus
	}

	public sealed class ParsedQuery
	{
		public SearchIntent Intent { get; set; }
		public string Argument { get; set; } = "";
		public string Description { get; set; } = "";
	}

	/// <summary>
	/// Deterministic intent grammar. Tags are parsed by the IDE
	/// (tag:pattern); the same verbs are also recognized with a space prefix
	/// because SearchPopupSearchPattern leaves "test foo" as a plain pattern.
	/// There is no language model here: verbs pick a candidate class and
	/// FuzzyMatcher ranks the remaining strings.
	/// </summary>
	public static class IntentParser
	{
		public static readonly string[] Tags = { "test", "task", "run", "build", "git" };

		public static bool IsKnownTag (string tag)
		{
			if (string.IsNullOrEmpty (tag))
				return false;
			foreach (var known in Tags) {
				if (string.Equals (known, tag, StringComparison.OrdinalIgnoreCase))
					return true;
			}
			return false;
		}

		public static ParsedQuery Parse (string tag, string pattern, string unparsed)
		{
			tag = (tag ?? "").Trim ();
			pattern = (pattern ?? "").Trim ();
			if (tag.Length > 0) {
				switch (tag.ToLowerInvariant ()) {
				case "test":
					if (string.Equals (pattern, "all", StringComparison.OrdinalIgnoreCase))
						return Action (SearchIntent.TestAll, "run tests");
					return Intent (SearchIntent.Test, pattern, "tests");
				case "task":
					return Intent (SearchIntent.Task, pattern, "tasks");
				case "run":
					return ParseRun (pattern);
				case "build":
					return IsRebuild (pattern) ? Action (SearchIntent.Rebuild, "rebuild") : Action (SearchIntent.Build, "build");
				case "git":
					return Action (SearchIntent.GitStatus, "git status");
				}
			}

			var raw = pattern.Length > 0 ? pattern : (unparsed ?? "").Trim ();
			return Parse (raw);
		}

		public static ParsedQuery Parse (string raw)
		{
			var text = (raw ?? "").Trim ();
			if (text.Length == 0)
				return Plain ("");

			var lower = text.ToLowerInvariant ();

			var colon = text.IndexOf (':');
			if (colon > 0 && colon < text.Length - 1) {
				var prefix = text.Substring (0, colon);
				if (IsKnownTag (prefix))
					return Parse (prefix, text.Substring (colon + 1), text);
			}

			if (lower == "build" || lower == "compile" || lower == "build workspace")
				return Action (SearchIntent.Build, "build");
			if (lower == "rebuild" || lower == "recompile" || lower == "clean build" || lower == "full build")
				return Action (SearchIntent.Rebuild, "rebuild");
			if (lower == "run tests" || lower == "run all tests" || lower == "test all" || lower == "all tests")
				return Action (SearchIntent.TestAll, "run tests");
			if (lower == "git status" || lower == "git changes" || lower == "status" || lower == "git")
				return Action (SearchIntent.GitStatus, "git status");

			if (lower == "test" || lower == "tests" || lower == "spec" || lower == "specs")
				return Intent (SearchIntent.Test, "", "tests");
			if (lower == "task" || lower == "tasks" || lower == "script" || lower == "scripts")
				return Intent (SearchIntent.Task, "", "tasks");
			if (lower == "run")
				return Intent (SearchIntent.Run, "", "tasks and tests");

			foreach (var prefix in new[] { "run test ", "run tests for ", "run spec ", "test ", "tests ", "spec ", "specs " }) {
				if (lower.StartsWith (prefix, StringComparison.Ordinal))
					return Intent (SearchIntent.Test, text.Substring (prefix.Length).Trim (), "test");
			}

			foreach (var prefix in new[] { "run task ", "run script ", "task ", "tasks ", "script ", "scripts ", "npm ", "bun " }) {
				if (lower.StartsWith (prefix, StringComparison.Ordinal)) {
					var argument = text.Substring (prefix.Length).Trim ();
					if (argument.StartsWith ("run ", StringComparison.OrdinalIgnoreCase))
						argument = argument.Substring (4).Trim ();
					return Intent (SearchIntent.Task, argument, "task");
				}
			}

			if (lower.StartsWith ("run ", StringComparison.Ordinal))
				return ParseRun (text.Substring (4).Trim ());

			return Plain (text);
		}

		static ParsedQuery ParseRun (string argument)
		{
			argument = (argument ?? "").Trim ();
			var lower = argument.ToLowerInvariant ();
			if (lower.Length == 0)
				return Intent (SearchIntent.Run, "", "tasks and tests");
			if (lower == "tests" || lower == "all tests" || lower == "test all")
				return Action (SearchIntent.TestAll, "run tests");
			if (lower == "build" || lower == "compile")
				return Action (SearchIntent.Build, "build");
			if (lower == "rebuild" || lower == "recompile")
				return Action (SearchIntent.Rebuild, "rebuild");
			if (lower == "git status" || lower == "status")
				return Action (SearchIntent.GitStatus, "git status");
			if (lower.StartsWith ("test ", StringComparison.Ordinal))
				return Intent (SearchIntent.Test, argument.Substring (5).Trim (), "test");
			if (lower.StartsWith ("task ", StringComparison.Ordinal))
				return Intent (SearchIntent.Task, argument.Substring (5).Trim (), "task");
			return Intent (SearchIntent.Run, argument, "run");
		}

		static bool IsRebuild (string pattern)
		{
			var lower = (pattern ?? "").ToLowerInvariant ();
			return lower.Contains ("rebuild") || lower.Contains ("recompile") ||
				lower.Contains ("clean") || lower.Contains ("full");
		}

		static ParsedQuery Plain (string argument)
		{
			return new ParsedQuery {
				Intent = SearchIntent.Plain,
				Argument = argument,
				Description = "all entries"
			};
		}

		static ParsedQuery Intent (SearchIntent intent, string argument, string description)
		{
			return new ParsedQuery {
				Intent = intent,
				Argument = argument,
				Description = description
			};
		}

		static ParsedQuery Action (SearchIntent intent, string description)
		{
			return new ParsedQuery {
				Intent = intent,
				Argument = "",
				Description = description
			};
		}
	}
}
