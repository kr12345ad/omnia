using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace Omnia.Search
{
	internal static class PathUtil
	{
		public static StringComparison Comparison {
			get { return Path.DirectorySeparatorChar == '\\' ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal; }
		}

		public static StringComparer Comparer {
			get { return Path.DirectorySeparatorChar == '\\' ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal; }
		}

		public static bool IsUnder (string path, string directory)
		{
			if (string.IsNullOrEmpty (path) || string.IsNullOrEmpty (directory))
				return false;
			try {
				var fullPath = Path.GetFullPath (path);
				var fullDir = TrimSeparator (Path.GetFullPath (directory));
				if (fullPath.Length <= fullDir.Length)
					return false;
				if (!fullPath.StartsWith (fullDir, Comparison))
					return false;
				return IsSeparator (fullPath[fullDir.Length]);
			} catch {
				return false;
			}
		}

		public static bool Same (string left, string right)
		{
			if (left == null || right == null)
				return left == right;
			return string.Equals (TrimSeparator (left), TrimSeparator (right), Comparison);
		}

		public static string Relative (string baseDirectory, string path)
		{
			if (string.IsNullOrEmpty (baseDirectory))
				return path ?? "";
			if (string.IsNullOrEmpty (path))
				return "";
			try {
				var baseFull = TrimSeparator (Path.GetFullPath (baseDirectory));
				var pathFull = Path.GetFullPath (path);
				if (string.Equals (baseFull, pathFull, Comparison))
					return ".";
				var prefix = baseFull + Path.DirectorySeparatorChar;
				if (pathFull.StartsWith (prefix, Comparison))
					return pathFull.Substring (prefix.Length).Replace ('\\', '/');
			} catch {
				// Fall back to the raw path below.
			}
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

		public static string DirectoryName (string path)
		{
			try {
				return Path.GetDirectoryName (path) ?? "";
			} catch {
				return "";
			}
		}

		public static string FileName (string path)
		{
			try {
				return Path.GetFileName (path) ?? "";
			} catch {
				return "";
			}
		}

		public static string RootName (string root)
		{
			if (string.IsNullOrEmpty (root))
				return "";
			var name = FileName (TrimSeparator (root));
			return string.IsNullOrEmpty (name) ? root : name;
		}

		public static string ExpandHome (string path)
		{
			if (string.IsNullOrEmpty (path))
				return path ?? "";
			if (path == "~")
				return Environment.GetFolderPath (Environment.SpecialFolder.UserProfile);
			if (path.StartsWith ("~/", StringComparison.Ordinal) || path.StartsWith ("~\\", StringComparison.Ordinal)) {
				return Path.Combine (Environment.GetFolderPath (Environment.SpecialFolder.UserProfile), path.Substring (2));
			}
			return path;
		}

		public static string QuoteForDisplay (string value)
		{
			if (value == null)
				return "\"\"";
			if (value.Length == 0)
				return "\"\"";
			var needsQuotes = false;
			for (int i = 0; i < value.Length; i++) {
				var c = value[i];
				if (char.IsWhiteSpace (c) || c == '"' || c == '\'') {
					needsQuotes = true;
					break;
				}
			}
			if (!needsQuotes)
				return value;
			return "\"" + value.Replace ("\"", "\\\"") + "\"";
		}

		public static string Truncate (string value, int maxLength)
		{
			if (string.IsNullOrEmpty (value) || value.Length <= maxLength)
				return value ?? "";
			if (maxLength <= 3)
				return value.Substring (0, maxLength);
			return value.Substring (0, maxLength - 3) + "...";
		}

		public static void AddUnique (List<string> values, string value)
		{
			if (string.IsNullOrEmpty (value))
				return;
			for (int i = 0; i < values.Count; i++) {
				if (string.Equals (values[i], value, Comparison))
					return;
			}
			values.Add (value);
		}

		static bool IsSeparator (char c)
		{
			return c == Path.DirectorySeparatorChar || c == Path.AltDirectorySeparatorChar;
		}
	}
}
