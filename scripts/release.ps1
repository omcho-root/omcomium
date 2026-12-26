# Build the Windows installer and publish it as a GitHub Release.
# Usage (PowerShell, from the project folder):   .\scripts\release.ps1 "What changed in this version"
# Needs: GitHub CLI (https://cli.github.com) signed in with `gh auth login`.
param([string]$Notes = "Bug fixes and improvements.", [int]$Pack = 0)
$ErrorActionPreference = "Stop"
$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
if ($Pack -gt 0) {
  (Get-Content package.json -Raw) -replace '"pack":\s*\d+', "`"pack`": $Pack" | Set-Content package.json
}
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$tag = "v$version"
$title = if ($Pack -gt 0) { "Omcomium Pack $Pack ($version)" } else { "Omcomium $version" }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw "GitHub CLI (gh) not found. Install it from https://cli.github.com and run: gh auth login" }
# "release not found" is the normal answer here, so don't let PowerShell treat it as a failure.
$ErrorActionPreference = "Continue"
gh release view $tag --repo omcho-root/omcomium 2>&1 | Out-Null
$exists = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = "Stop"
if ($exists) { throw "Release $tag already exists. Raise the version in package.json (currently $version) and save the file, then run this again." }
Write-Host "Building Omcomium $version ..."
npm run build
if ($LASTEXITCODE -ne 0) { throw "Build failed." }
$setup = Get-ChildItem dist -Filter "*Setup*$version*.exe" | Select-Object -First 1
if (-not $setup) { throw "Setup file for $version not found in dist\" }
Write-Host "Publishing $tag with $($setup.Name) ..."
gh release create $tag $setup.FullName --repo omcho-root/omcomium --title $title --notes $Notes
if ($LASTEXITCODE -ne 0) { throw "Publishing the release failed." }
Write-Host "Done. Omcomium will offer $version in Update Manager."
