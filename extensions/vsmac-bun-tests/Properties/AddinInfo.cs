using Mono.Addins;

[assembly: Addin (
	"BunNodeTests",
	Namespace = "Omnia",
	Version = "0.1",
	Category = "IDE extensions")]

[assembly: AddinName ("Bun / Node Test Runner")]
[assembly: AddinDescription ("Detects Bun and Node.js test projects and runs them from the Visual Studio for Mac Tests pad.")]
[assembly: AddinAuthor ("Omnia")]

// Visual Studio for Mac 17.0-17.5 reports MonoDevelop 8.1. 17.6 reports 17.6.x;
// the dependency version is a minimum, so 8.1 is satisfied by both generations.
[assembly: AddinDependency ("::MonoDevelop.Core", "8.1")]
[assembly: AddinDependency ("::MonoDevelop.Ide", "8.1")]
[assembly: AddinDependency ("::MonoDevelop.UnitTesting", "8.1")]
