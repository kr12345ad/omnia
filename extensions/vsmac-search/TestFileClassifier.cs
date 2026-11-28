using System;
using System.IO;

namespace Omnia.Search
{
	/// <summary>
	/// Filename/path based test discovery. Content parsing decides whether a
	/// candidate actually contributes cases; this class keeps the walk cheap.
	/// </summary>
	public static class TestFileClassifier
	{
		public static TestLanguage DetectLanguage (string path)
		{
			var name = PathUtil.FileName (path);
			if (IsCMakeLists (name))
				return TestLanguage.Cpp;

			switch (Path.GetExtension (name).ToLowerInvariant ()) {
			case ".js":
			case ".jsx":
			case ".mjs":
			case ".cjs":
			case ".ts":
			case ".tsx":
			case ".mts":
			case ".cts":
				return TestLanguage.JavaScript;
			case ".py":
				return TestLanguage.Python;
			case ".rs":
				return TestLanguage.Rust;
			case ".c":
			case ".cc":
			case ".cpp":
			case ".cxx":
			case ".h":
			case ".hh":
			case ".hpp":
			case ".hxx":
			case ".ipp":
				return TestLanguage.Cpp;
			case ".java":
				return TestLanguage.Java;
			case ".kt":
			case ".kts":
				return TestLanguage.Kotlin;
			case ".swift":
				return TestLanguage.Swift;
			case ".cs":
				return TestLanguage.CSharp;
			case ".fs":
			case ".fsi":
			case ".fsx":
				return TestLanguage.FSharp;
			case ".go":
				return TestLanguage.Go;
			case ".rb":
			case ".rake":
				return TestLanguage.Ruby;
			case ".php":
			case ".phtml":
				return TestLanguage.Php;
			default:
				return TestLanguage.Unknown;
			}
		}

		public static bool IsCMakeLists (string path)
		{
			return string.Equals (PathUtil.FileName (path), "CMakeLists.txt", StringComparison.OrdinalIgnoreCase);
		}

		public static bool IsCandidate (string path, string root)
		{
			var language = DetectLanguage (path);
			if (language == TestLanguage.Unknown)
				return false;
			if (IsCMakeLists (path))
				return true;

			var relative = RelativePath (root, path);
			var name = PathUtil.FileName (path).ToLowerInvariant ();
			var inTestDirectory = HasTestSegment (relative);

			switch (language) {
			case TestLanguage.JavaScript:
				return name.IndexOf (".test.", StringComparison.Ordinal) >= 0 ||
					name.IndexOf (".spec.", StringComparison.Ordinal) >= 0 ||
					inTestDirectory;
			case TestLanguage.Python:
				return name.StartsWith ("test_", StringComparison.Ordinal) ||
					name.EndsWith ("_test.py", StringComparison.Ordinal) ||
					inTestDirectory;
			case TestLanguage.Rust:
				// Rust unit tests are usually inline in src/*.rs.
				return true;
			case TestLanguage.Cpp:
				return inTestDirectory ||
					name.IndexOf ("test", StringComparison.Ordinal) >= 0 ||
					name.IndexOf ("spec", StringComparison.Ordinal) >= 0;
			case TestLanguage.Java:
			case TestLanguage.Kotlin:
				return inTestDirectory || IsJvmTestName (path);
			case TestLanguage.Swift:
				return inTestDirectory || IsSwiftTestName (path);
			case TestLanguage.CSharp:
			case TestLanguage.FSharp:
				return inTestDirectory || IsDotnetTestName (path);
			case TestLanguage.Go:
				return name.EndsWith ("_test.go", StringComparison.Ordinal);
			case TestLanguage.Ruby:
				return name.EndsWith ("_spec.rb", StringComparison.Ordinal) ||
					name.EndsWith ("_test.rb", StringComparison.Ordinal) ||
					inTestDirectory;
			case TestLanguage.Php:
				return inTestDirectory || IsPhpTestName (path);
			default:
				return false;
			}
		}

		/// <summary>
		/// True when the path itself is a conventional test file. Used to keep a
		/// file-level entry even if the literal parser found no cases.
		/// </summary>
		public static bool IsLikelyTestFile (string path, string root)
		{
			if (IsCMakeLists (path))
				return false;

			var language = DetectLanguage (path);
			var relative = RelativePath (root, path);
			var name = PathUtil.FileName (path).ToLowerInvariant ();
			var inTestDirectory = HasTestSegment (relative);

			switch (language) {
			case TestLanguage.JavaScript:
				return name.IndexOf (".test.", StringComparison.Ordinal) >= 0 ||
					name.IndexOf (".spec.", StringComparison.Ordinal) >= 0 ||
					inTestDirectory;
			case TestLanguage.Python:
				return name.StartsWith ("test_", StringComparison.Ordinal) ||
					name.EndsWith ("_test.py", StringComparison.Ordinal) ||
					inTestDirectory;
			case TestLanguage.Rust:
				return inTestDirectory || name.EndsWith ("_test.rs", StringComparison.Ordinal);
			case TestLanguage.Cpp:
				return inTestDirectory ||
					name.IndexOf ("test", StringComparison.Ordinal) >= 0 ||
					name.IndexOf ("spec", StringComparison.Ordinal) >= 0;
			case TestLanguage.Java:
			case TestLanguage.Kotlin:
				return inTestDirectory || IsJvmTestName (path);
			case TestLanguage.Swift:
				return inTestDirectory || IsSwiftTestName (path);
			case TestLanguage.CSharp:
			case TestLanguage.FSharp:
				return inTestDirectory || IsDotnetTestName (path);
			case TestLanguage.Go:
				return name.EndsWith ("_test.go", StringComparison.Ordinal);
			case TestLanguage.Ruby:
				return name.EndsWith ("_spec.rb", StringComparison.Ordinal) ||
					name.EndsWith ("_test.rb", StringComparison.Ordinal) ||
					inTestDirectory;
			case TestLanguage.Php:
				return inTestDirectory || IsPhpTestName (path);
			default:
				return false;
			}
		}

		public static string ClassName (string path)
		{
			return Path.GetFileNameWithoutExtension (PathUtil.FileName (path));
		}

		static string RelativePath (string root, string path)
		{
			var relative = PathUtil.Relative (root, path).Replace ('\\', '/').ToLowerInvariant ();
			return relative;
		}

		static bool HasTestSegment (string relative)
		{
			var segments = relative.Split ('/');
			for (int i = 0; i < segments.Length - 1; i++) {
				switch (segments[i]) {
				case "test":
				case "tests":
				case "__tests__":
				case "spec":
				case "specs":
					return true;
				}
			}
			return false;
		}

		static bool IsJvmTestName (string path)
		{
			var stem = Path.GetFileNameWithoutExtension (PathUtil.FileName (path));
			if (stem.EndsWith ("IT", StringComparison.Ordinal))
				return true;
			var lower = stem.ToLowerInvariant ();
			return lower.EndsWith ("test", StringComparison.Ordinal) ||
				lower.EndsWith ("tests", StringComparison.Ordinal) ||
				lower.EndsWith ("spec", StringComparison.Ordinal) ||
				lower.EndsWith ("specs", StringComparison.Ordinal);
		}

		static bool IsSwiftTestName (string path)
		{
			var stem = Path.GetFileNameWithoutExtension (PathUtil.FileName (path));
			var lower = stem.ToLowerInvariant ();
			return lower.EndsWith ("test", StringComparison.Ordinal) ||
				lower.EndsWith ("tests", StringComparison.Ordinal) ||
				lower.EndsWith ("spec", StringComparison.Ordinal) ||
				lower.EndsWith ("specs", StringComparison.Ordinal);
		}

		static bool IsDotnetTestName (string path)
		{
			var stem = Path.GetFileNameWithoutExtension (PathUtil.FileName (path));
			var lower = stem.ToLowerInvariant ();
			return lower.EndsWith ("test", StringComparison.Ordinal) ||
				lower.EndsWith ("tests", StringComparison.Ordinal) ||
				lower.EndsWith ("spec", StringComparison.Ordinal) ||
				lower.EndsWith ("specs", StringComparison.Ordinal);
		}

		static bool IsPhpTestName (string path)
		{
			var stem = Path.GetFileNameWithoutExtension (PathUtil.FileName (path));
			var lower = stem.ToLowerInvariant ();
			return lower.EndsWith ("test", StringComparison.Ordinal) ||
				lower.EndsWith ("tests", StringComparison.Ordinal);
		}
	}
}
