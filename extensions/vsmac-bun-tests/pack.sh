#!/usr/bin/env sh
# Build and package the Bun/Node test provider for the installed VS for Mac.
# The Microsoft.VisualStudioMac.Sdk PackageAddin target has a circular-dependency
# bug on 17.6, so the addin.info + zip are produced here.
set -eu
cd "$(dirname "$0")"

DOTNET="${DOTNET:-dotnet}"
command -v "$DOTNET" >/dev/null 2>&1 || DOTNET=/usr/local/share/dotnet/dotnet

"$DOTNET" build Omnia.BunNodeTests.csproj -c Release

OUT="bin/Release/net7.0"
cat > "$OUT/addin.info" <<'EOF'
<?xml version="1.0" encoding="utf-8"?>
<Addin id="BunNodeTests" version="0.1" namespace="Omnia" name="Bun / Node Test Runner" author="Omnia" description="Detects Bun and Node.js test projects and runs them from the Visual Studio for Mac Tests pad." category="IDE extensions">
  <Runtime>
    <Import assembly="Omnia.BunNodeTests.dll" />
  </Runtime>
  <Dependencies>
    <Addin id="::MonoDevelop.Core" version="17.6" />
    <Addin id="::MonoDevelop.Ide" version="17.6" />
    <Addin id="::MonoDevelop.UnitTesting" version="17.6" />
  </Dependencies>
</Addin>
EOF

rm -f "$OUT/Omnia.BunNodeTests.0.1.mpack"
(cd "$OUT" && zip -q Omnia.BunNodeTests.0.1.mpack addin.info Omnia.BunNodeTests.dll)

echo "Built $PWD/$OUT/Omnia.BunNodeTests.0.1.mpack"
echo "Install: \"/Applications/Visual Studio.app/Contents/MacOS/vstool\" setup install \"$PWD/$OUT/Omnia.BunNodeTests.0.1.mpack\""
