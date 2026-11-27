using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Omnia.BunNodeTests.Detection
{
	/// <summary>
	/// Cheap static discovery of test names. This is intentionally not a JavaScript
	/// parser: it recognizes literal first arguments of test()/it() calls, which is
	/// enough to build a useful tree for the common Bun/Node style. Dynamic names,
	/// test.each, helper-generated tests and names built by concatenation fall back
	/// to a file-level node.
	/// </summary>
	public static class TestSourceParser
	{
		static readonly Regex TestCallRegex = new Regex (
			@"(?:^|[^\w$.])(?<fn>test|it)(?:\.(?<modifier>only|skip|todo|concurrent|failing))?\s*\(\s*(?<quote>['""`])(?<name>(?:\\.|(?!\k<quote>)[^\\])*)\k<quote>",
			RegexOptions.Compiled);

		public static List<TestCaseInfo> Parse (string content)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			var seen = new Dictionary<string, int> (StringComparer.Ordinal);
			var lines = content.Replace ("\r\n", "\n").Replace ('\r', '\n').Split ('\n');
			for (int lineIndex = 0; lineIndex < lines.Length; lineIndex++) {
				var line = lines[lineIndex];
				foreach (Match match in TestCallRegex.Matches (line)) {
					if (IsCommented (line, match.Index))
						continue;

					var name = Unescape (match.Groups["name"].Value);
					if (string.IsNullOrWhiteSpace (name) || name.IndexOf ("${", StringComparison.Ordinal) >= 0)
						continue;

					var modifier = match.Groups["modifier"].Value;
					var isSkipped = string.Equals (modifier, "skip", StringComparison.OrdinalIgnoreCase);
					var isTodo = string.Equals (modifier, "todo", StringComparison.OrdinalIgnoreCase);

					var tailStart = Math.Min (line.Length, match.Index + match.Length);
					var tail = line.Substring (tailStart);
					if (tail.IndexOf ("skip:", StringComparison.OrdinalIgnoreCase) >= 0)
						isSkipped = true;
					if (tail.IndexOf ("todo:", StringComparison.OrdinalIgnoreCase) >= 0)
						isTodo = true;

					int count;
					seen.TryGetValue (name, out count);
					seen[name] = count + 1;
					var displayName = count == 0 ? name : name + " (#" + (count + 1) + ")";

					result.Add (new TestCaseInfo {
						Name = displayName,
						SourceName = name,
						Line = lineIndex + 1,
						IsSkipped = isSkipped,
						IsTodo = isTodo
					});
				}
			}
			return result;
		}

		static bool IsCommented (string line, int index)
		{
			var slash = line.IndexOf ("//", StringComparison.Ordinal);
			if (slash >= 0 && slash < index)
				return true;
			var block = line.IndexOf ("/*", StringComparison.Ordinal);
			if (block >= 0 && block < index) {
				var end = line.IndexOf ("*/", block + 2, StringComparison.Ordinal);
				if (end < 0 || end > index)
					return true;
			}
			return false;
		}

		static string Unescape (string value)
		{
			if (string.IsNullOrEmpty (value) || value.IndexOf ('\\') < 0)
				return value;

			var sb = new StringBuilder (value.Length);
			for (int i = 0; i < value.Length; i++) {
				var c = value[i];
				if (c != '\\' || i + 1 >= value.Length) {
					sb.Append (c);
					continue;
				}

				var escape = value[++i];
				switch (escape) {
				case 'n': sb.Append ('\n'); break;
				case 'r': sb.Append ('\r'); break;
				case 't': sb.Append ('\t'); break;
				case 'b': sb.Append ('\b'); break;
				case 'f': sb.Append ('\f'); break;
				case '\\': sb.Append ('\\'); break;
				case '\'': sb.Append ('\''); break;
				case '"': sb.Append ('"'); break;
				case '`': sb.Append ('`'); break;
				case 'u':
					if (i + 4 < value.Length) {
						int code;
						if (int.TryParse (value.Substring (i + 1, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code)) {
							sb.Append ((char)code);
							i += 4;
							break;
						}
					}
					sb.Append ("\\u");
					break;
				case 'x':
					if (i + 2 < value.Length) {
						int code;
						if (int.TryParse (value.Substring (i + 1, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code)) {
							sb.Append ((char)code);
							i += 2;
							break;
						}
					}
					sb.Append ("\\x");
					break;
				default:
					sb.Append (escape);
					break;
				}
			}
			return sb.ToString ();
		}
	}
}
