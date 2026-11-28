using System;
using System.Collections.Generic;

namespace Omnia.Search
{
	/// <summary>
	/// Lexical scoring only: exact/phrase matches, token containment, and a
	/// subsequence fallback. There are no embeddings and no semantic model here;
	/// the README says so explicitly.
	/// </summary>
	public static class FuzzyMatcher
	{
		public static int Score (string query, SearchEntry entry)
		{
			if (entry == null)
				return 0;
			if (string.IsNullOrWhiteSpace (query))
				return 1;

			var normalized = Normalize (query);
			if (normalized.Length == 0)
				return 1;

			var title = Normalize (entry.Title);
			var haystack = entry.SearchText ?? "";
			var score = 0;

			if (title.Length > 0) {
				if (string.Equals (title, normalized, StringComparison.Ordinal))
					score += 400;
				else if (title.StartsWith (normalized, StringComparison.Ordinal))
					score += 220;
				else if (title.IndexOf (normalized, StringComparison.Ordinal) >= 0)
					score += 140;
			}

			var tokens = normalized.Split (new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
			foreach (var token in tokens) {
				if (token.Length == 0)
					continue;

				var inTitle = title.IndexOf (token, StringComparison.Ordinal);
				var inHaystack = haystack.IndexOf (token, StringComparison.Ordinal);
				if (inTitle >= 0)
					score += 80;
				else if (inHaystack >= 0)
					score += 35;
				else {
					// Subsequence matching is deliberately limited to the title.
					// Running it over the whole haystack made short tokens match
					// unrelated rows through file paths and script commands.
					var fuzzy = SubsequenceScore (token, title);
					if (fuzzy == 0)
						return 0;
					score += fuzzy;
				}
			}

			if (score > 0 && title.Length > 0)
				score += Math.Max (0, 24 - title.Length / 8);
			return score;
		}

		public static string Normalize (string value)
		{
			if (string.IsNullOrEmpty (value))
				return "";
			var buffer = new char[value.Length];
			var length = 0;
			var lastWasSpace = true;
			for (int i = 0; i < value.Length; i++) {
				var c = value[i];
				if (char.IsLetterOrDigit (c) || c == '.' || c == '_' || c == '-' || c == '/' || c == ':' || c == '#') {
					buffer[length++] = char.ToLowerInvariant (c);
					lastWasSpace = false;
				} else if (!lastWasSpace) {
					buffer[length++] = ' ';
					lastWasSpace = true;
				}
			}
			return new string (buffer, 0, length).Trim ();
		}

		static int SubsequenceScore (string token, string candidate)
		{
			if (string.IsNullOrEmpty (token) || string.IsNullOrEmpty (candidate))
				return 0;

			var tokenIndex = 0;
			var gaps = 0;
			var first = -1;
			for (int i = 0; i < candidate.Length && tokenIndex < token.Length; i++) {
				if (candidate[i] != token[tokenIndex])
					continue;
				if (first < 0)
					first = i;
				tokenIndex++;
			}
			if (tokenIndex < token.Length)
				return 0;

			for (int i = first; i < candidate.Length; i++) {
				if (candidate[i] == ' ')
					gaps++;
			}
			var density = (int)(40.0 * token.Length / Math.Max (1, candidate.Length));
			return Math.Max (1, 30 + density - Math.Min (20, gaps));
		}
	}
}
