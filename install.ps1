param(
  [string]$DefaultCwd = "",
  [switch]$SkipNpmInstall
)

$ErrorActionPreference = "Stop"

$BundleRoot = $PSScriptRoot
$HomeDir = [Environment]::GetFolderPath("UserProfile")
$PluginTarget = Join-Path $HomeDir ".gemini\config\plugins\pig-ravity"
$LegacyDshPlugin = Join-Path $HomeDir ".gemini\config\plugins\dsh-exec"
$LegacySkillTarget = Join-Path $HomeDir ".gemini\config\skills\dsh-workflow"

$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
$NpmCmd = Get-Command npm -ErrorAction SilentlyContinue
if (-not $NodeCmd -or -not $NpmCmd) {
  throw "Node.js (>= 18) and npm are required. Please install Node.js and re-run install.ps1."
}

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

# Clean up legacy dsh-exec plugin & dsh-workflow skill to prevent duplicate rules/hooks
if (Test-Path $LegacyDshPlugin) {
  Write-Host "==> Removing legacy dsh-exec plugin at: $LegacyDshPlugin"
  try {
    Remove-Item -Recurse -Force $LegacyDshPlugin -ErrorAction Stop
  } catch {
    Write-Warning "    Legacy dsh-exec folder is currently locked by a running process; neutralizing its manifests..."
    foreach ($rel in @("plugin.json", "mcp_config.json", "hooks.json", "rules\AGENTS.md")) {
      $p = Join-Path $LegacyDshPlugin $rel
      if (Test-Path $p) {
        try { Remove-Item -Force $p -ErrorAction Stop } catch {}
      }
    }
    Write-Warning "    You can delete $LegacyDshPlugin manually after restarting Antigravity."
  }
}
if (Test-Path $LegacySkillTarget) {
  Write-Host "==> Removing legacy dsh-workflow skill at: $LegacySkillTarget"
  try { Remove-Item -Recurse -Force $LegacySkillTarget -ErrorAction Stop } catch {}
}

Write-Host "==> Deploying auto-enabled PiG-ravity plugin to: $PluginTarget"
New-Item -ItemType Directory -Force -Path $PluginTarget | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $PluginTarget "server") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $PluginTarget "rules") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $PluginTarget "hooks") | Out-Null

$PluginSrc = Join-Path $BundleRoot "plugins\pig-ravity"
Copy-Item -Force (Join-Path $PluginSrc "plugin.json") (Join-Path $PluginTarget "plugin.json")
Copy-Item -Force (Join-Path $PluginSrc "README.md") (Join-Path $PluginTarget "README.md")
Copy-Item -Force (Join-Path $PluginSrc "hooks.json") (Join-Path $PluginTarget "hooks.json")
Copy-Item -Force (Join-Path $PluginSrc "hooks\block-code-writes.mjs") (Join-Path $PluginTarget "hooks\block-code-writes.mjs")
Copy-Item -Force (Join-Path $PluginSrc "rules\AGENTS.md") (Join-Path $PluginTarget "rules\AGENTS.md")

foreach ($srvFile in @("package.json", "logger.mjs", "config.mjs", "scope-guard.mjs", "repo-map.mjs", "worker.mjs", "usage.mjs", "server.mjs", "usage-app.html")) {
  Copy-Item -Force (Join-Path $PluginSrc "server\$srvFile") (Join-Path $PluginTarget "server\$srvFile")
}
$LockSrc = Join-Path $PluginSrc "server\package-lock.json"
if (Test-Path $LockSrc) {
  Copy-Item -Force $LockSrc (Join-Path $PluginTarget "server\package-lock.json")
}

# Deep-merge config.json: preserve existing user values while adding new defaults
$ConfigSrc = Join-Path $PluginSrc "config.json"
$ConfigTarget = Join-Path $PluginTarget "config.json"
if (-not (Test-Path $ConfigTarget)) {
  Copy-Item -Force $ConfigSrc $ConfigTarget
  Write-Host "    Initialized default config.json (opencode-go / deepseek-v4.1-flash)"
} else {
  $env:PIG_CFG_SRC = $ConfigSrc
  $env:PIG_CFG_DST = $ConfigTarget
  @'
const fs = require("node:fs");
function deepMergeDefaults(defaults, user) {
  if (!user || typeof user !== "object" || Array.isArray(user)) return user ?? defaults;
  const out = { ...defaults };
  for (const [k, v] of Object.entries(user)) {
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      defaults[k] &&
      typeof defaults[k] === "object" &&
      !Array.isArray(defaults[k])
    ) {
      out[k] = deepMergeDefaults(defaults[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}
const defObj = JSON.parse(fs.readFileSync(process.env.PIG_CFG_SRC, "utf8"));
let userObj = {};
try { userObj = JSON.parse(fs.readFileSync(process.env.PIG_CFG_DST, "utf8")); } catch {}
const merged = deepMergeDefaults(defObj, userObj);
fs.writeFileSync(process.env.PIG_CFG_DST, JSON.stringify(merged, null, 2) + "\n", "utf8");
'@ | & node -
  $mergeRc = $LASTEXITCODE
  Remove-Item Env:\PIG_CFG_SRC, Env:\PIG_CFG_DST -ErrorAction SilentlyContinue
  if ($mergeRc -ne 0) {
    throw "Failed to merge config.json (exit $mergeRc)"
  }
  Write-Host "    Merged existing user config.json with any new default fields"
}

# Build machine-specific foreground mcp_config.json (UTF-8 without BOM)
$ServerEntry = ((Join-Path $PluginTarget "server\server.mjs") -replace '\\', '/')
$ServerConfig = [ordered]@{
  command        = "node"
  args           = @($ServerEntry)
  enabledTools   = @("pig_list_providers", "pig_repo_map", "pig_run", "opencode_usage")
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
$McpConfigPath = Join-Path $PluginTarget "mcp_config.json"
[System.IO.File]::WriteAllText($McpConfigPath, $McpConfigJson, [System.Text.UTF8Encoding]::new($false))
Write-Host "    Wrote foreground mcp_config.json -> $ServerEntry"

if (-not $SkipNpmInstall) {
  Write-Host "==> Installing Pi Core & MCP server dependencies in $PluginTarget\server ..."
  Push-Location (Join-Path $PluginTarget "server")
  try {
    $hasLock = Test-Path "package-lock.json"
    $rc = if ($hasLock) { Invoke-NpmSafe -Arguments @("ci", "--omit=dev", "--no-audit", "--no-fund") } else { 1 }
    if ($rc -ne 0) {
      $rc2 = Invoke-NpmSafe -Arguments @("install", "--omit=dev", "--no-audit", "--no-fund")
      if ($rc2 -ne 0) {
        throw "npm install failed with exit code $rc2"
      }
    }
  } finally {
    Pop-Location
  }
}

$HasOpenCodeKey = -not [string]::IsNullOrWhiteSpace($env:OPENCODE_GO_API_KEY)
if (-not $HasOpenCodeKey) {
  $UserKey = [Environment]::GetEnvironmentVariable("OPENCODE_GO_API_KEY", "User")
  $HasOpenCodeKey = -not [string]::IsNullOrWhiteSpace($UserKey)
}

Write-Host ""
Write-Host "=========================================="
Write-Host "PiG-ravity deployment complete! (Auto-enabled, zero external CLI needed)"
Write-Host "  Plugin  : $PluginTarget"
Write-Host "  Config  : $ConfigTarget"
Write-Host "  Rules   : $PluginTarget\rules\AGENTS.md (always active)"
Write-Host "  Hook    : $PluginTarget\hooks.json (ask guard + Stop cancel sync)"
Write-Host "  Tools   : pig_list_providers, pig_repo_map, pig_run, opencode_usage [UI]"
Write-Host "  Logs    : $PluginTarget\state\mcp.log (<= 1 MB rolling)"
if ($HasOpenCodeKey) {
  Write-Host "  OpenCode: OPENCODE_GO_API_KEY detected"
} else {
  Write-Warning "  OpenCode: OPENCODE_GO_API_KEY is NOT set yet."
  Write-Host '            Run in PowerShell: [Environment]::SetEnvironmentVariable("OPENCODE_GO_API_KEY", "<YOUR_KEY>", "User")'
}
Write-Host "=========================================="
