using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace Omnia.BunNodeTests.Execution
{
	public sealed class RunRequest
	{
		public RunnerPlan Plan { get; set; }
		public string FilePath { get; set; }
		public string Filter { get; set; }
		public bool IsScript { get; set; }

		public static RunRequest ForFile (RunnerPlan plan, string filePath, string filter)
		{
			return new RunRequest { Plan = plan, FilePath = filePath, Filter = filter, IsScript = false };
		}

		public static RunRequest ForScript (RunnerPlan plan)
		{
			return new RunRequest { Plan = plan, IsScript = true };
		}
	}

	public static class RunnerCommandBuilder
	{
		public static CommandSpec Build (RunRequest request)
		{
			var plan = request.Plan;
			var spec = new CommandSpec {
				FileName = plan.Executable,
				WorkingDirectory = plan.WorkingDirectory,
				TimeoutSeconds = plan.TimeoutSeconds
			};

			if (!string.IsNullOrEmpty (plan.PathPrepend))
				spec.Environment["PATH"] = plan.PathPrepend;
			spec.Environment["NO_COLOR"] = "1";
			spec.Environment["FORCE_COLOR"] = "0";
			spec.Environment["TERM"] = "dumb";

			var args = new List<string> ();
			switch (plan.Kind) {
			case RunnerKind.Bun:
				args.Add ("test");
				if (!request.IsScript && !string.IsNullOrEmpty (request.FilePath))
					args.Add (Quote (PathUtil.GetRelativePath (plan.WorkingDirectory, request.FilePath)));
				if (!string.IsNullOrEmpty (request.Filter))
					args.Add ("--test-name-pattern " + Quote (Regex.Escape (request.Filter)));
				if (plan.UseJUnit) {
					spec.JUnitPath = Path.Combine (Path.GetTempPath (), "omnia-bun-node-" + Guid.NewGuid ().ToString ("N") + ".xml");
					args.Add ("--reporter=junit");
					args.Add ("--reporter-outfile " + Quote (spec.JUnitPath));
				}
				AppendExtra (args, plan.ExtraArguments);
				break;
			case RunnerKind.Node:
				args.Add ("--test");
				args.Add ("--test-reporter=tap");
				if (!request.IsScript && !string.IsNullOrEmpty (request.FilePath))
					args.Add (Quote (PathUtil.GetRelativePath (plan.WorkingDirectory, request.FilePath)));
				if (!string.IsNullOrEmpty (request.Filter))
					args.Add ("--test-name-pattern " + Quote (Regex.Escape (request.Filter)));
				AppendExtra (args, plan.ExtraArguments);
				break;
			case RunnerKind.NpmScript:
				args.Add ("test");
				if (!string.IsNullOrEmpty (plan.ExtraArguments)) {
					args.Add ("--");
					args.Add (plan.ExtraArguments);
				}
				break;
			default:
				args.Add ("run");
				args.Add ("test");
				if (!string.IsNullOrEmpty (plan.ExtraArguments)) {
					args.Add ("--");
					args.Add (plan.ExtraArguments);
				}
				break;
			}

			spec.Arguments = string.Join (" ", args.ToArray ());
			return spec;
		}

		static void AppendExtra (List<string> args, string extra)
		{
			if (string.IsNullOrEmpty (extra))
				return;
			args.Add (extra);
		}

		static string Quote (string value)
		{
			if (value == null)
				return "\"\"";
			if (value.Length == 0)
				return "\"\"";
			var needsQuotes = false;
			for (int i = 0; i < value.Length; i++) {
				var c = value[i];
				if (char.IsWhiteSpace (c) || c == '"') {
					needsQuotes = true;
					break;
				}
			}
			if (!needsQuotes)
				return value;
			return "\"" + value.Replace ("\"", "\\\"") + "\"";
		}
	}
}
