param(
  [string]$DefaultCwd = "",
  [switch]$SkipNpmInstall,
  [switch]$DryRun,
  [switch]$Uninstall,
  [switch]$CleanLegacy
)

$ErrorActionPreference = "Stop"

$BundleRoot = $PSScriptRoot

function Fail {
  param([string]$Message)
  Write-Error $Message
  exit 1
}

# --- Validate Node.js >= 18 ------------------------------------------------
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Fail "Node.js (>= 18) is required. Please install Node.js and re-run install.ps1."
}
$NodeMajorRaw = (& node -p "process.versions.node.split('.')[0]" 2>$null | Out-String).Trim()
$NodeMajor = 0
if (-not [int]::TryParse($NodeMajorRaw, [ref]$NodeMajor) -or $NodeMajor -lt 18) {
  Fail "Node.js >= 18 is required (found major version: $NodeMajorRaw)."
}

# --- Resolve home directory through Node for 100% parity with hooks --------
$HomeDir = (& node -e "console.log(require('node:os').homedir())" 2>$null | Out-String).Trim()
if ([string]::IsNullOrWhiteSpace($HomeDir)) {
  Fail "Failed to resolve home directory via Node.js."
}

$PluginTarget = Join-Path $HomeDir ".gemini\config\plugins\pig-ravity"
$LegacyDshPlugin = Join-Path $HomeDir ".gemini\config\plugins\dsh-exec"
$LegacySkillTarget = Join-Path $HomeDir ".gemini\config\skills\dsh-workflow"

# --- Uninstall mode ---------------------------------------------------------
if ($Uninstall) {
  if (-not (Test-Path $PluginTarget)) {
    Write-Host "==> No installed PiG-ravity plugin found at: $PluginTarget"
    exit 0
  }
  if ($DryRun) {
    Write-Host "[dry-run] Would remove installed plugin directory: $PluginTarget"
    Write-Host "[dry-run] Dry run complete - no files were modified."
    exit 0
  }
  Write-Host "==> Uninstalling PiG-ravity plugin from: $PluginTarget"
  Remove-Item -Recurse -Force $PluginTarget
  Write-Host "PiG-ravity uninstall complete."
  exit 0
}

function Deploy-File {
  param([string]$Source, [string]$Destination)
  if (-not (Test-Path $Source)) {
    Fail "Missing source file: $Source"
  }
  if ($DryRun) {
    Write-Host "[dry-run] Copy $Source -> $Destination"
  } else {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Destination) | Out-Null
    Copy-Item -Force $Source $Destination
  }
}

# --- Legacy dsh-exec / dsh-workflow handling -------------------------------
foreach ($legacyPath in @($LegacyDshPlugin, $LegacySkillTarget)) {
  if (Test-Path $legacyPath) {
    if ($CleanLegacy) {
      if ($DryRun) {
        Write-Host "[dry-run] Would remove legacy path: $legacyPath"
      } else {
        Write-Host "==> Removing legacy path: $legacyPath"
        try {
          Remove-Item -Recurse -Force $legacyPath -ErrorAction Stop
        } catch {
          Write-Warning "    Could not fully remove $legacyPath : $($_.Exception.Message)"
        }
      }
    } else {
      Write-Host "==> Legacy path detected: $legacyPath"
      Write-Host "    Left untouched (pass -CleanLegacy to remove it)."
    }
  }
}

# --- Deploy files -----------------------------------------------------------
Write-Host "==> Deploying auto-enabled PiG-ravity plugin to: $PluginTarget"
if (-not $DryRun) {
  foreach ($dir in @(
      $PluginTarget,
      (Join-Path $PluginTarget "assets"),
      (Join-Path $PluginTarget "server"),
      (Join-Path $PluginTarget "rules"),
      (Join-Path $PluginTarget "hooks")
    )) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
  }
} else {
  Write-Host "[dry-run] Ensure plugin directories exist under: $PluginTarget"
}

$PluginSrc = Join-Path $BundleRoot "plugins\pig-ravity"

Deploy-File (Join-Path $PluginSrc "assets\logo.png") (Join-Path $PluginTarget "assets\logo.png")
Deploy-File (Join-Path $PluginSrc "plugin.json") (Join-Path $PluginTarget "plugin.json")
Deploy-File (Join-Path $PluginSrc "README.md") (Join-Path $PluginTarget "README.md")
Deploy-File (Join-Path $PluginSrc "hooks.json") (Join-Path $PluginTarget "hooks.json")
Deploy-File (Join-Path $PluginSrc "hooks\block-code-writes.mjs") (Join-Path $PluginTarget "hooks\block-code-writes.mjs")
Deploy-File (Join-Path $PluginSrc "rules\AGENTS.md") (Join-Path $PluginTarget "rules\AGENTS.md")

foreach ($srvFile in @(
    "package.json",
    "package-lock.json",
    "fs-utils.mjs",
    "logger.mjs",
    "credentials.mjs",
    "config.mjs",
    "scope-guard.mjs",
    "projects.mjs",
    "repo-map.mjs",
    "update-check.mjs",
    "worker.mjs",
    "stats.mjs",
    "server.mjs",
    "dashboard-app.html"
  )) {
  Deploy-File (Join-Path $PluginSrc "server\$srvFile") (Join-Path $PluginTarget "server\$srvFile")
}

# --- Clean up obsolete server files left by older versions -----------------
foreach ($oldSrv in @("usage.mjs", "usage-app.html")) {
  $oldPath = Join-Path $PluginTarget "server\$oldSrv"
  if (Test-Path $oldPath) {
    if ($DryRun) {
      Write-Host "[dry-run] Would remove obsolete server file: $oldPath"
    } else {
      Remove-Item -Force $oldPath
      Write-Host "    Removed obsolete server file: $oldPath"
    }
  }
}

# --- Deep-merge config.json via shared script ------------------------------
$ConfigSrc = Join-Path $PluginSrc "config.json"
$ConfigTarget = Join-Path $PluginTarget "config.json"
$MergeScript = Join-Path $BundleRoot "scripts\merge-config.mjs"
if ($DryRun) {
  if (Test-Path $ConfigTarget) {
    Write-Host "[dry-run] Would deep-merge $ConfigSrc -> $ConfigTarget"
  } else {
    Write-Host "[dry-run] Would initialize $ConfigTarget from $ConfigSrc"
  }
} else {
  & node $MergeScript $ConfigSrc $ConfigTarget
  if ($LASTEXITCODE -ne 0) {
    Fail "Failed to merge config.json (exit $LASTEXITCODE)"
  }
  if (-not (Test-Path $ConfigTarget)) {
    Fail "Config merge did not produce $ConfigTarget"
  }
  Write-Host "    Merged config.json with any new default fields (user values preserved)"
}

# --- Write install metadata (UTF-8 without BOM) ---------------------------
$InstallMetaPath = Join-Path $PluginTarget "install-meta.json"
$InstallVersion = ""
$SrcPluginJson = Join-Path $PluginSrc "plugin.json"
if (Test-Path $SrcPluginJson) {
  try {
    $PluginJsonObj = Get-Content -Raw -Path $SrcPluginJson -Encoding UTF8 | ConvertFrom-Json
    if ($null -ne $PluginJsonObj.version) { $InstallVersion = [string]$PluginJsonObj.version }
  } catch {
    $InstallVersion = ""
  }
}
$InstallCommit = ""
try {
  $CommitOut = (& git -C $BundleRoot rev-parse --short HEAD 2>$null | Out-String).Trim()
  if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($CommitOut)) {
    $InstallCommit = $CommitOut
  }
} catch {
  $InstallCommit = ""
}
if ($DryRun) {
  Write-Host "[dry-run] Would write install-meta.json (version=$InstallVersion, commit=$InstallCommit) -> $InstallMetaPath"
} else {
  $InstallMeta = [ordered]@{
    version       = $InstallVersion
    commit        = $InstallCommit
    sourceRepoDir = ($BundleRoot -replace '\\', '/')
    installedAt   = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")
  }
  $InstallMetaJson = ($InstallMeta | ConvertTo-Json -Depth 4) + "`n"
  [System.IO.File]::WriteAllText($InstallMetaPath, $InstallMetaJson, [System.Text.UTF8Encoding]::new($false))
  Write-Host "    Wrote install-meta.json (version=$InstallVersion, commit=$InstallCommit)"
}

# --- Build machine-specific foreground mcp_config.json (UTF-8 without BOM)
$ServerEntry = ((Join-Path $PluginTarget "server\server.mjs") -replace '\\', '/')
$McpConfigPath = Join-Path $PluginTarget "mcp_config.json"
if ($DryRun) {
  Write-Host "[dry-run] Would write mcp_config.json -> $ServerEntry"
} else {
  $ServerConfig = [ordered]@{
    command        = "node"
    args           = @($ServerEntry)
    enabledTools   = @(
      "pig_list_providers",
      "pig_repo_map",
      "pig_run",
      "pig_dashboard",
      "pig_ui_get_state",
      "pig_ui_save_config",
      "pig_ui_set_credential",
      "pig_ui_test_provider"
    )
    timeoutSeconds = 3600
  }
  if (-not [string]::IsNullOrWhiteSpace($DefaultCwd)) {
    $ServerConfig["cwd"] = ($DefaultCwd -replace '\\', '/')
  }
  $McpConfig = [ordered]@{
    mcpServers = [ordered]@{
      "pig-ravity" = $ServerConfig
    }
  }
  $McpConfigJson = ($McpConfig | ConvertTo-Json -Depth 6) + "`n"
  [System.IO.File]::WriteAllText($McpConfigPath, $McpConfigJson, [System.Text.UTF8Encoding]::new($false))
  Write-Host "    Wrote foreground mcp_config.json -> $ServerEntry"
}

# --- Install server dependencies -------------------------------------------
function Invoke-NpmSafe {
  param([string[]]$Arguments)
  $prevEap = $ErrorActionPreference
  try {
    $ErrorActionPreference = "Continue"
    & npm @Arguments | Out-Host
    return [int]$LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
  }
}

if ($DryRun) {
  Write-Host "[dry-run] Would install server dependencies (npm ci --omit=dev --no-audit --no-fund, fallback npm install --omit=dev --no-audit --no-fund)"
} elseif ($SkipNpmInstall) {
  Write-Host "==> Skipping npm install (-SkipNpmInstall)"
} else {
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Fail "npm is required to install server dependencies (re-run with -SkipNpmInstall to bypass)."
  }
  Write-Host "==> Installing Pi Core & MCP server dependencies in $PluginTarget\server ..."
  Push-Location (Join-Path $PluginTarget "server")
  try {
    $hasLock = Test-Path "package-lock.json"
    $rc = if ($hasLock) { Invoke-NpmSafe -Arguments @("ci", "--omit=dev", "--no-audit", "--no-fund") } else { 1 }
    if ($rc -ne 0) {
      $rc2 = Invoke-NpmSafe -Arguments @("install", "--omit=dev", "--no-audit", "--no-fund")
      if ($rc2 -ne 0) {
        Fail "npm install failed with exit code $rc2"
      }
    }
  } finally {
    Pop-Location
  }
}

if ($DryRun) {
  Write-Host ""
  Write-Host "[dry-run] Dry run complete - no files were modified."
  exit 0
}

Write-Host ""
Write-Host "=========================================="
Write-Host "PiG-ravity deployment complete! (Auto-enabled, zero external CLI needed)"
Write-Host "  Plugin  : $PluginTarget"
Write-Host "  Config  : $ConfigTarget"
Write-Host "  Rules   : $PluginTarget\rules\AGENTS.md (always active)"
Write-Host "  Hook    : $PluginTarget\hooks.json (ask guard + Stop cancel sync)"
Write-Host "  Tools   : pig_list_providers, pig_repo_map, pig_run, pig_dashboard, pig_ui_get_state, pig_ui_save_config, pig_ui_set_credential, pig_ui_test_provider"
Write-Host "  Logs    : $PluginTarget\state\mcp.log (<= 1 MB rolling)"
Write-Host "  Next    : 打开 Antigravity 侧栏「PiG-ravity」面板 →「配置」页，选择 43+ 内置或自定义供应商并填入 API Key 即可使用（插件已默认自动启用）"
Write-Host "=========================================="
