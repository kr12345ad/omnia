using System;
using System.Collections.Generic;
using System.IO;

namespace Omnia.BunNodeTests.Detection
{
	internal sealed class PackageJsonInfo
	{
		public string Path { get; set; }
		public string Name { get; set; }
		public string TestScript { get; set; }
	}

	internal static class PackageJsonReader
	{
		public static PackageJsonInfo Read (string path)
		{
			var info = new PackageJsonInfo { Path = path };
			try {
				var root = Json.AsObject (Json.Parse (File.ReadAllText (path)));
				if (root == null)
					return info;

				info.Name = Json.GetString (root, "name");

				object scriptsValue;
				var scripts = root.TryGetValue ("scripts", out scriptsValue) ? Json.AsObject (scriptsValue) : null;
				var testScript = Json.GetString (scripts, "test");
				if (!string.IsNullOrEmpty (testScript) && !IsDefaultNpmTestPlaceholder (testScript))
					info.TestScript = testScript.Trim ();
			} catch (Exception) {
				// package.json is user input. A malformed file simply contributes no
				// script/name; file-based detection can still find tests.
			}
			return info;
		}

		static bool IsDefaultNpmTestPlaceholder (string script)
		{
			return script.IndexOf ("no test specified", StringComparison.OrdinalIgnoreCase) >= 0;
		}
	}
}
