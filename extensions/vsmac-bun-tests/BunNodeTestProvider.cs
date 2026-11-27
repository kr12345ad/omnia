using System;
using System.IO;
using MonoDevelop.Core;
using MonoDevelop.Projects;
using MonoDevelop.UnitTesting;
using Omnia.BunNodeTests.Detection;

namespace Omnia.BunNodeTests
{
	/// <summary>
	/// Registered at /MonoDevelop/UnitTesting/TestProviders. The pad may call
	/// CreateUnitTest for Workspace, Solution, SolutionFolder and Project objects;
	/// this provider handles Project, Solution and Workspace. Returning null lets
	/// the next provider try.
	///
	/// This provider intentionally claims Solutions/Workspaces too. For a JS-only
	/// solution the built-in SystemTestProvider returns null (no .NET tests), which
	/// is exactly the empty Tests pad state this addin is meant to fill.
	/// </summary>
	public sealed class BunNodeTestProvider : ITestProvider
	{
		public UnitTest CreateUnitTest (WorkspaceObject entry)
		{
			try {
				var root = GetRoot (entry);
				if (string.IsNullOrEmpty (root) || !Directory.Exists (root))
					return null;

				var settings = BunNodeTestSettings.Load (root);
				var detection = BunNodeProjectDetector.Detect (root, settings);
				if (!detection.HasTests)
					return null;

				var group = new BunNodeTestProject (entry, root, detection, settings);
				if (!group.HasTests) {
					group.Dispose ();
					return null;
				}

				LoggingService.LogInfo ("Omnia Bun/Node tests: attached to " + root);
				return group;
			} catch (Exception ex) {
				LoggingService.LogError ("Omnia Bun/Node tests: provider failed for " + (entry != null ? entry.Name : "<null>"), ex);
				return null;
			}
		}

		public void Dispose ()
		{
		}

		static string GetRoot (WorkspaceObject entry)
		{
			var project = entry as Project;
			if (project != null)
				return project.BaseDirectory.ToString ();

			var solution = entry as Solution;
			if (solution != null)
				return solution.BaseDirectory.ToString ();

			// SolutionFolder is intentionally not handled here. The built-in
			// SolutionFolderTestGroup already walks nested folders/projects; adding
			// a folder group would scan the solution root twice in mixed solutions.
			// A JS-only solution is handled by the Solution/Workspace branch below.

			var workspace = entry as Workspace;
			if (workspace != null)
				return workspace.BaseDirectory.ToString ();

			var item = entry as WorkspaceItem;
			if (item != null)
				return item.BaseDirectory.ToString ();

			return null;
		}
	}
}
