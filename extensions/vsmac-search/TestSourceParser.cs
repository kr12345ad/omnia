using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Omnia.Search
{
	public sealed class TestCaseInfo
	{
		public string Name { get; set; } = "";
		/// <summary>Name passed to the runner when it differs from the display name.</summary>
		public string RunName { get; set; } = "";
		public int Line { get; set; }
		public bool IsSkipped { get; set; }
		public bool IsTodo { get; set; }
	}

	/// <summary>
	/// Cheap static discovery of literal test names for every supported
	/// language. This is intentionally not a full parser for any language:
	/// it recognizes conventional test declarations and skips dynamic names.
	/// File-level entries remain the fallback for generated tests.
	/// </summary>
	public static class TestSourceParser
	{
		static readonly Regex JsTestCallRegex = new Regex (
			@"(?:^|[^\w$.])(?<fn>test|it)(?:\.(?<modifier>only|skip|todo|concurrent|failing))?\s*\(\s*(?<quote>['""`])(?<name>(?:\\.|(?!\k<quote>)[^\\])*)\k<quote>",
			RegexOptions.Compiled);

		static readonly Regex PythonDefRegex = new Regex (
			@"^\s*(?:async\s+)?def\s+(?<name>test[A-Za-z0-9_]*)\s*\(",
			RegexOptions.Compiled);

		static readonly Regex PythonClassRegex = new Regex (
			@"^\s*class\s+(?<name>[A-Za-z_][A-Za-z0-9_]*)\s*(?:\((?<bases>[^)]*)\))?\s*:",
			RegexOptions.Compiled);

		static readonly Regex RustTestAttributeRegex = new Regex (
			@"^\s*#\[\s*(?:tokio::test|async_std::test|actix_rt::test|test|rstest)\b",
			RegexOptions.Compiled);

		static readonly Regex RustFnRegex = new Regex (
			@"^\s*(?:pub\s+)?(?:async\s+)?fn\s+(?:r#)?(?<name>[A-Za-z_][A-Za-z0-9_]*)\s*[(<]",
			RegexOptions.Compiled);

		static readonly Regex GoTestRegex = new Regex (
			@"^\s*func\s+(?<name>Test[A-Z0-9_][A-Za-z0-9_]*)\s*\(",
			RegexOptions.Compiled);

		static readonly Regex RubySpecRegex = new Regex (
			@"^\s*(?<kw>it|specify|describe|context)\s*(?:\(?\s*)(?<quote>['""])(?<name>(?:\\.|(?!\k<quote>)[^\\])*)\k<quote>",
			RegexOptions.Compiled);

		static readonly Regex RubyDefRegex = new Regex (
			@"^\s*def\s+(?<name>test_[A-Za-z0-9_!?]*)",
			RegexOptions.Compiled);

		static readonly Regex PhpTestFunctionRegex = new Regex (
			@"^\s*(?:(?:public|protected|private|static|final|abstract)\s+)*function\s+(?<name>test[A-Za-z0-9_]*)\s*\(",
			RegexOptions.Compiled);

		static readonly Regex PhpFunctionRegex = new Regex (
			@"^\s*(?:(?:public|protected|private|static|final|abstract)\s+)*function\s+(?<name>[A-Za-z_][A-Za-z0-9_]*)\s*\(",
			RegexOptions.Compiled);

		static readonly Regex GoogleTestRegex = new Regex (
			@"\b(?:TEST|TEST_F|TEST_P|TYPED_TEST|TYPED_TEST_P)\s*\(\s*(?<suite>[A-Za-z_][A-Za-z0-9_]*)\s*,\s*(?<name>[A-Za-z_][A-Za-z0-9_]*)\s*\)",
			RegexOptions.Compiled);

		static readonly Regex CatchTestRegex = new Regex (
			@"\bTEST_CASE\s*\(\s*(?<quote>['""])(?<name>(?:\\.|(?!\k<quote>)[^\\])*)\k<quote>",
			RegexOptions.Compiled);

		static readonly Regex BoostTestRegex = new Regex (
			@"\bBOOST_(?:AUTO|FIXTURE)_TEST_CASE\s*\(\s*(?<name>[A-Za-z_][A-Za-z0-9_]*)",
			RegexOptions.Compiled);

		static readonly Regex CTestRegex = new Regex (
			@"\badd_test\s*\(\s*NAME\s+(?<name>""(?:[^""\\]|\\.)*""|'[^']*'|[^\s)]+)",
			RegexOptions.Compiled | RegexOptions.IgnoreCase);

		static readonly Regex JvmTestAnnotationRegex = new Regex (
			@"^\s*@(?:Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate)\b",
			RegexOptions.Compiled);

		static readonly Regex JvmSkipAnnotationRegex = new Regex (
			@"^\s*@(?:Disabled|Ignore)\b",
			RegexOptions.Compiled);

		static readonly Regex JavaMethodRegex = new Regex (
			@"^\s*(?:(?:public|protected|private|static|final|abstract|synchronized|native|strictfp|default)\s+)*(?:<[^>]+>\s+)?(?:[A-Za-z_$][A-Za-z0-9_$<>\[\],.?]*(?:\s*<[^>]*>)?\s+)+(?<name>[A-Za-z_$][A-Za-z0-9_$]*)\s*\(",
			RegexOptions.Compiled);

		static readonly Regex KotlinFunRegex = new Regex (
			@"^\s*(?:(?:public|private|protected|internal|suspend|inline|operator|override|open|final|tailrec|external|infix)\s+)*fun\s+(?:<[^>]+>\s*)?(?:`(?<bt>[^`]+)`|(?<name>[A-Za-z_][A-Za-z0-9_]*))\s*\(",
			RegexOptions.Compiled);

		static readonly Regex SwiftXcTestRegex = new Regex (
			@"^\s*(?:(?:public|private|internal|fileprivate|open|static|final|override|mutating|nonisolated)\s+)*func\s+(?<name>test[A-Za-z0-9_]*)\s*\(",
			RegexOptions.Compiled);

		static readonly Regex SwiftFuncRegex = new Regex (
			@"^\s*(?:(?:public|private|internal|fileprivate|open|static|final|override|mutating|nonisolated|consuming|borrowing)\s+)*func\s+(?<name>[A-Za-z_][A-Za-z0-9_]*)\s*\(",
			RegexOptions.Compiled);

		static readonly Regex SwiftTestAnnotationRegex = new Regex (
			@"^\s*@Test\b",
			RegexOptions.Compiled);

		static readonly Regex SwiftTestAnnotationFullRegex = new Regex (
			@"^\s*@Test(?:\s*\([^)]*\))?",
			RegexOptions.Compiled);

		static readonly Regex SwiftDisplayRegex = new Regex (
			@"@Test\s*\(\s*""(?<display>(?:\\.|[^""\\])*)""",
			RegexOptions.Compiled);

		static readonly Regex CSharpTestAttributeRegex = new Regex (
			@"^\s*\[\s*(?:Test|TestCase|TestCaseSource|Fact|Theory|TestMethod|DataTestMethod)(?:\([^\]\n]*\))?\s*\]",
			RegexOptions.Compiled);

		static readonly Regex CSharpSkipAttributeRegex = new Regex (
			@"^\s*\[.*(?:Ignore|Skip\s*=|Explicit)\b",
			RegexOptions.Compiled | RegexOptions.IgnoreCase);

		static readonly Regex CSharpMethodRegex = new Regex (
			@"^\s*(?:(?:public|private|protected|internal|static|async|virtual|override|sealed|new|extern|unsafe|partial)\s+)*(?:[A-Za-z_][A-Za-z0-9_<>\[\],.?]*(?:\s*<[^>]*>)?\s+)+(?<name>[A-Za-z_][A-Za-z0-9_]*)\s*\(",
			RegexOptions.Compiled);

		static readonly Regex FSharpTestAttributeRegex = new Regex (
			@"^\s*\[\s*<\s*(?:Test|Fact|Theory|TestMethod)\s*>\s*\]",
			RegexOptions.Compiled);

		static readonly Regex FSharpSkipAttributeRegex = new Regex (
			@"^\s*\[\s*<.*(?:Ignore|Explicit)\b",
			RegexOptions.Compiled | RegexOptions.IgnoreCase);

		static readonly Regex FSharpLetRegex = new Regex (
			@"^\s*(?:let\s+(?:(?<bt>``[^`]+``)|(?<name>[A-Za-z_][A-Za-z0-9_']*))|(?:member|override)\s+(?:this|_|[a-z][A-Za-z0-9_]*)\s*\.\s*(?:(?<bt>``[^`]+``)|(?<name>[A-Za-z_][A-Za-z0-9_']*)))\s*(?:\([^)]*\))?\s*=",
			RegexOptions.Compiled);

		static readonly Regex PhpTestAttributeRegex = new Regex (
			@"^\s*#\[\s*(?:[A-Za-z_\\][A-Za-z0-9_\\]*\\)?Test\s*\]",
			RegexOptions.Compiled);

		static readonly Regex PhpDocTestRegex = new Regex (
			@"^\s*(?:/\*\*|\*)\s*@test\b",
			RegexOptions.Compiled | RegexOptions.IgnoreCase);

		public static List<TestCaseInfo> Parse (string content)
		{
			return ParseJavaScript (content);
		}

		public static List<TestCaseInfo> Parse (string content, TestLanguage language)
		{
			switch (language) {
			case TestLanguage.Python: return ParsePython (content);
			case TestLanguage.Rust: return ParseRust (content);
			case TestLanguage.Cpp: return ParseCpp (content);
			case TestLanguage.Java: return ParseJvm (content, false);
			case TestLanguage.Kotlin: return ParseJvm (content, true);
			case TestLanguage.Swift: return ParseSwift (content);
			case TestLanguage.CSharp: return ParseDotnet (content, false);
			case TestLanguage.FSharp: return ParseDotnet (content, true);
			case TestLanguage.Go: return ParseGo (content);
			case TestLanguage.Ruby: return ParseRuby (content);
			case TestLanguage.Php: return ParsePhp (content);
			case TestLanguage.JavaScript:
			default:
				return ParseJavaScript (content);
			}
		}

		public static List<TestCaseInfo> ParseCmake (string content)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			foreach (Match match in CTestRegex.Matches (content)) {
				if (IsHashCommentedAt (content, match.Index))
					continue;
				var name = Unquote (match.Groups["name"].Value);
				Add (result, name, LineNumber (content, match.Index), false);
			}
			return result;
		}

		public static List<TestCaseInfo> ParseJavaScript (string content)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			var lines = SplitLines (content);
			for (int lineIndex = 0; lineIndex < lines.Length; lineIndex++) {
				var line = lines[lineIndex];
				foreach (Match match in JsTestCallRegex.Matches (line)) {
					if (IsCommented (line, match.Index))
						continue;

					var name = Unescape (match.Groups["name"].Value);
					if (string.IsNullOrWhiteSpace (name) || name.IndexOf ("${", StringComparison.Ordinal) >= 0)
						continue;

					var modifier = match.Groups["modifier"].Value;
					var tailStart = Math.Min (line.Length, match.Index + match.Length);
					var tail = line.Substring (tailStart);
					Add (result, name, lineIndex + 1,
						string.Equals (modifier, "skip", StringComparison.OrdinalIgnoreCase) ||
							tail.IndexOf ("skip:", StringComparison.OrdinalIgnoreCase) >= 0,
						null,
						string.Equals (modifier, "todo", StringComparison.OrdinalIgnoreCase) ||
							tail.IndexOf ("todo:", StringComparison.OrdinalIgnoreCase) >= 0);
				}
			}
			return result;
		}

		public static List<TestCaseInfo> ParsePython (string content)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			var lines = SplitLines (content);
			for (int i = 0; i < lines.Length; i++) {
				var line = lines[i];
				var trimmed = line.TrimStart ();
				if (IsHashComment (trimmed))
					continue;

				var classMatch = PythonClassRegex.Match (line);
				if (classMatch.Success) {
					var bases = classMatch.Groups["bases"].Value;
					var name = classMatch.Groups["name"].Value;
					if (name.StartsWith ("Test", StringComparison.Ordinal) ||
					    bases.IndexOf ("TestCase", StringComparison.Ordinal) >= 0)
						Add (result, name, i + 1, IsSkippedByPythonDecorator (lines, i));
					continue;
				}

				var defMatch = PythonDefRegex.Match (line);
				if (defMatch.Success)
					Add (result, defMatch.Groups["name"].Value, i + 1, IsSkippedByPythonDecorator (lines, i));
			}
			return result;
		}

		public static List<TestCaseInfo> ParseRust (string content)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			var lines = SplitLines (content);
			var pending = false;
			var skipped = false;
			for (int i = 0; i < lines.Length; i++) {
				var line = lines[i];
				var trimmed = line.Trim ();
				if (IsSlashComment (trimmed))
					continue;

				if (RustTestAttributeRegex.IsMatch (trimmed)) {
					pending = true;
					skipped |= trimmed.IndexOf ("ignore", StringComparison.OrdinalIgnoreCase) >= 0;
					var close = trimmed.IndexOf (']');
					if (close >= 0) {
						var rest = trimmed.Substring (close + 1);
						var inline = RustFnRegex.Match (rest);
						if (inline.Success) {
							Add (result, inline.Groups["name"].Value, i + 1, skipped);
							pending = false;
							skipped = false;
						}
					}
					continue;
				}

				if (!pending)
					continue;
				if (trimmed.Length == 0)
					continue;
				if (trimmed.StartsWith ("#[", StringComparison.Ordinal)) {
					skipped |= trimmed.IndexOf ("ignore", StringComparison.OrdinalIgnoreCase) >= 0;
					continue;
				}
				if (IsSlashComment (trimmed))
					continue;

				var fnMatch = RustFnRegex.Match (line);
				if (fnMatch.Success) {
					Add (result, fnMatch.Groups["name"].Value, i + 1, skipped);
					pending = false;
					skipped = false;
				} else if (!trimmed.StartsWith ("#", StringComparison.Ordinal)) {
					pending = false;
					skipped = false;
				}
			}
			return result;
		}

		public static List<TestCaseInfo> ParseCpp (string content)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			var lines = SplitLines (content);
			for (int i = 0; i < lines.Length; i++) {
				var line = lines[i];
				if (IsSlashComment (line.TrimStart ()) || line.TrimStart ().StartsWith ("*", StringComparison.Ordinal))
					continue;

				foreach (Match match in GoogleTestRegex.Matches (line)) {
					if (IsCommented (line, match.Index))
						continue;
					Add (result, match.Groups["suite"].Value + "." + match.Groups["name"].Value, i + 1, false);
				}
				foreach (Match match in CatchTestRegex.Matches (line)) {
					if (IsCommented (line, match.Index))
						continue;
					Add (result, Unescape (match.Groups["name"].Value), i + 1, false);
				}
				foreach (Match match in BoostTestRegex.Matches (line)) {
					if (IsCommented (line, match.Index))
						continue;
					Add (result, match.Groups["name"].Value, i + 1, false);
				}
			}
			return result;
		}

		public static List<TestCaseInfo> ParseJvm (string content, bool kotlin)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			var lines = SplitLines (content);
			var pending = false;
			var skipped = false;
			for (int i = 0; i < lines.Length; i++) {
				var line = lines[i];
				var trimmed = line.TrimStart ();
				if (IsSlashComment (trimmed) || trimmed.StartsWith ("*", StringComparison.Ordinal))
					continue;

				if (JvmTestAnnotationRegex.IsMatch (trimmed)) {
					pending = true;
					skipped |= JvmSkipAnnotationRegex.IsMatch (trimmed) ||
						HasSkipBefore (lines, i, JvmSkipAnnotationRegex);
					var rest = JvmTestAnnotationRegex.Replace (trimmed, "", 1);
					if (TryAddJvm (result, rest, i + 1, kotlin, skipped)) {
						pending = false;
						skipped = false;
					}
					continue;
				}

				if (!pending)
					continue;
				if (trimmed.Length == 0)
					continue;
				if (trimmed.StartsWith ("@", StringComparison.Ordinal)) {
					skipped |= JvmSkipAnnotationRegex.IsMatch (trimmed);
					continue;
				}
				if (TryAddJvm (result, line, i + 1, kotlin, skipped)) {
					pending = false;
					skipped = false;
				} else {
					pending = false;
					skipped = false;
				}
			}
			return result;
		}

		public static List<TestCaseInfo> ParseSwift (string content)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			var lines = SplitLines (content);
			var pending = false;
			var skipped = false;
			var display = "";
			var seen = new HashSet<string> (StringComparer.Ordinal);
			for (int i = 0; i < lines.Length; i++) {
				var line = lines[i];
				var trimmed = line.TrimStart ();
				if (IsSlashComment (trimmed) || trimmed.StartsWith ("*", StringComparison.Ordinal))
					continue;

				var xcTest = SwiftXcTestRegex.Match (line);
				if (xcTest.Success) {
					var name = xcTest.Groups["name"].Value;
					AddUnique (result, seen, name, name, i + 1, false);
				}

				if (SwiftTestAnnotationRegex.IsMatch (trimmed)) {
					pending = true;
					skipped |= trimmed.IndexOf (".disabled", StringComparison.OrdinalIgnoreCase) >= 0;
					display = ExtractSwiftDisplay (trimmed);
					var rest = SwiftTestAnnotationFullRegex.Replace (trimmed, "", 1);
					if (TryAddSwift (result, seen, rest, i + 1, display, skipped)) {
						pending = false;
						skipped = false;
						display = "";
					}
					continue;
				}

				if (!pending)
					continue;
				if (trimmed.Length == 0)
					continue;
				if (trimmed.StartsWith ("@", StringComparison.Ordinal)) {
					skipped |= trimmed.IndexOf (".disabled", StringComparison.OrdinalIgnoreCase) >= 0;
					continue;
				}
				if (TryAddSwift (result, seen, line, i + 1, display, skipped)) {
					pending = false;
					skipped = false;
					display = "";
				} else {
					pending = false;
					skipped = false;
					display = "";
				}
			}
			return result;
		}

		public static List<TestCaseInfo> ParseDotnet (string content, bool fsharp)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			var lines = SplitLines (content);
			var pending = false;
			var skipped = false;
			for (int i = 0; i < lines.Length; i++) {
				var line = lines[i];
				var trimmed = line.TrimStart ();
				if (IsSlashComment (trimmed) || trimmed.StartsWith ("*", StringComparison.Ordinal))
					continue;

				var isAttribute = fsharp
					? FSharpTestAttributeRegex.IsMatch (trimmed)
					: CSharpTestAttributeRegex.IsMatch (trimmed);
				if (isAttribute) {
					pending = true;
					var skipRegex = fsharp ? FSharpSkipAttributeRegex : CSharpSkipAttributeRegex;
					skipped |= skipRegex.IsMatch (trimmed) || HasSkipBefore (lines, i, skipRegex);
					var rest = fsharp
						? FSharpTestAttributeRegex.Replace (trimmed, "", 1)
						: CSharpTestAttributeRegex.Replace (trimmed, "", 1);
					if (TryAddDotnet (result, rest, i + 1, fsharp, skipped)) {
						pending = false;
						skipped = false;
					}
					continue;
				}

				if (!pending)
					continue;
				if (trimmed.Length == 0)
					continue;
				if (trimmed.StartsWith ("[", StringComparison.Ordinal)) {
					skipped |= fsharp
						? FSharpSkipAttributeRegex.IsMatch (trimmed)
						: CSharpSkipAttributeRegex.IsMatch (trimmed);
					continue;
				}
				if (TryAddDotnet (result, line, i + 1, fsharp, skipped)) {
					pending = false;
					skipped = false;
				} else {
					pending = false;
					skipped = false;
				}
			}
			return result;
		}

		public static List<TestCaseInfo> ParseGo (string content)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			var lines = SplitLines (content);
			for (int i = 0; i < lines.Length; i++) {
				var trimmed = lines[i].TrimStart ();
				if (IsSlashComment (trimmed))
					continue;
				var match = GoTestRegex.Match (lines[i]);
				if (!match.Success)
					continue;
				var name = match.Groups["name"].Value;
				if (string.Equals (name, "TestMain", StringComparison.Ordinal))
					continue;
				Add (result, name, i + 1, false);
			}
			return result;
		}

		public static List<TestCaseInfo> ParseRuby (string content)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			var lines = SplitLines (content);
			for (int i = 0; i < lines.Length; i++) {
				var trimmed = lines[i].TrimStart ();
				if (IsHashComment (trimmed) || trimmed.StartsWith ("=begin", StringComparison.Ordinal))
					continue;

				var spec = RubySpecRegex.Match (lines[i]);
				if (spec.Success)
					Add (result, Unescape (spec.Groups["name"].Value), i + 1, false);

				var def = RubyDefRegex.Match (lines[i]);
				if (def.Success)
					Add (result, def.Groups["name"].Value, i + 1, false);
			}
			return result;
		}

		public static List<TestCaseInfo> ParsePhp (string content)
		{
			var result = new List<TestCaseInfo> ();
			if (string.IsNullOrEmpty (content))
				return result;

			var lines = SplitLines (content);
			var pending = false;
			for (int i = 0; i < lines.Length; i++) {
				var line = lines[i];
				var trimmed = line.TrimStart ();
				if (IsSlashComment (trimmed) || trimmed.StartsWith ("*", StringComparison.Ordinal))
					continue;

				if (PhpTestAttributeRegex.IsMatch (trimmed) || PhpDocTestRegex.IsMatch (trimmed)) {
					pending = true;
					var rest = PhpTestAttributeRegex.Replace (trimmed, "", 1);
					if (rest == trimmed)
						rest = PhpDocTestRegex.Replace (trimmed, "", 1);
					if (TryAddPhp (result, rest, i + 1, true))
						pending = false;
					continue;
				}

				if (trimmed.StartsWith ("#", StringComparison.Ordinal) && !trimmed.StartsWith ("#[", StringComparison.Ordinal))
					continue;

				if (pending) {
					if (trimmed.Length == 0 || trimmed.StartsWith ("*", StringComparison.Ordinal) ||
					    trimmed.StartsWith ("#[", StringComparison.Ordinal))
						continue;
					if (TryAddPhp (result, line, i + 1, true)) {
						pending = false;
						continue;
					}
					pending = false;
				}

				var match = PhpTestFunctionRegex.Match (line);
				if (match.Success)
					Add (result, match.Groups["name"].Value, i + 1, false);
			}
			return result;
		}

		static bool TryAddJvm (List<TestCaseInfo> result, string text, int line, bool kotlin, bool skipped)
		{
			var match = kotlin ? KotlinFunRegex.Match (text) : JavaMethodRegex.Match (text);
			if (!match.Success)
				return false;
			var name = match.Groups["name"].Value;
			if (string.IsNullOrEmpty (name))
				name = match.Groups["bt"].Value;
			if (string.IsNullOrEmpty (name))
				return false;
			Add (result, name, line, skipped);
			return true;
		}

		static bool TryAddSwift (List<TestCaseInfo> result, HashSet<string> seen, string text, int line, string display, bool skipped)
		{
			var match = SwiftFuncRegex.Match (text);
			if (!match.Success)
				return false;
			var runName = match.Groups["name"].Value;
			var name = string.IsNullOrEmpty (display) ? runName : display;
			AddUnique (result, seen, name, runName, line, skipped);
			return true;
		}

		static bool TryAddDotnet (List<TestCaseInfo> result, string text, int line, bool fsharp, bool skipped)
		{
			var match = fsharp ? FSharpLetRegex.Match (text) : CSharpMethodRegex.Match (text);
			if (!match.Success)
				return false;
			var name = match.Groups["name"].Value;
			if (string.IsNullOrEmpty (name))
				name = match.Groups["bt"].Value;
			if (string.IsNullOrEmpty (name))
				return false;
			Add (result, name, line, skipped);
			return true;
		}

		static bool TryAddPhp (List<TestCaseInfo> result, string text, int line, bool attribute)
		{
			var match = attribute ? PhpFunctionRegex.Match (text) : PhpTestFunctionRegex.Match (text);
			if (!match.Success)
				return false;
			Add (result, match.Groups["name"].Value, line, false);
			return true;
		}

		static void Add (List<TestCaseInfo> result, string name, int line, bool skipped, string runName = null, bool todo = false)
		{
			name = NormalizeName (name);
			if (string.IsNullOrEmpty (name) || name.IndexOf ("${", StringComparison.Ordinal) >= 0 ||
			    name.IndexOf ("#{", StringComparison.Ordinal) >= 0)
				return;

			runName = NormalizeName (runName);
			result.Add (new TestCaseInfo {
				Name = name,
				RunName = string.IsNullOrEmpty (runName) ? name : runName,
				Line = line,
				IsSkipped = skipped,
				IsTodo = todo
			});
		}

		static void AddUnique (List<TestCaseInfo> result, HashSet<string> seen, string name, string runName, int line, bool skipped)
		{
			name = NormalizeName (name);
			runName = NormalizeName (runName);
			if (string.IsNullOrEmpty (name))
				return;
			var key = name + "|" + line;
			if (!seen.Add (key))
				return;
			Add (result, name, line, skipped, runName);
		}

		static string NormalizeName (string value)
		{
			if (string.IsNullOrEmpty (value))
				return "";
			value = value.Replace ('\r', ' ').Replace ('\n', ' ').Replace ('\t', ' ').Trim ();
			if (value.Length > 300)
				value = value.Substring (0, 300);
			return value;
		}

		static bool HasSkipBefore (string[] lines, int index, Regex skipRegex)
		{
			for (int i = index - 1; i >= 0 && i >= index - 4; i--) {
				var trimmed = lines[i].Trim ();
				if (trimmed.Length == 0)
					continue;
				if (skipRegex.IsMatch (trimmed))
					return true;
				if (!trimmed.StartsWith ("@", StringComparison.Ordinal) &&
				    !trimmed.StartsWith ("[", StringComparison.Ordinal))
					break;
			}
			return false;
		}

		static bool IsSkippedByPythonDecorator (string[] lines, int index)
		{
			for (int i = index - 1; i >= 0 && i >= index - 4; i--) {
				var trimmed = lines[i].Trim ();
				if (trimmed.Length == 0)
					continue;
				if (!trimmed.StartsWith ("@", StringComparison.Ordinal))
					break;
				if (trimmed.IndexOf ("skip", StringComparison.OrdinalIgnoreCase) >= 0)
					return true;
			}
			return false;
		}

		static string ExtractSwiftDisplay (string line)
		{
			var match = SwiftDisplayRegex.Match (line);
			return match.Success ? Unescape (match.Groups["display"].Value) : "";
		}

		static string[] SplitLines (string content)
		{
			return content.Replace ("\r\n", "\n").Replace ('\r', '\n').Split ('\n');
		}

		static bool IsHashComment (string trimmed)
		{
			return trimmed.StartsWith ("#", StringComparison.Ordinal);
		}

		static bool IsSlashComment (string trimmed)
		{
			return trimmed.StartsWith ("//", StringComparison.Ordinal) ||
				trimmed.StartsWith ("/*", StringComparison.Ordinal);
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

		static bool IsHashCommentedAt (string content, int index)
		{
			var start = index;
			while (start > 0 && content[start - 1] != '\n')
				start--;
			for (int i = start; i < index; i++) {
				var c = content[i];
				if (c == ' ' || c == '\t')
					continue;
				return c == '#';
			}
			return false;
		}

		static int LineNumber (string content, int index)
		{
			var line = 1;
			var limit = Math.Min (index, content.Length);
			for (int i = 0; i < limit; i++) {
				if (content[i] == '\n')
					line++;
			}
			return line;
		}

		static string Unquote (string value)
		{
			value = (value ?? "").Trim ();
			if (value.Length >= 2) {
				var first = value[0];
				var last = value[value.Length - 1];
				if ((first == '"' && last == '"') || (first == '\'' && last == '\''))
					value = value.Substring (1, value.Length - 2);
			}
			return Unescape (value);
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
