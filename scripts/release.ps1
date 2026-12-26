# Build the Windows installer and publish it as a GitHub Release.
# Usage (PowerShell, from the project folder):   .\scripts\release.ps1 "What changed in this version"
# Needs: GitHub CLI (https://cli.github.com) signed in with `gh auth login`.
param([string]$Notes = "Bug fixes and improvements.")
$ErrorActionPreference = "Stop"
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$tag = "v$version"
Write-Host "Building Omcomium $version ..."
npm run build
$setup = Get-ChildItem dist -Filter "*Setup*$version*.exe" | Select-Object -First 1
if (-not $setup) { throw "Setup file for $version not found in dist\" }
Write-Host "Publishing $tag with $($setup.Name) ..."
gh release create $tag $setup.FullName --repo omcho-root/omcomium --title "Omcomium $version" --notes $Notes
Write-Host "Done. Omcomium will offer $version in Update Manager."
