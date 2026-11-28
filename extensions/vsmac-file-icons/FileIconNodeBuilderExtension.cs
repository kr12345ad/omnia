using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text.Json;
using MonoDevelop.Ide;
using MonoDevelop.Ide.Gui.Components;
using MonoDevelop.Projects;
using Xwt.Drawing;

namespace Omnia.FileIcons
{
	/// <summary>
	/// Per-file icons in the Solution pad, retrofitted from the original
	/// file-icons/vscode package. The package is font-based, so its glyphs were
	/// rendered to PNGs at build time (script/generate-icons.py) using the
	/// package's own colors. Nothing here recolors them.
	///
	/// MonoDevelop has no FileIconService. The supported hook is a
	/// NodeBuilderExtension appended after the core ProjectFileNodeBuilder, so
	/// assigning NodeInfo.Icon here replaces the generic MIME glyph.
	/// </summary>
	public class FileIconNodeBuilder : NodeBuilderExtension
	{
		const string ResourcePrefix = "Omnia.FileIcons.icons.";
		static Dictionary<string, string> byName;
		static Dictionary<string, string> byExtension;
		static readonly Dictionary<string, Image> cache = new Dictionary<string, Image> (StringComparer.Ordinal);

		static FileIconNodeBuilder ()
		{
			try {
				var assembly = typeof (FileIconNodeBuilder).Assembly;
				using (var stream = assembly.GetManifestResourceStream ("Omnia.FileIcons.icon-map.json")) {
					if (stream == null)
						return;
					using (var document = JsonDocument.Parse (stream)) {
						byName = ReadSection (document.RootElement, "fileNames");
						byExtension = ReadSection (document.RootElement, "fileExtensions");
					}
				}
			} catch {
				// A missing map only means the default icons stay in place.
			}
		}

		static Dictionary<string, string> ReadSection (JsonElement root, string name)
		{
			var result = new Dictionary<string, string> (StringComparer.OrdinalIgnoreCase);
			if (!root.TryGetProperty (name, out var section))
				return result;
			foreach (var property in section.EnumerateObject ()) {
				if (property.Value.ValueKind == JsonValueKind.String)
					result[property.Name] = property.Value.GetString ();
			}
			return result;
		}

		public override bool CanBuildNode (Type dataType)
		{
			return dataType != null && typeof (IFileItem).IsAssignableFrom (dataType);
		}

		public override void BuildNode (ITreeBuilder treeBuilder, object dataObject, NodeInfo nodeInfo)
		{
			var item = dataObject as IFileItem;
			if (item == null)
				return;

			// ProjectFile also represents explicit folder entries.
			var projectFile = dataObject as ProjectFile;
			if (projectFile != null && projectFile.Subtype == Subtype.Directory)
				return;

			var fileName = item.FileName;
			if (string.IsNullOrEmpty (fileName) || Directory.Exists (fileName))
				return;

			var definition = DefinitionFor (Path.GetFileName (fileName));
			if (definition == null)
				return;

			var image = Load (definition);
			if (image == null)
				return;

			nodeInfo.Icon = image;
			nodeInfo.ClosedIcon = image;
		}

		static string DefinitionFor (string fileName)
		{
			if (string.IsNullOrEmpty (fileName))
				return null;
			var name = fileName.ToLowerInvariant ();

			string definition;
			if (byName != null && byName.TryGetValue (name, out definition))
				return definition;

			var dot = name.LastIndexOf ('.');
			// A leading dot is a dotfile, not an extension.
			if (dot > 0 && byExtension != null && byExtension.TryGetValue (name.Substring (dot + 1), out definition))
				return definition;

			return null;
		}

		static Image Load (string definition)
		{
			Image image;
			if (cache.TryGetValue (definition, out image))
				return image;

			try {
				var assembly = typeof (FileIconNodeBuilder).Assembly;
				using (var stream = assembly.GetManifestResourceStream (ResourcePrefix + definition + ".png")) {
					if (stream == null)
						return null;
					image = Image.FromStream (stream).WithSize (16);
				}
			} catch {
				return null;
			}
			cache[definition] = image;
			return image;
		}
	}
}
