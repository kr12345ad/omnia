# Omnia File Icons for Visual Studio for Mac

One monochrome grey page icon for every file in the Solution pad, instead of the
per-type glyph the IDE would normally show.

## Verdict

An addin-only implementation is feasible, but **not through a
`FileIconService`**. MonoDevelop 8.x and the VS for Mac 17.6.14 install on this
machine have no `FileIconService` type and no
`/MonoDevelop/Ide/FileIconService` extension point. The viable hook is a
`NodeBuilderExtension` on `/MonoDevelop/Ide/Pads/ProjectPad`, which is what this
scaffold implements.

| Approach | Feasible? | Why |
| --- | --- | --- |
| `FileIconService` extension point | No | Does not exist in this host. See the evidence below. |
| Custom `TypeNodeBuilder` for `ProjectFile` | No | The core `ProjectFileNodeBuilder` already claims `ProjectFile`; registering a second `TypeNodeBuilder` for the same type throws (`ExtensibleTreeView.SetBuilders`). |
| `NodeBuilderExtension` for `IFileItem` | Yes, implemented | Extensions are appended to the builder chain and run after the core builder, so `NodeInfo.Icon` can be replaced. |
| Per-extension icons via `/MonoDevelop/Core/MimeTypes` | Partial | Works only for extensions you enumerate; core MIME mappings are registered first and win; unknown and extensionless files are not covered. It also changes icons outside the Solution pad. |
| Replace `/MonoDevelop/Core/PlatformService` | Not appropriate | Platform-level and single-host-wide, not a per-file or per-pad override. `UsePlatformFileIcons` is `false`, so `OnGetIconForFile` is not used by `GetIconForFile` anyway. |
| Patch `MonoDevelop.Ide.dll` resources | Not an addin | Would be overwritten by IDE updates and is outside the addin model. |

## What the addin does

- Matches every Solution-pad node whose data object implements
  `MonoDevelop.Projects.IFileItem`.
- That covers:
  - `ProjectFile` nodes (normal project files and linked files).
  - `SystemFile` nodes shown by **Show All Files**.
  - `SolutionFolderFileNode` nodes (files under solution folders).
- Skips `ProjectFile` entries whose `Subtype` is `Subtype.Directory`, and skips
  paths that are directories, so folder nodes keep the folder icon.
- Sets both `NodeInfo.Icon` and `NodeInfo.ClosedIcon` to one embedded grey PNG,
  registered as the stock icon `omnia-monochrome-file`.
- Leaves the existing link overlay in place, so linked files still show the link
  badge.

It does **not** change the icon of folders, projects, references, the solution
root, open-document tabs, search results, or the Open File dialog. It is a
Solution-pad override, not a global icon theme.

## How the Solution pad resolves file icons

The short version: `ProjectFileNodeBuilder` asks the platform/desktop service
for a file icon; that service derives the icon from the MIME catalog. There is
no per-file icon service and no `ProjectFile.IconId` property.

1. The Solution pad is `ProjectPad`, registered in
   [`Pads.addin.xml#L49`](https://github.com/mono/monodevelop/blob/main/main/src/core/MonoDevelop.Ide/ExtensionModel/Pads.addin.xml#L49).
   Its builder chain includes `ProjectFileNodeBuilder` at
   [`Pads.addin.xml#L58`](https://github.com/mono/monodevelop/blob/main/main/src/core/MonoDevelop.Ide/ExtensionModel/Pads.addin.xml#L58),
   `SystemFileNodeBuilder` at line 60, and `SolutionFolderFileNodeBuilder` at
   line 64.
2. `ProjectFileNodeBuilder.BuildNode` assigns the icon directly:
   [`ProjectFileNodeBuilder.cs#L86`](https://github.com/mono/monodevelop/blob/main/main/src/core/MonoDevelop.Ide/MonoDevelop.Ide.Gui.Pads.ProjectPad/ProjectFileNodeBuilder.cs#L86)
   ```csharp
   nodeInfo.Icon = IdeServices.DesktopService.GetIconForFile (file.FilePath, Gtk.IconSize.Menu);
   ```
3. `DesktopService.GetIconForFile` delegates to
   `PlatformService.GetIconForFile`
   ([`PlatformService.cs#L130`](https://github.com/mono/monodevelop/blob/main/main/src/core/MonoDevelop.Ide/MonoDevelop.Ide.Desktop/PlatformService.cs#L130)).
4. `PlatformService.GetIconForFile` first asks `GetIconIdForFile`, which asks
   `MimeTypeCatalog.FindMimeTypeForFile` for a `MimeTypeNode.Icon`
   ([`PlatformService.cs#L202`](https://github.com/mono/monodevelop/blob/main/main/src/core/MonoDevelop.Ide/MonoDevelop.Ide.Desktop/PlatformService.cs#L202)).
   If that fails it tries `OnGetIconIdForFile`, then the MIME inheritance chain,
   then the default file icon. `UsePlatformFileIcons` is hard-coded to `false`
   at [`PlatformService.cs#L47`](https://github.com/mono/monodevelop/blob/main/main/src/core/MonoDevelop.Ide/MonoDevelop.Ide.Desktop/PlatformService.cs#L47),
   so the Cocoa `OnGetIconForFile` path is not used by `GetIconForFile`.
5. MIME-to-icon mappings are registered by the core addin at
   [`MimeTypes.addin.xml#L3`](https://github.com/mono/monodevelop/blob/main/main/src/core/MonoDevelop.Ide/ExtensionModel/MimeTypes.addin.xml#L3);
   for example `*.resx` maps to `md-resource-file-icon` at line 12. This is the
   "generic type glyph" source.
6. Node builders are chained. `TreeBuilder.GetNodeInfo` loops over the chain
   and calls `BuildNode` in order
   ([`TreeBuilder.cs#L290`](https://github.com/mono/monodevelop/blob/main/main/src/core/MonoDevelop.Ide/MonoDevelop.Ide.Gui.Components/TreeBuilder.cs#L290)).
   `NodeBuilderExtension` implementations are appended after the core
   `TypeNodeBuilder` (`ExtensibleTreeView.GetBuilderChain`,
   [`ExtensibleTreeView.cs#L1549`](https://github.com/mono/monodevelop/blob/main/main/src/core/MonoDevelop.Ide/MonoDevelop.Ide.Gui.Components/ExtensibleTreeView.cs#L1549)),
   so a later `BuildNode` can replace `NodeInfo.Icon`.

The extension point is the existing `SolutionPad` child extension point, not a
new icon API. The Gettext addin uses the same path for its
`ProjectFileNodeBuilderExtension`:
[`MonoDevelop.Gettext.addin.xml#L91`](https://github.com/mono/monodevelop/blob/main/main/src/addins/MonoDevelop.Gettext/MonoDevelop.Gettext.addin.xml#L91).

### `FileIconService` does not exist here

This was checked against both the source tree and the installed 17.6.14 app:

- The installed `MonoDevelop.Ide.dll` has no `FileIconService` or
  `IconService` type. There is an `ImageService` for stock images, but no
  per-file icon service. Its icon-related platform API is
  `MonoDevelop.Ide.Desktop.PlatformService`
  (`GetIconForFile`, `GetIconIdForFile`, `OnGetIconForFile`,
  `DefaultFileIconId`).
- The installed `MonoDevelop.Ide.addin.xml` extension-point list contains
  `/MonoDevelop/Core/PlatformService`, `/MonoDevelop/Core/StockIcons`,
  `/MonoDevelop/Core/MimeTypes`, and `/MonoDevelop/Ide/Pads`, but no
  `/MonoDevelop/Ide/FileIconService`.
- A recursive string search over the installed `MonoBundle` and `AddIns`
  assemblies found no `FileIconService` identifier.
- The installed `ProjectFileNodeBuilder.BuildNode` IL calls
  `IdeServices.DesktopService.GetIconForFile(FilePath, Gtk.IconSize)`, matching
  the source line above. There is no alternate icon service in between.

If a future fork adds a `/MonoDevelop/Ide/FileIconService` extension point, it
would be a better hook. It is not present in the host this scaffold targets.

### Why not just register per-extension icons?

The `/MonoDevelop/Core/MimeTypes` extension point is addin-accessible and
`MimeType` has an `icon` attribute
([`MimeTypes.addin.xml#L9`](https://github.com/mono/monodevelop/blob/main/main/src/core/MonoDevelop.Ide/ExtensionModel/MimeTypes.addin.xml#L9)).
But `MimeTypeCatalog.FindMimeTypeForFile` returns the **first** matching node
([`MimeTypeCatalog.cs#L77`](https://github.com/mono/monodevelop/blob/main/main/src/core/MonoDevelop.Ide/MonoDevelop.Ide/MimeTypeCatalog.cs#L77)),
and the core MIME nodes are registered before addin nodes. A new `*.cs` mapping
therefore does not override the core C# mapping. A wildcard would also lose to
the core's specific patterns. The only way to make that path cover everything
is to enumerate every extension and accept that extensionless/unknown files
still fall through, and it would change icons globally rather than only in the
Solution pad.

`/MonoDevelop/Core/StockIcons` is used here for the icon resource itself, but it
only registers an image; it does not associate it with files.

## Implementation

| File | Purpose |
| --- | --- |
| `FileIconNodeBuilderExtension.cs` | `MonochromeFileIconNodeBuilder : NodeBuilderExtension`; matches `IFileItem`, skips directories, sets `NodeInfo.Icon`/`ClosedIcon`. |
| `Properties/Manifest.addin.xml` | Registers the `omnia-monochrome-file` stock icon and the `NodeBuilder` at `/MonoDevelop/Ide/Pads/ProjectPad`. |
| `Properties/AddinInfo.cs` | Mono.Addins metadata and dependencies. |
| `Resources/omnia-file-16.png` | 16x16 grey page with folded corner, `#8A8A8E` body and `#6E6E73` fold. |
| `Resources/omnia-file-16@2x.png` | 32x32 Retina variant. |
| `Omnia.FileIcons.csproj` | Legacy MSBuild/AddinMaker project for MonoDevelop 8.1/Mono, targeting .NET Framework 4.7.2. |
| `Omnia.FileIcons.Net7.csproj` | Optional SDK-style project for the 17.6.14 install, whose IDE assemblies target .NET 7. |

The addin uses Mono.Addins extension nodes, not MEF. Node builders are not MEF
exports; `[Export]` would not register this extension.

## Build

### Legacy MonoDevelop 8.1 / Mono

Open `Omnia.FileIcons.csproj` in Visual Studio for Mac and build. From a shell
with MSBuild:

```sh
msbuild Omnia.FileIcons.csproj \
  -p:Configuration=Release \
  -p:MDBinDir=/path/to/MonoBundle
```

`MDBinDir` defaults to `/Applications/Visual Studio.app/Contents/MonoBundle`
and must contain `MonoDevelop.Core.dll`, `MonoDevelop.Ide.dll`, `Xwt.dll` and
`Mono.Addins.dll`. In MonoDevelop 8.x, `MonoDevelop.Projects` lives inside
`MonoDevelop.Core.dll`; there is no separate `MonoDevelop.Projects.dll`.

### Install (verified)

```sh
./pack.sh
"/Applications/Visual Studio.app/Contents/MacOS/vstool" setup install "$PWD/bin/Release/net7.0/Omnia.FileIcons.0.1.mpack"
```

Restart Visual Studio for Mac afterwards. `vstool setup list` should show
`[Enabled] Omnia.FileIcons`.

## Install (manual)ed 17.6.14 (.NET 7)

The installed `MonoDevelop.Ide.dll` is a .NET 7 assembly
(`.NETCoreApp,Version=v7.0`). A net472 project cannot reference it. Use the
SDK-style project:

```sh
dotnet build Omnia.FileIcons.Net7.csproj -c Release
```

This project uses `Microsoft.VisualStudioMac.Sdk` 17.5.0, which resolves the
MonoDevelop addin references from the installed app bundle. If discovery fails,
pass `/p:VSAppDir="/Applications/Visual Studio.app"`.

`dotnet` is not on PATH on this machine, but a .NET 7 SDK is installed at
`/usr/local/share/dotnet/dotnet` (SDK 7.0.317). Use it explicitly if needed:

```sh
/usr/local/share/dotnet/dotnet build Omnia.FileIcons.Net7.csproj -c Release
```

The SDK build produces `bin/Release/net7.0/Omnia.FileIcons.dll`; use the Pack
step below for the `.mpack`.

### Pack

In Visual Studio for Mac, right-click the project and choose **Pack** (provided
by AddinMaker), or use the bundled tool:

```sh
"/Applications/Visual Studio.app/Contents/MacOS/vstool" setup pack \
  "$PWD/bin/Release/Omnia.FileIcons.dll" -d:"$PWD/bin"
```

The output is `Omnia.FileIcons.0.1.mpack`.

Packaging note: plain `vstool setup pack` writes only the assembly metadata to
`addin.info`; the addin engine scans embedded `*.addin.xml` resources at load
time and merges them (`Mono.Addins.Database.AddinScanner.ScanEmbeddedDescription`).
AddinMaker's Pack task generates a merged manifest as well. The embedded
`Manifest.addin.xml` is the source of the two extension nodes.

## Install

Use **Visual Studio > Extensions > Manage Extensions > Install from file**, or:

```sh
"/Applications/Visual Studio.app/Contents/MacOS/vstool" setup install -y \
  "$PWD/bin/Omnia.FileIcons.0.1.mpack"
```

Restart Visual Studio for Mac.

## Verify

1. Open a solution with several file types.
2. Every project file, solution-folder file, and **Show All Files** file should
   show the same grey page icon.
3. Folders, projects, references, and the solution root should keep their
   existing icons.
4. A linked file should show the grey page plus the existing link overlay.

If nothing changes, check that the addin is enabled in the Extension Manager and
that the addin log does not report a missing `Omnia.FileIcons.dll` or unknown
`omnia-monochrome-file` icon.

## Scope and limits

- **Solution pad only.** The extension is registered on
  `/MonoDevelop/Ide/Pads/ProjectPad`. Other pads and dialogs are untouched.
- **File nodes only.** The match is `IFileItem`; folders and non-file nodes are
  deliberately excluded.
- **One fixed grey.** The icon is a static PNG, not tinted from the current
  theme. It is monochrome grey in both light and dark themes, but it does not
  follow the theme's exact foreground colour.
- **No per-extension icons.** Every matched file gets the same icon. If you
  later want a small set of colours, use several stock icons and branch on
  `IFileItem.FileName` extension in `BuildNode`.
- **Load-order assumption.** The override relies on addin extension nodes being
  appended after the core `ProjectFileNodeBuilder`. The core addin is a
  dependency and loads first; a future host that changes extension ordering
  could let the core builder run last and restore the type glyph.
- **No resource patching.** The IDE's own icons and MIME mappings are not
  modified, so uninstalling the addin restores the original behaviour.

## Host reality check

The task brief describes the host as MonoDevelop 8.1 on Mono/.NET Framework
4.7.2. The installed app is Visual Studio for Mac 17.6.14, and its
`MonoDevelop.Ide.dll` reports `.NETCoreApp,Version=v7.0`; the bundle includes
`Contents/dotnet/shared/Microsoft.NETCore.App/7.0.3` and no standalone `dotnet`
SDK on PATH.

The legacy `Omnia.FileIcons.csproj` follows the requested net472/AddinMaker
shape and is appropriate for a Mono-era MonoDevelop 8.1 install. It will not
compile against the .NET 7 assemblies in this 17.6.14 install. For this machine,
use `Omnia.FileIcons.Net7.csproj`. The C# source is the same in both projects;
only the target framework, references, and dependency version differ.

## Validation performed

- `xmllint` and `ElementTree` parse both project files and the addin manifest.
- The C# source compiles with the bundled Roslyn `csc.exe` under the bundled
  .NET 7 runtime against the installed `MonoDevelop.Core.dll`,
  `MonoDevelop.Ide.dll`, `Xwt.dll` and `Mono.Addins.dll`. Both the
  `NET7_0_OR_GREATER` dependency branch and the legacy 8.1 branch compile.
- `Omnia.FileIcons.Net7.csproj` builds with the installed .NET 7 SDK at
  `/usr/local/share/dotnet/dotnet` (SDK 7.0.317, not on PATH): zero errors, two
  MSB3243 warnings about `System.Security.Cryptography` version unification
  from `Microsoft.VisualStudioMac.Sdk` 17.5.0.
- `Mono.Addins.Description.AddinDescription.Read` parses the embedded
  `Manifest.addin.xml` and reports the two expected extension paths:
  `/MonoDevelop/Core/StockIcons` and `/MonoDevelop/Ide/Pads/ProjectPad`.
- The installed 17.6.14 IL was inspected: `TreeViewModel.GetBuilderChain`
  appends `NodeBuilderExtension` instances after the core `TypeNodeBuilder`,
  and `TreeViewModel.UpdateNode` invokes `BuildNode` in chain order. The
  override therefore does not rely only on the archived source tree.
- A small harness instantiated `MonochromeFileIconNodeBuilder` and confirmed
  `CanBuildNode(typeof(ProjectFile)) == true`,
  `CanBuildNode(typeof(string)) == false`, and
  `CanBuildNode(typeof(IFileItem)) == true`.
- `vstool setup pack` produced a `.mpack` containing `addin.info` and
  `Omnia.FileIcons.dll`.

It was not compiled against net472 MonoDevelop 8.1 reference assemblies because
those are not present on this machine. The APIs used are present in both the
8.1 source and the installed 17.6.14 assemblies.
