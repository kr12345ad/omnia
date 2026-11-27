using Mono.Addins;

[assembly: Addin (
	"Omnia.TypeScript.LanguageServer.Client",
	Namespace = "Omnia",
	Version = "0.1",
	Category = "IDE extensions")]

[assembly: AddinName ("Omnia TypeScript/JavaScript")]
[assembly: AddinDescription ("TypeScript and JavaScript IntelliSense through typescript-language-server (tsserver). Legacy Visual Studio for Mac bridge.")]
[assembly: AddinAuthor ("Omnia")]

// Visual Studio for Mac 17.x reports itself as MonoDevelop 8.1. This is the
// frozen host version; the language server it launches is modern.
[assembly: AddinDependency ("Core", "8.1")]
[assembly: AddinDependency ("Ide", "8.1")]
[assembly: AddinDependency ("MonoDevelop.LanguageServer.Client", "0.1")]
