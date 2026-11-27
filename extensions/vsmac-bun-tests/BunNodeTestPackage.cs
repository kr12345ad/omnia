using System;
using System.Threading.Tasks;
using MonoDevelop.UnitTesting;
using Omnia.BunNodeTests.Detection;

namespace Omnia.BunNodeTests
{
	public sealed class BunNodeTestPackage : UnitTestGroup
	{
		readonly PackageInfo package;

		public BunNodeTestPackage (PackageInfo package, string name)
			: base (name)
		{
			this.package = package;
			Title = package.DisplayName;
			TestId = "bunnode-package:" + PathUtil.StableHash (package.Directory).ToString ("x8");
		}

		protected override void OnCreateTests ()
		{
			if (package.Mode == PackageRunMode.Script) {
				Tests.Add (new BunNodeTestScript (package));
				return;
			}

			foreach (var file in package.Files)
				Tests.Add (new BunNodeTestFile (package, file));
		}

		protected override Task OnBuild ()
		{
			return Task.CompletedTask;
		}
	}
}
