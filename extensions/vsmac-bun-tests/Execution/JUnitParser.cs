using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Xml.Linq;

namespace Omnia.BunNodeTests.Execution
{
	/// <summary>
	/// Bun does not have a TAP reporter. `bun test --reporter=junit` is the only
	/// machine-readable output that includes passing tests, so Bun runs use JUnit
	/// XML and the console output is only streamed to the results pad. JUnit is
	/// written at the end of the run, which is the main streaming compromise.
	/// </summary>
	public static class JUnitParser
	{
		public static ParsedTestRun Parse (string path, int exitCode, string output, string workingDirectory)
		{
			var run = new ParsedTestRun {
				ExitCode = exitCode,
				Output = output ?? ""
			};

			var document = XDocument.Load (path);
			var testCases = document.Descendants ()
				.Where (e => string.Equals (e.Name.LocalName, "testcase", StringComparison.Ordinal))
				.ToList ();

			foreach (var testCase in testCases) {
				var name = (string)testCase.Attribute ("name") ?? "";
				var className = (string)testCase.Attribute ("classname") ?? "";
				var file = (string)testCase.Attribute ("file") ?? "";
				var line = ParseInt ((string)testCase.Attribute ("line"));
				var time = ParseDouble ((string)testCase.Attribute ("time"));

				var failure = FirstChild (testCase, "failure");
				var error = FirstChild (testCase, "error");
				var skipped = FirstChild (testCase, "skipped");

				var result = new ParsedTestResult {
					Name = name,
					FullName = BuildFullName (className, name, file),
					Duration = TimeSpan.FromSeconds (time),
					File = ResolveFile (file, workingDirectory),
					Line = line
				};

				if (failure != null) {
					result.Outcome = TestOutcome.Failed;
					result.Message = (string)failure.Attribute ("message") ?? failure.Value;
					result.StackTrace = failure.Value;
					if (string.IsNullOrEmpty (result.Message))
						result.Message = "Test failed. Bun's JUnit reporter did not include the assertion message; see the console output for details.";
				} else if (error != null) {
					result.Outcome = TestOutcome.Error;
					result.Message = (string)error.Attribute ("message") ?? error.Value;
					result.StackTrace = error.Value;
					if (string.IsNullOrEmpty (result.Message))
						result.Message = "Test errored. Bun's JUnit reporter did not include the error message; see the console output for details.";
				} else if (skipped != null) {
					result.Outcome = TestOutcome.Skipped;
					result.Message = (string)skipped.Attribute ("message") ?? skipped.Value;
				} else {
					result.Outcome = TestOutcome.Passed;
				}

				run.Tests.Add (result);
			}

			return run;
		}

		static XElement FirstChild (XElement element, string localName)
		{
			return element.Elements ().FirstOrDefault (e => string.Equals (e.Name.LocalName, localName, StringComparison.Ordinal));
		}

		static string BuildFullName (string className, string name, string file)
		{
			if (string.IsNullOrEmpty (className))
				return name;
			var fileName = string.IsNullOrEmpty (file) ? "" : Path.GetFileName (file);
			if (string.Equals (className, fileName, StringComparison.OrdinalIgnoreCase) ||
			    string.Equals (className, file, StringComparison.OrdinalIgnoreCase))
				return name;
			return className + " > " + name;
		}

		static string ResolveFile (string file, string workingDirectory)
		{
			if (string.IsNullOrEmpty (file))
				return null;
			if (Path.IsPathRooted (file))
				return file;
			return Path.Combine (workingDirectory ?? "", file);
		}

		static int ParseInt (string value)
		{
			int result;
			int.TryParse (value, NumberStyles.Integer, CultureInfo.InvariantCulture, out result);
			return result;
		}

		static double ParseDouble (string value)
		{
			double result;
			double.TryParse (value, NumberStyles.Float, CultureInfo.InvariantCulture, out result);
			return result;
		}
	}
}
