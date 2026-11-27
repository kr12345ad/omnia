using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace Omnia.BunNodeTests
{
	internal static class PathUtil
	{
		public static StringComparison PathComparison {
			get { return Path.DirectorySeparatorChar == '\\' ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal; }
		}

		public static bool IsUnder (string path, string directory)
		{
			if (string.IsNullOrEmpty (path) || string.IsNullOrEmpty (directory))
				return false;

			var fullPath = Path.GetFullPath (path);
			var fullDir = TrimSeparator (Path.GetFullPath (directory));
			if (fullPath.Length <= fullDir.Length)
				return false;

			if (!fullPath.StartsWith (fullDir, PathComparison))
				return false;

			return fullPath.Length == fullDir.Length || IsSeparator (fullPath[fullDir.Length]);
		}

		public static string GetRelativePath (string baseDirectory, string path)
		{
			if (string.IsNullOrEmpty (baseDirectory))
				return path ?? "";
			if (string.IsNullOrEmpty (path))
				return "";

			var baseFull = TrimSeparator (Path.GetFullPath (baseDirectory));
			var pathFull = Path.GetFullPath (path);

			if (string.Equals (baseFull, pathFull, PathComparison))
				return ".";

			var prefix = baseFull + Path.DirectorySeparatorChar;
			if (pathFull.StartsWith (prefix, PathComparison))
				return pathFull.Substring (prefix.Length);

			var baseParts = Split (baseFull);
			var pathParts = Split (pathFull);
			var common = 0;
			while (common < baseParts.Count && common < pathParts.Count &&
			       string.Equals (baseParts[common], pathParts[common], PathComparison))
				common++;

			var result = new StringBuilder ();
			for (int i = common; i < baseParts.Count; i++) {
				if (result.Length > 0)
					result.Append (Path.DirectorySeparatorChar);
				result.Append ("..");
			}
			for (int i = common; i < pathParts.Count; i++) {
				if (result.Length > 0)
					result.Append (Path.DirectorySeparatorChar);
				result.Append (pathParts[i]);
			}

			return result.Length == 0 ? "." : result.ToString ();
		}

		public static string ToForwardSlashes (string path)
		{
			if (string.IsNullOrEmpty (path))
				return path ?? "";
			return path.Replace ('\\', '/');
		}

		public static string TrimSeparator (string path)
		{
			if (string.IsNullOrEmpty (path))
				return path ?? "";
			var root = Path.GetPathRoot (path);
			if (!string.IsNullOrEmpty (root) && path.Length == root.Length)
				return path;
			return path.TrimEnd (Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
		}

		public static string CombineDisplayPath (string parent, string child)
		{
			if (string.IsNullOrEmpty (parent))
				return child ?? "";
			if (string.IsNullOrEmpty (child))
				return parent;
			return ToForwardSlashes (Path.Combine (parent, child));
		}

		public static uint StableHash (string value)
		{
			unchecked {
				uint hash = 2166136261;
				if (value != null) {
					for (int i = 0; i < value.Length; i++) {
						hash ^= value[i];
						hash *= 16777619;
					}
				}
				return hash;
			}
		}

		static bool IsSeparator (char c)
		{
			return c == Path.DirectorySeparatorChar || c == Path.AltDirectorySeparatorChar;
		}

		static List<string> Split (string path)
		{
			var parts = new List<string> ();
			var current = new StringBuilder ();
			for (int i = 0; i < path.Length; i++) {
				var c = path[i];
				if (c == Path.DirectorySeparatorChar || c == Path.AltDirectorySeparatorChar) {
					if (current.Length > 0) {
						parts.Add (current.ToString ());
						current.Length = 0;
					}
				} else {
					current.Append (c);
				}
			}
			if (current.Length > 0)
				parts.Add (current.ToString ());
			return parts;
		}
	}
}
