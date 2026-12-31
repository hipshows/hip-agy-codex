param(
  [string]$Repo = "hipshows/hip-agy-codex",
  [string]$Version = "latest",
  [string]$TargetDir = (Join-Path $env:USERPROFILE ".gemini\config\plugins\hip-agy-codex")
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

if ($Version -eq "latest") {
  $baseUrl = "https://github.com/$Repo/releases/latest/download"
} else {
  $tag = "v" + ($Version -replace "^[vV]", "")
  $baseUrl = "https://github.com/$Repo/releases/download/$tag"
}

$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("hip-agy-codex-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

try {
  $zipPath = Join-Path $tmpDir "hip-agy-codex.zip"
  $sumsPath = Join-Path $tmpDir "SHA256SUMS.txt"

  Write-Host "Downloading hip-agy-codex ($Version) from $Repo..."
  Invoke-WebRequest -Uri "$baseUrl/hip-agy-codex.zip" -OutFile $zipPath -UseBasicParsing
  Invoke-WebRequest -Uri "$baseUrl/SHA256SUMS.txt" -OutFile $sumsPath -UseBasicParsing

  $expectedLine = Get-Content $sumsPath | Where-Object { $_ -match "hip-agy-codex\.zip$" } | Select-Object -First 1
  if (-not $expectedLine) {
    throw "SHA256SUMS.txt does not contain an entry for hip-agy-codex.zip."
  }
  $expectedHash = ($expectedLine -split "\s+")[0].ToLowerInvariant()
  if ($expectedHash -notmatch "^[a-f0-9]{64}$") {
    throw "Invalid SHA-256 checksum format in SHA256SUMS.txt."
  }
  $actualHash = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $expectedHash) {
    throw "SHA-256 checksum mismatch! Expected $expectedHash, got $actualHash"
  }

  New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
  Expand-Archive -Path $zipPath -DestinationPath $TargetDir -Force

  Write-Host "Installed hip-agy-codex to: $TargetDir" -ForegroundColor Green

  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Warning "Node.js 20+ not found in PATH."
  }
  if (-not (Get-Command codex -ErrorAction SilentlyContinue)) {
    Write-Warning "Codex CLI not found. Install via: npm install -g @openai/codex ; codex login"
  }

  Write-Host "Done! Open Antigravity and click hip-agy-codex in the sidebar (or reload MCP if already open)."
} finally {
  if (Test-Path $tmpDir) {
    Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
