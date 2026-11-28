using System;
using System.IO;

namespace Omnia.Search
{
	/// <summary>
	/// Category labels are configuration, not constants. Resolution order:
	///   1. OMNIA_SEARCH_CASES_NAME / TASKS / COMMANDS environment variables
	///   2. ~/.config/omnia/search-categories.conf, one key=value per line
	///   3. English defaults
	/// </summary>
	public static class SearchCategoryNames
	{
		public static string Cases {
			get { return Read ("cases", "Cases"); }
		}

		public static string Tasks {
			get { return Read ("tasks", "Tasks"); }
		}

		public static string Commands {
			get { return Read ("commands", "Commands"); }
		}

		static string Read (string key, string fallback)
		{
			var env = Environment.GetEnvironmentVariable ("OMNIA_SEARCH_" + key.ToUpperInvariant () + "_NAME");
			if (!string.IsNullOrWhiteSpace (env))
				return env.Trim ();

			try {
				var file = Path.Combine (
					Environment.GetFolderPath (Environment.SpecialFolder.UserProfile),
					".config", "omnia", "search-categories.conf");
				if (File.Exists (file)) {
					foreach (var raw in File.ReadAllLines (file)) {
						var line = raw.Trim ();
						if (line.Length == 0 || line[0] == '#' || line[0] == ';')
							continue;
						var eq = line.IndexOf ('=');
						if (eq <= 0)
							continue;
						if (string.Equals (line.Substring (0, eq).Trim (), key, StringComparison.OrdinalIgnoreCase)) {
							var value = line.Substring (eq + 1).Trim ().Trim ('"');
							if (value.Length > 0)
								return value;
						}
					}
				}
			} catch {
				// A malformed config must not hide the category.
			}
			return fallback;
		}
	}
}
