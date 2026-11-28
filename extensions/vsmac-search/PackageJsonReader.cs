using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;

namespace Omnia.Search
{
	internal static class PackageJsonReader
	{
		public static PackageInfo Read (string path)
		{
			var info = new PackageInfo {
				Directory = PathUtil.DirectoryName (path),
				Name = PathUtil.FileName (PathUtil.DirectoryName (path))
			};

			try {
				var file = new FileInfo (path);
				if (!file.Exists || file.Length > 2 * 1024 * 1024)
					return info;

				using var doc = JsonDocument.Parse (File.ReadAllText (path));
				var root = doc.RootElement;
				if (root.ValueKind != JsonValueKind.Object)
					return info;

				if (root.TryGetProperty ("name", out var name) && name.ValueKind == JsonValueKind.String)
					info.Name = name.GetString () ?? info.Name;

				var packageManager = "";
				if (root.TryGetProperty ("packageManager", out var pm) && pm.ValueKind == JsonValueKind.String)
					packageManager = pm.GetString () ?? "";

				if (root.TryGetProperty ("scripts", out var scripts) && scripts.ValueKind == JsonValueKind.Object) {
					foreach (var property in scripts.EnumerateObject ()) {
						if (property.Value.ValueKind != JsonValueKind.String)
							continue;
						var command = property.Value.GetString () ?? "";
						if (string.IsNullOrWhiteSpace (command))
							continue;

						info.Scripts.Add (new ScriptInfo {
							Name = property.Name,
							Command = command.Trim ()
						});

						if (string.Equals (property.Name, "test", StringComparison.Ordinal) &&
						    command.IndexOf ("no test specified", StringComparison.OrdinalIgnoreCase) < 0)
							info.TestScript = command.Trim ();
						if (string.Equals (property.Name, "build", StringComparison.Ordinal))
							info.BuildScript = command.Trim ();
					}
				}

				foreach (var section in new[] { "dependencies", "devDependencies", "peerDependencies" }) {
					if (!root.TryGetProperty (section, out var dependencies) || dependencies.ValueKind != JsonValueKind.Object)
						continue;
					foreach (var property in dependencies.EnumerateObject ()) {
						if (!string.IsNullOrEmpty (property.Name))
							info.Dependencies.Add (property.Name);
					}
				}

				info.Manager = DetectManager (info.Directory, packageManager);
			} catch (Exception) {
				// package.json is user input. A malformed file contributes no
				// scripts; file and test detection still work.
				info.Manager = DetectManager (info.Directory, "");
			}
			return info;
		}

		public static PackageManager DetectManager (string directory, string packageManagerField)
		{
			if (!string.IsNullOrEmpty (packageManagerField)) {
				if (packageManagerField.StartsWith ("bun@", StringComparison.OrdinalIgnoreCase) ||
				    string.Equals (packageManagerField, "bun", StringComparison.OrdinalIgnoreCase))
					return PackageManager.Bun;
				if (packageManagerField.StartsWith ("npm@", StringComparison.OrdinalIgnoreCase) ||
				    string.Equals (packageManagerField, "npm", StringComparison.OrdinalIgnoreCase))
					return PackageManager.Npm;
			}

			try {
				if (File.Exists (Path.Combine (directory, "bun.lockb")) ||
				    File.Exists (Path.Combine (directory, "bun.lock")))
					return PackageManager.Bun;
			} catch {
				// Ignore unreadable lock files.
			}

			return PackageManager.Npm;
		}
	}
}
