using System.ComponentModel.Composition;
using Microsoft.VisualStudio.LanguageServer.Client;
using Microsoft.VisualStudio.Utilities;

namespace Omnia.TypeScript
{
#pragma warning disable CS0649 // Fields are assigned by MEF.

	class OmniaTypeScriptContentTypeDefinition
	{
		[Export]
		[Name ("typescript")]
		[BaseDefinition (CodeRemoteContentDefinition.CodeRemoteContentTypeName)]
		internal static ContentTypeDefinition TypeScript;

		[Export]
		[Name ("typescriptreact")]
		[BaseDefinition (CodeRemoteContentDefinition.CodeRemoteContentTypeName)]
		internal static ContentTypeDefinition TypeScriptReact;

		[Export]
		[Name ("javascript")]
		[BaseDefinition (CodeRemoteContentDefinition.CodeRemoteContentTypeName)]
		internal static ContentTypeDefinition JavaScript;

		[Export]
		[Name ("javascriptreact")]
		[BaseDefinition (CodeRemoteContentDefinition.CodeRemoteContentTypeName)]
		internal static ContentTypeDefinition JavaScriptReact;

		[Export]
		[FileExtension (".ts")]
		[ContentType ("typescript")]
		internal static FileExtensionToContentTypeDefinition Ts;

		[Export]
		[FileExtension (".tsx")]
		[ContentType ("typescriptreact")]
		internal static FileExtensionToContentTypeDefinition Tsx;

		[Export]
		[FileExtension (".js")]
		[ContentType ("javascript")]
		internal static FileExtensionToContentTypeDefinition Js;

		[Export]
		[FileExtension (".jsx")]
		[ContentType ("javascriptreact")]
		internal static FileExtensionToContentTypeDefinition Jsx;
	}

#pragma warning restore CS0649
}
