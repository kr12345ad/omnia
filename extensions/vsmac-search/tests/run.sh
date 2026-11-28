#!/usr/bin/env sh
# Build and run the multi-language discovery/runner fixtures.
set -eu
cd "$(dirname "$0")/.."

DOTNET="${DOTNET:-dotnet}"
command -v "$DOTNET" >/dev/null 2>&1 || DOTNET=/usr/local/share/dotnet/dotnet

"$DOTNET" run --project tests/Omnia.Search.Fixtures/Omnia.Search.Fixtures.csproj -c Release
