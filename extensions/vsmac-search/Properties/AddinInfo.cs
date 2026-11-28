using Mono.Addins;

[assembly: Addin (
	"Search",
	Namespace = "Omnia",
	Version = "0.1",
	Category = "IDE extensions")]

[assembly: AddinName ("Omnia Search")]
[assembly: AddinDescription ("Adds an Omnia category to the Visual Studio for Mac Search solution box. It indexes package scripts, test names, and workspace commands, then runs the selected item with intent-aware fuzzy matching.")]
[assembly: AddinAuthor ("Omnia")]

[assembly: AddinDependency ("::MonoDevelop.Core", "17.6")]
[assembly: AddinDependency ("::MonoDevelop.Ide", "17.6")]
