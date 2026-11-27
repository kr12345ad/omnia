using Mono.Addins;

[assembly: Addin (
	"BunNodeTests",
	Namespace = "Omnia",
	Version = "0.1",
	Category = "IDE extensions")]

[assembly: AddinName ("Bun / Node Test Runner")]
[assembly: AddinDescription ("Detects Bun and Node.js test projects and runs them from the Visual Studio for Mac Tests pad.")]
[assembly: AddinAuthor ("Omnia")]

// The dependency version must name a package the host actually ships.
// 17.6 reports MonoDevelop 17.6.x; the legacy 8.1 host is the other branch.
#if NETFRAMEWORK
[assembly: AddinDependency ("::MonoDevelop.Core", "8.1")]
[assembly: AddinDependency ("::MonoDevelop.Ide", "8.1")]
[assembly: AddinDependency ("::MonoDevelop.UnitTesting", "8.1")]
#else
[assembly: AddinDependency ("::MonoDevelop.Core", "17.6")]
[assembly: AddinDependency ("::MonoDevelop.Ide", "17.6")]
[assembly: AddinDependency ("::MonoDevelop.UnitTesting", "17.6")]
#endif
