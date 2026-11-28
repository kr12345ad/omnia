using System;
using System.Collections.Generic;
using System.IO;
using MonoDevelop.Core;
using MonoDevelop.Ide;

namespace Omnia.Search
{
	internal static class WorkspaceLocator
	{
		/// <summary>
		/// Returns the workspace roots that the search category should index. VS for Mac
		/// exposes one WorkspaceItem per open solution/folder; a document-only
		/// window falls back to the active document's directory. Nothing here
		/// throws when no workspace is open.
		/// </summary>
		public static List<string> GetRoots ()
		{
			var roots = new List<string> ();

			try {
				var workspace = IdeApp.Workspace;
				if (workspace != null) {
					foreach (var item in workspace.Items) {
						try {
							var directory = item.BaseDirectory.ToString ();
							if (!string.IsNullOrEmpty (directory) && Directory.Exists (directory))
								PathUtil.AddUnique (roots, Path.GetFullPath (directory));
						} catch {
							// Skip an item that is still loading.
						}
					}
				}
			} catch {
				// The IDE may be shutting down or have no workspace service yet.
			}

			if (roots.Count == 0) {
				try {
					var document = IdeApp.Workbench != null ? IdeApp.Workbench.ActiveDocument : null;
					var fileName = document != null ? document.FileName.ToString () : null;
					if (!string.IsNullOrEmpty (fileName)) {
						var directory = File.Exists (fileName) ? Path.GetDirectoryName (fileName) : fileName;
						if (!string.IsNullOrEmpty (directory) && Directory.Exists (directory))
							PathUtil.AddUnique (roots, Path.GetFullPath (directory));
					}
				} catch {
					// Ignore a document that closed while we were reading it.
				}
			}

			return roots;
		}

		public static string PrimaryRoot (IReadOnlyList<string> roots)
		{
			return roots != null && roots.Count > 0 ? roots[0] : null;
		}

		public static string RootName (string root)
		{
			if (string.IsNullOrEmpty (root))
				return "";
			var name = PathUtil.FileName (PathUtil.TrimSeparator (root));
			return string.IsNullOrEmpty (name) ? root : name;
		}
	}
}
