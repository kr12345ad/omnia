#!/usr/bin/env sh
# Build and package the Omnia Search solution category addin.
set -eu
cd "$(dirname "$0")"

DOTNET="${DOTNET:-dotnet}"
command -v "$DOTNET" >/dev/null 2>&1 || DOTNET=/usr/local/share/dotnet/dotnet

"$DOTNET" build Omnia.Search.csproj -c Release

OUT="bin/Release/net7.0"
cat > "$OUT/addin.info" <<'EOF'
<?xml version="1.0" encoding="utf-8"?>
<Addin id="Search" version="0.1" namespace="Omnia" name="Omnia Search" author="Omnia" description="Adds an Omnia category to the Visual Studio for Mac Search solution box. It indexes package scripts and test cases across Python, Rust, C/C++, JVM, Swift, .NET, Go, Ruby, PHP, and JavaScript, then runs the selected item with intent-aware fuzzy matching." category="IDE extensions">
  <Runtime>
    <Import assembly="Omnia.Search.dll" />
  </Runtime>
  <Dependencies>
    <Addin id="::MonoDevelop.Core" version="17.6" />
    <Addin id="::MonoDevelop.Ide" version="17.6" />
  </Dependencies>
</Addin>
EOF

rm -f "$OUT/Omnia.Search.0.1.mpack"
(cd "$OUT" && zip -q Omnia.Search.0.1.mpack addin.info Omnia.Search.dll)

echo "Built $PWD/$OUT/Omnia.Search.0.1.mpack"
echo "Install: \"/Applications/Visual Studio.app/Contents/MacOS/vstool\" setup install \"$PWD/$OUT/Omnia.Search.0.1.mpack\""
