using System;
using System.IO;
using MonoDevelop.Ide;
using MonoDevelop.Ide.Gui.Components;
using MonoDevelop.Projects;
using Xwt.Drawing;

namespace Omnia.FileIcons
{
	/// <summary>
	/// Overrides the icon of every file node in the Solution pad.
	///
	/// MonoDevelop 8.x has no per-file icon service or FileIconService extension
	/// point. ProjectFileNodeBuilder hardcodes
	/// IdeServices.DesktopService.GetIconForFile(...), so the only addin-level
	/// hook is a NodeBuilderExtension in the ProjectPad builder chain. The chain
	/// is evaluated in order, and this extension is registered after the core
	/// builders, so assigning NodeInfo.Icon here wins over the MIME/type glyph.
	///
	/// IFileItem is implemented by ProjectFile, SystemFile (Show All Files) and
	/// SolutionFolderFileNode, which covers every file node the Solution pad
	/// creates without taking a compile-time dependency on the internal
	/// SystemFile/SolutionFolderFileNode types.
	/// </summary>
	public class MonochromeFileIconNodeBuilder : NodeBuilderExtension
	{
		const string IconId = "omnia-monochrome-file";

		// ImageService owns the image; cache the sized view for the lifetime of
		// the pad instead of resolving it for every row.
		static Image icon;

		public override bool CanBuildNode (Type dataType)
		{
			return dataType != null && typeof (IFileItem).IsAssignableFrom (dataType);
		}

		public override void BuildNode (ITreeBuilder treeBuilder, object dataObject, NodeInfo nodeInfo)
		{
			var item = dataObject as IFileItem;
			if (item == null)
				return;

			// ProjectFile also represents explicit folder entries. Leave those
			// with the folder icon; only real files are recoloured.
			var projectFile = dataObject as ProjectFile;
			if (projectFile != null && projectFile.Subtype == Subtype.Directory)
				return;

			var fileName = item.FileName;
			if (string.IsNullOrEmpty (fileName) || Directory.Exists (fileName))
				return;

			var image = GetIcon ();
			if (image == null)
				return;

			nodeInfo.Icon = image;
			nodeInfo.ClosedIcon = image;
		}

		static Image GetIcon ()
		{
			if (icon == null) {
				var loaded = ImageService.GetIcon (IconId, false);
				if (loaded != null)
					icon = loaded.WithSize (16);
			}
			return icon;
		}
	}
}
