using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using MonoDevelop.UnitTesting;

namespace Omnia.BunNodeTests.Execution
{
	public sealed class CommandSpec
	{
		public string FileName { get; set; }
		public string Arguments { get; set; }
		public string WorkingDirectory { get; set; }
		public Dictionary<string, string> Environment { get; set; }
		public string JUnitPath { get; set; }
		public int TimeoutSeconds { get; set; }

		public CommandSpec ()
		{
			Arguments = "";
			Environment = new Dictionary<string, string> (StringComparer.Ordinal);
		}
	}

	public sealed class ProcessResult
	{
		public bool Started { get; set; }
		public bool TimedOut { get; set; }
		public bool Canceled { get; set; }
		public int ExitCode { get; set; }
		public string StandardOutput { get; set; }
		public string StandardError { get; set; }
		public string StartError { get; set; }

		public string Output {
			get {
				var stdout = StandardOutput ?? "";
				var stderr = StandardError ?? "";
				if (stdout.Length == 0)
					return stderr;
				if (stderr.Length == 0)
					return stdout;
				return stdout + "\n" + stderr;
			}
		}
	}

	public static class ProcessRunner
	{
		public static ProcessResult Run (CommandSpec spec, ITestProgressMonitor monitor, CancellationToken token)
		{
			var result = new ProcessResult { Started = false };
			if (spec == null || string.IsNullOrEmpty (spec.FileName)) {
				result.StartError = "No test runner executable was configured.";
				return result;
			}

			var stdout = new List<string> ();
			var stderr = new List<string> ();
			var process = new Process ();
			try {
				var startInfo = new ProcessStartInfo {
					FileName = spec.FileName,
					Arguments = spec.Arguments ?? "",
					WorkingDirectory = string.IsNullOrEmpty (spec.WorkingDirectory) ? Environment.CurrentDirectory : spec.WorkingDirectory,
					UseShellExecute = false,
					RedirectStandardOutput = true,
					RedirectStandardError = true,
					CreateNoWindow = true,
					StandardOutputEncoding = Encoding.UTF8,
					StandardErrorEncoding = Encoding.UTF8
				};

				foreach (var pair in spec.Environment)
					SetEnvironment (startInfo, pair.Key, pair.Value);

				process.StartInfo = startInfo;
				if (!process.Start ()) {
					result.StartError = "The test runner process did not start.";
					return result;
				}

				result.Started = true;
				var stdoutTask = Task.Run (() => ReadLines (process.StandardOutput, stdout, monitor));
				var stderrTask = Task.Run (() => ReadLines (process.StandardError, stderr, monitor));

				using (var timeoutSource = new CancellationTokenSource ()) {
					if (spec.TimeoutSeconds > 0)
						timeoutSource.CancelAfter (TimeSpan.FromSeconds (spec.TimeoutSeconds));

					using (var linked = CancellationTokenSource.CreateLinkedTokenSource (token, timeoutSource.Token)) {
						using (linked.Token.Register (() => Kill (process))) {
							process.WaitForExit ();
						}
						result.TimedOut = timeoutSource.IsCancellationRequested && !token.IsCancellationRequested;
						result.Canceled = token.IsCancellationRequested;
					}
				}

				try {
					Task.WaitAll (new[] { stdoutTask, stderrTask }, TimeSpan.FromSeconds (10));
				} catch (Exception) {
				}

				try {
					result.ExitCode = process.ExitCode;
				} catch (Exception) {
					result.ExitCode = -1;
				}
			} catch (Exception ex) {
				result.StartError = ex.Message;
			} finally {
				try {
					process.Dispose ();
				} catch (Exception) {
				}
			}

			result.StandardOutput = string.Join ("\n", stdout.ToArray ());
			result.StandardError = string.Join ("\n", stderr.ToArray ());
			return result;
		}

		static void SetEnvironment (ProcessStartInfo startInfo, string key, string value)
		{
			if (string.IsNullOrEmpty (key))
				return;
#if NETFRAMEWORK
			startInfo.EnvironmentVariables[key] = value ?? "";
#else
			startInfo.Environment[key] = value ?? "";
#endif
		}

		static void ReadLines (StreamReader reader, List<string> lines, ITestProgressMonitor monitor)
		{
			try {
				string line;
				while ((line = reader.ReadLine ()) != null) {
					lock (lines)
						lines.Add (line);
					if (monitor != null) {
						try {
							monitor.WriteGlobalLog (line);
						} catch (Exception) {
						}
					}
				}
			} catch (Exception) {
			}
		}

		static void Kill (Process process)
		{
			try {
				if (!process.HasExited) {
#if NETFRAMEWORK
					process.Kill ();
#else
					process.Kill (true);
#endif
				}
			} catch (Exception) {
			}
		}
	}
}
