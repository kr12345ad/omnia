using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;

namespace Omnia.BunNodeTests
{
	public enum RunnerOverride
	{
		Auto,
		Bun,
		Node,
		Npm,
		BunScript
	}

	/// <summary>
	/// User/project settings for the Bun/Node test provider.
	///
	/// Precedence, lowest to highest:
	///   1. built-in defaults
	///   2. ~/.config/omnia/bun-node-tests.conf
	///   3. &lt;project root&gt;/.omnia-bun-node-tests.conf
	///   4. environment variables (OMNIA_BUN_NODE_*)
	///
	/// The addin deliberately does not ship a GTK/Xwt preferences panel. VS for Mac
	/// 17.0-17.5 addins use the GTK-based OptionsPanel API, while 17.6 uses native
	/// view controllers; a single panel implementation cannot compile against both.
	/// A plain text file works on every 17.x host and is easy to keep in a repo.
	/// </summary>
	public sealed class BunNodeTestSettings
	{
		public const string ProjectConfigFileName = ".omnia-bun-node-tests.conf";

		public RunnerOverride Runner { get; set; }
		public string ExtraArguments { get; set; }
		public string BunPath { get; set; }
		public string NodePath { get; set; }
		public string NpmPath { get; set; }
		public int TimeoutSeconds { get; set; }
		public int MaxSearchDepth { get; set; }

		public BunNodeTestSettings ()
		{
			Runner = RunnerOverride.Auto;
			ExtraArguments = "";
			BunPath = "";
			NodePath = "";
			NpmPath = "";
			TimeoutSeconds = 0;
			MaxSearchDepth = 8;
		}

		public static string UserConfigPath {
			get {
				var home = Environment.GetFolderPath (Environment.SpecialFolder.UserProfile);
				return Path.Combine (home, ".config", "omnia", "bun-node-tests.conf");
			}
		}

		public static BunNodeTestSettings Load (string projectRoot)
		{
			var settings = new BunNodeTestSettings ();

			try {
				settings.ApplyFile (UserConfigPath);
			} catch (Exception) {
				// A malformed user config must not hide the test pad.
			}

			if (!string.IsNullOrEmpty (projectRoot)) {
				try {
					settings.ApplyFile (Path.Combine (projectRoot, ProjectConfigFileName));
				} catch (Exception) {
					// Same for a malformed project config.
				}
			}

			settings.ApplyEnvironment ();
			return settings;
		}

		void ApplyFile (string path)
		{
			if (string.IsNullOrEmpty (path) || !File.Exists (path))
				return;

			foreach (var rawLine in File.ReadAllLines (path)) {
				var line = rawLine.Trim ();
				if (line.Length == 0 || line[0] == '#' || line[0] == ';')
					continue;

				var eq = line.IndexOf ('=');
				if (eq <= 0)
					continue;

				var key = line.Substring (0, eq).Trim ().ToLowerInvariant ();
				var value = Unquote (line.Substring (eq + 1).Trim ());

				switch (key) {
				case "runner":
					Runner = ParseRunner (value, Runner);
					break;
				case "extraargs":
				case "extra_args":
				case "args":
					ExtraArguments = value;
					break;
				case "bunpath":
				case "bun_path":
				case "bun":
					BunPath = value;
					break;
				case "nodepath":
				case "node_path":
				case "node":
					NodePath = value;
					break;
				case "npmpath":
				case "npm_path":
				case "npm":
					NpmPath = value;
					break;
				case "timeoutseconds":
				case "timeout":
					int timeout;
					if (int.TryParse (value, NumberStyles.Integer, CultureInfo.InvariantCulture, out timeout) && timeout >= 0)
						TimeoutSeconds = timeout;
					break;
				case "maxsearchdepth":
				case "max_depth":
				case "maxdepth":
					int depth;
					if (int.TryParse (value, NumberStyles.Integer, CultureInfo.InvariantCulture, out depth) && depth > 0 && depth <= 64)
						MaxSearchDepth = depth;
					break;
				}
			}
		}

		void ApplyEnvironment ()
		{
			Runner = ParseRunner (Environment.GetEnvironmentVariable ("OMNIA_BUN_NODE_RUNNER"), Runner);

			var extra = Environment.GetEnvironmentVariable ("OMNIA_BUN_NODE_ARGS");
			if (!string.IsNullOrEmpty (extra))
				ExtraArguments = extra;

			var bun = Environment.GetEnvironmentVariable ("OMNIA_BUN_PATH");
			if (!string.IsNullOrEmpty (bun))
				BunPath = bun;

			var node = Environment.GetEnvironmentVariable ("OMNIA_NODE_PATH");
			if (!string.IsNullOrEmpty (node))
				NodePath = node;

			var npm = Environment.GetEnvironmentVariable ("OMNIA_NPM_PATH");
			if (!string.IsNullOrEmpty (npm))
				NpmPath = npm;

			int timeout;
			if (int.TryParse (Environment.GetEnvironmentVariable ("OMNIA_BUN_NODE_TIMEOUT"), NumberStyles.Integer, CultureInfo.InvariantCulture, out timeout) && timeout >= 0)
				TimeoutSeconds = timeout;

			int depth;
			if (int.TryParse (Environment.GetEnvironmentVariable ("OMNIA_BUN_NODE_MAX_DEPTH"), NumberStyles.Integer, CultureInfo.InvariantCulture, out depth) && depth > 0 && depth <= 64)
				MaxSearchDepth = depth;
		}

		static RunnerOverride ParseRunner (string value, RunnerOverride fallback)
		{
			if (string.IsNullOrEmpty (value))
				return fallback;

			switch (value.Trim ().ToLowerInvariant ()) {
			case "auto":
				return RunnerOverride.Auto;
			case "bun":
				return RunnerOverride.Bun;
			case "node":
				return RunnerOverride.Node;
			case "npm":
			case "npm-script":
			case "script":
				return RunnerOverride.Npm;
			case "bun-script":
			case "bunscript":
			case "bun-run":
				return RunnerOverride.BunScript;
			default:
				return fallback;
			}
		}

		static string Unquote (string value)
		{
			if (value.Length >= 2) {
				var first = value[0];
				var last = value[value.Length - 1];
				if ((first == '"' && last == '"') || (first == '\'' && last == '\''))
					return value.Substring (1, value.Length - 2);
			}
			return value;
		}
	}
}
