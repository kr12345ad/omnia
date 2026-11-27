using Mono.Addins;

[assembly: Addin (
	"FileIcons",
	Namespace = "Omnia",
	Version = "0.1",
	Category = "IDE extensions")]

[assembly: AddinName ("Omnia File Icons")]
[assembly: AddinDescription ("Renders every file in the Solution pad with one monochrome grey icon instead of the per-type glyph.")]
[assembly: AddinAuthor ("Omnia")]

// Dependencies are global addins, hence the :: qualifier. The legacy build
// targets MonoDevelop 8.1 (the API version used by VS for Mac 17.x). The net7
// project targets the 17.6 host that is actually installed on this machine.
#if NET7_0_OR_GREATER
[assembly: AddinDependency ("::MonoDevelop.Core", "17.6")]
[assembly: AddinDependency ("::MonoDevelop.Ide", "17.6")]
#else
[assembly: AddinDependency ("::MonoDevelop.Core", "8.1")]
[assembly: AddinDependency ("::MonoDevelop.Ide", "8.1")]
#endif
