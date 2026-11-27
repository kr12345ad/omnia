using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using MonoDevelop.Core;
using MonoDevelop.Projects;
using MonoDevelop.UnitTesting;
using Omnia.BunNodeTests.Detection;

namespace Omnia.BunNodeTests
{
	public sealed class BunNodeTestProject : UnitTestGroup
	{
		readonly object sync = new object ();
		readonly string root;
		BunNodeTestSettings settings;
		DetectionResult detection;

		public BunNodeTestProject (WorkspaceObject owner, string root, DetectionResult detection, BunNodeTestSettings settings)
			: base (BuildName (owner, root), owner)
		{
			this.root = root;
			this.detection = detection;
			this.settings = settings;
			Title = BuildName (owner, root);
			TestId = "bunnode:" + PathUtil.StableHash (root).ToString ("x8");

			try {
				var resultsPath = UnitTestService.GetTestResultsDirectory (root);
				ResultsStore = new BinaryResultsStore (resultsPath, "bunnode-" + PathUtil.StableHash (root).ToString ("x8"));
			} catch (Exception ex) {
				LoggingService.LogWarning ("Omnia Bun/Node tests: could not create a results store for " + root, ex);
			}

			BuildPlans ();
		}

		public string Root {
			get { return root; }
		}

		protected override void OnCreateTests ()
		{
			var usedNames = new HashSet<string> (StringComparer.OrdinalIgnoreCase);
			var index = 0;
			foreach (var package in detection.Packages) {
				index++;
				if (package.Plan == null)
					continue;

				var name = package.DisplayName;
				if (!usedNames.Add (name))
					name = name + " #" + index;

				var group = new BunNodeTestPackage (package, name);
				Tests.Add (group);
			}
		}

		public override async Task Refresh (CancellationToken ct)
		{
			var newSettings = BunNodeTestSettings.Load (root);
			DetectionResult newDetection;
			try {
				newDetection = await Task.Run (() => BunNodeProjectDetector.Detect (root, newSettings), ct);
			} catch (OperationCanceledException) {
				return;
			}

			lock (sync) {
				var changed = newDetection.Signature != detection.Signature;
				settings = newSettings;
				detection = newDetection;
				BuildPlans ();

				if (changed)
					UpdateTests ();
			}
			await base.Refresh (ct);
		}

		protected override Task OnBuild ()
		{
			// The Tests pad should not require a .NET build before running JS tests.
			return Task.CompletedTask;
		}

		void BuildPlans ()
		{
			var bun = ExecutableResolver.Resolve (RunnerKind.Bun, settings);
			var node = ExecutableResolver.Resolve (RunnerKind.Node, settings);
			var npm = ExecutableResolver.Resolve (RunnerKind.NpmScript, settings);
			var pathPrepend = ExecutableResolver.BuildPath (bun, node, npm);

			foreach (var package in detection.Packages) {
				var kind = package.Mode == PackageRunMode.Framework
					? (package.Framework == FrameworkRunner.Bun ? RunnerKind.Bun : RunnerKind.Node)
					: (package.Script == ScriptRunner.Bun ? RunnerKind.BunScript : RunnerKind.NpmScript);

				var executable = kind == RunnerKind.Bun || kind == RunnerKind.BunScript ? bun
					: kind == RunnerKind.Node ? node : npm;

				package.Plan = new RunnerPlan {
					Kind = kind,
					Executable = executable.Path,
					ExecutableFound = executable.Found,
					ExecutableHint = executable.Hint,
					WorkingDirectory = package.Directory,
					PathPrepend = pathPrepend,
					ExtraArguments = settings.ExtraArguments,
					TimeoutSeconds = settings.TimeoutSeconds,
					UseJUnit = kind == RunnerKind.Bun && !HasReporterArgument (settings.ExtraArguments),
					DisplayName = kind == RunnerKind.Bun ? "bun test"
						: kind == RunnerKind.Node ? "node --test"
						: kind == RunnerKind.BunScript ? "bun run test" : "npm test"
				};
			}
		}

		static bool HasReporterArgument (string extraArguments)
		{
			return !string.IsNullOrEmpty (extraArguments) &&
				extraArguments.IndexOf ("--reporter", StringComparison.OrdinalIgnoreCase) >= 0;
		}

		static string BuildName (WorkspaceObject owner, string root)
		{
			var name = owner != null ? owner.Name : null;
			if (string.IsNullOrEmpty (name))
				name = new DirectoryInfo (root).Name;
			return name + " (Bun/Node)";
		}
	}
}
