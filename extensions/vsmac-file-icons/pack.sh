#!/usr/bin/env sh
# Build and package the monochrome Solution-pad icon addin.
set -eu
cd "$(dirname "$0")"

DOTNET="${DOTNET:-dotnet}"
command -v "$DOTNET" >/dev/null 2>&1 || DOTNET=/usr/local/share/dotnet/dotnet

"$DOTNET" build Omnia.FileIcons.Net7.csproj -c Release

OUT="bin/Release/net7.0"
cat > "$OUT/addin.info" <<'EOF'
<?xml version="1.0" encoding="utf-8"?>
<Addin id="FileIcons" version="0.1" namespace="Omnia" name="Omnia File Icons" author="Omnia" description="Renders every file in the Solution pad with one monochrome grey icon instead of the per-type glyph." category="IDE extensions">
  <Runtime>
    <Import assembly="Omnia.FileIcons.dll" />
  </Runtime>
  <Dependencies>
    <Addin id="::MonoDevelop.Core" version="17.6" />
    <Addin id="::MonoDevelop.Ide" version="17.6" />
  </Dependencies>
</Addin>
EOF

rm -f "$OUT/Omnia.FileIcons.0.1.mpack"
(cd "$OUT" && zip -q Omnia.FileIcons.0.1.mpack addin.info Omnia.FileIcons.dll)

echo "Built $PWD/$OUT/Omnia.FileIcons.0.1.mpack"
echo "Install: \"/Applications/Visual Studio.app/Contents/MacOS/vstool\" setup install \"$PWD/$OUT/Omnia.FileIcons.0.1.mpack\""
