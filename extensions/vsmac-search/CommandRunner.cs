using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;

namespace Omnia.Search
{
	public sealed class CommandResult
	{
		public bool Started { get; set; }
		public bool TimedOut { get; set; }
		public int ExitCode { get; set; } = -1;
		public string Output { get; set; } = "";
		public string Error { get; set; } = "";

		public bool Succeeded {
			get { return Started && !TimedOut && ExitCode == 0; }
		}
	}

	/// <summary>
	/// Runs one child process with ArgumentList (never a shell string), captures
	/// stdout/stderr, and kills the process tree after the timeout. There is no
	/// shell, so test names and script names cannot inject commands.
	/// </summary>
	public static class CommandRunner
	{
		public const int DefaultTimeoutMilliseconds = 120000;

		public static CommandResult Run (
			string executable,
			IEnumerable<string> arguments,
			string workingDirectory,
			int timeoutMilliseconds = DefaultTimeoutMilliseconds)
		{
			var result = new CommandResult ();
			if (string.IsNullOrEmpty (executable)) {
				result.Error = "No executable was resolved.";
				return result;
			}
			if (string.IsNullOrEmpty (workingDirectory) || !Directory.Exists (workingDirectory)) {
				result.Error = "Working directory does not exist: " + (workingDirectory ?? "");
				return result;
			}

			var info = new ProcessStartInfo {
				FileName = executable,
				WorkingDirectory = workingDirectory,
				UseShellExecute = false,
				RedirectStandardOutput = true,
				RedirectStandardError = true,
				CreateNoWindow = true,
				StandardOutputEncoding = Encoding.UTF8,
				StandardErrorEncoding = Encoding.UTF8
			};
			foreach (var argument in arguments)
				info.ArgumentList.Add (argument);

			info.Environment["NO_COLOR"] = "1";
			info.Environment["FORCE_COLOR"] = "0";
			info.Environment["TERM"] = "dumb";
			info.Environment["PATH"] = ToolResolver.BuildPath ();

			try {
				using var process = new Process { StartInfo = info };
				if (!process.Start ()) {
					result.Error = "The process did not start.";
					return result;
				}
				result.Started = true;

				var stdout = process.StandardOutput.ReadToEndAsync ();
				var stderr = process.StandardError.ReadToEndAsync ();

				if (!process.WaitForExit (Math.Max (1000, timeoutMilliseconds))) {
					result.TimedOut = true;
					try {
						process.Kill (true);
					} catch {
						// The process may have exited between the check and the kill.
					}
					try {
						process.WaitForExit (5000);
					} catch {
					}
				}

				try {
					Task.WaitAll (new[] { stdout, stderr }, TimeSpan.FromSeconds (5));
				} catch {
					// Keep whatever output the readers already produced.
				}

				try {
					result.ExitCode = process.ExitCode;
				} catch {
					result.ExitCode = -1;
				}

				var standardOutput = stdout.IsCompletedSuccessfully ? stdout.Result : "";
				var standardError = stderr.IsCompletedSuccessfully ? stderr.Result : "";
				result.Output = Combine (standardOutput, standardError);
			} catch (Exception ex) {
				result.Error = ex.Message;
			}
			return result;
		}

		static string Combine (string standardOutput, string standardError)
		{
			var output = (standardOutput ?? "").TrimEnd ();
			var error = (standardError ?? "").TrimEnd ();
			if (output.Length == 0)
				return error;
			if (error.Length == 0)
				return output;
			return output + "\n" + error;
		}
	}
}
