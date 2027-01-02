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

  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) {
    Write-Warning "Node.js 20+ not found in PATH (Node.js 22.13+ or 24+ is required on Windows to sync Codex Desktop thread list on delete)."
  } else {
    $nodeVer = (& $nodeCmd.Source -v 2>$null | Out-String).Trim()
    if ($nodeVer -match "^v(\d+)\.(\d+)") {
      $nodeMajor = [int]$Matches[1]
      $nodeMinor = [int]$Matches[2]
      if ($nodeMajor -lt 20) {
        Write-Warning "Detected Node.js $nodeVer; Node.js 20+ is required (22.13+ or 24+ on Windows for Codex Desktop thread list sync)."
      } elseif ($nodeMajor -lt 22 -or ($nodeMajor -eq 22 -and $nodeMinor -lt 13)) {
        Write-Warning "Detected Node.js $nodeVer; core plugin works, but syncing Codex Desktop thread list on delete on Windows requires Node.js 22.13+ or 24+."
      }
    }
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
