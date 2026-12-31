param(
  [switch]$InitWorkspace,
  [switch]$SyncUpstream,
  [switch]$ReviewOnly,
  [switch]$BuildAndDeploy,
  [switch]$RollbackLast,
  [switch]$Rollback,
  [switch]$ExportPatch,
  [switch]$PrintDevStatus,
  [switch]$NoLaunch,
  [switch]$SkipAiReview,

  [string]$WorkspaceDir = (Join-Path $env:USERPROFILE 'LoLDraftAdvisor-src'),
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\LoLDraftAdvisor'),
  [string]$Repo = 'susuzheng/lol-draft-advisor'
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$AppDataDir = Join-Path $env:APPDATA 'lol-bot-advisor'
$PlaybookPath = Join-Path $AppDataDir 'user_playbook.md'
$ExePath = Join-Path $InstallDir 'LoL Draft Advisor.exe'
$ShortcutPath = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\LoL Draft Advisor.lnk'
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Refresh-ProcessPath {
  $m = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $u = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:PATH = (@($env:PATH, $m, $u) | Where-Object { $_ }) -join ';'
}

function Write-Utf8NoBom {
  param([string]$Path, [string]$Text)
  $parent = Split-Path -Parent $Path
  if ($parent -and -not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  [System.IO.File]::WriteAllText($Path, $Text, $Utf8NoBom)
}

function Test-CmdAvailable {
  param([string]$Name)
  return ($null -ne (Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1))
}

function Ensure-Tooling {
  Refresh-ProcessPath
  $needGit = -not (Test-CmdAvailable 'git')
  $needNode = -not ((Test-CmdAvailable 'node') -and (Test-CmdAvailable 'npm'))

  if (-not $needGit -and -not $needNode) {
    return
  }

  if (-not (Test-CmdAvailable 'winget')) {
    $missing = @()
    if ($needGit) { $missing += 'Git' }
    if ($needNode) { $missing += 'Node.js LTS' }
    throw "Missing required tools ($($missing -join ', ')) and winget is unavailable. Please install them manually and retry."
  }

  if ($needGit) {
    Write-Host 'Installing Git for Windows via winget...'
    & winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) {
      throw "winget install Git.Git failed with exit code $LASTEXITCODE"
    }
    Refresh-ProcessPath
  }

  if ($needNode) {
    Write-Host 'Installing Node.js LTS via winget...'
    & winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) {
      throw "winget install OpenJS.NodeJS.LTS failed with exit code $LASTEXITCODE"
    }
    Refresh-ProcessPath
  }

  if (-not (Test-CmdAvailable 'git')) {
    throw 'Git was installed but is still not found in PATH. Please restart your terminal and retry.'
  }
  if (-not ((Test-CmdAvailable 'node') -and (Test-CmdAvailable 'npm'))) {
    throw 'Node.js was installed but node/npm is still not found in PATH. Please restart your terminal and retry.'
  }
}

function Ensure-LocalGitIdentity {
  param([string]$WorkDir)
  if (-not (Test-Path -LiteralPath (Join-Path $WorkDir '.git'))) { return }
  Push-Location $WorkDir
  try {
    $name = [string]((& git config --get user.name 2>$null | Select-Object -First 1))
    $email = [string]((& git config --get user.email 2>$null | Select-Object -First 1))
    if ([string]::IsNullOrWhiteSpace($name)) {
      & git config user.name 'Local Customizer' | Out-Null
    }
    if ([string]::IsNullOrWhiteSpace($email)) {
      & git config user.email 'local-customizer@users.noreply.github.com' | Out-Null
    }
  } finally {
    Pop-Location
  }
}

function Stop-RunningAdvisor {
  $appProcs = @(Get-CimInstance Win32_Process -Filter "Name='LoL Draft Advisor.exe'" -ErrorAction SilentlyContinue)
  $appPids = @($appProcs | ForEach-Object { $_.ProcessId })
  if ($appPids.Count -gt 0) {
    $childAgy = @(Get-CimInstance Win32_Process -Filter "Name='agy.exe'" -ErrorAction SilentlyContinue | Where-Object { $appPids -contains $_.ParentProcessId })
    foreach ($c in $childAgy) {
      Stop-Process -Id $c.ProcessId -Force -ErrorAction SilentlyContinue
    }
    foreach ($p in $appPids) {
      Stop-Process -Id $p -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 1200
  }
}

function Ensure-StartMenuShortcut {
  param([string]$TargetExe, [string]$WorkDir, [string]$IconPath)
  try {
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut($ShortcutPath)
    $sc.TargetPath = $TargetExe
    $sc.WorkingDirectory = $WorkDir
    if ($IconPath -and (Test-Path -LiteralPath $IconPath)) {
      $sc.IconLocation = "$IconPath,0"
    }
    $sc.Description = 'LoL Draft Advisor - Read-only Draft Advisor & LLM Coach'
    $sc.Save()
  } catch {
    Write-Warning "Could not create Start Menu shortcut: $($_.Exception.Message)"
  }
}

function Get-InstalledVersion {
  if (-not (Test-Path -LiteralPath $ExePath)) { return '' }
  try {
    $vi = (Get-Item -LiteralPath $ExePath).VersionInfo
    if ($vi.ProductVersion) { return ($vi.ProductVersion -replace '^[vV]', '') }
    if ($vi.FileVersion) { return ($vi.FileVersion -replace '^[vV]', '') }
  } catch {}
  return ''
}

function Invoke-ReviewGates {
  param([string]$WorkDir, [switch]$NoAi)
  Push-Location $WorkDir
  try {
    Write-Host '[1/4] Running static safety & anti-bloat gate (review:check)...'
    & npm run review:check -- --base HEAD --full
    if ($LASTEXITCODE -ne 0) {
      throw "Static code review gate BLOCKED this change (exit $LASTEXITCODE). Fix all block issues before continuing."
    }

    Write-Host '[2/4] Running TypeScript check (npx tsc --noEmit)...'
    & npx tsc --noEmit
    if ($LASTEXITCODE -ne 0) {
      throw "TypeScript check failed (exit $LASTEXITCODE)."
    }

    Write-Host '[3/4] Running unit tests (npm test)...'
    & npm test
    if ($LASTEXITCODE -ne 0) {
      throw "Unit tests failed (exit $LASTEXITCODE)."
    }

    if (-not $NoAi) {
      Write-Host '[4/4] Running independent AI auto-review (review:ai)...'
      & npm run review:ai -- --base HEAD
      if ($LASTEXITCODE -ne 0) {
        throw "AI auto-review did not approve this change (exit $LASTEXITCODE). Read the findings above and fix them (or move personal preferences to user_playbook.md)."
      }
    } else {
      Write-Host '[4/4] AI auto-review skipped (rollback/official rebuild).'
    }
  } finally {
    Pop-Location
  }
}

function Save-LocalCheckpointCommit {
  param([string]$WorkDir)
  if (-not (Test-Path -LiteralPath (Join-Path $WorkDir '.git'))) { return }
  Ensure-LocalGitIdentity -WorkDir $WorkDir
  Push-Location $WorkDir
  try {
    $dirty = @(& git status --porcelain | ForEach-Object { "$_" } | Where-Object { $_.Trim().Length -gt 0 })
    if ($dirty.Count -eq 0) { return }

    $curBranch = [string]((& git rev-parse --abbrev-ref HEAD 2>$null | Select-Object -First 1))
    if ($curBranch -eq 'main') {
      Write-Host 'Switching to local customization branch "my-custom" for safe checkpointing...'
      & git checkout -B my-custom | Out-Null
      if ($LASTEXITCODE -ne 0) {
        Write-Warning 'Could not switch to branch my-custom; skipping checkpoint commit.'
        return
      }
    }

    & git add -A | Out-Null
    $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    & git commit -m "local-checkpoint: $stamp" | Out-Null
    if ($LASTEXITCODE -eq 0) {
      Write-Host "Saved local checkpoint commit: local-checkpoint: $stamp"
    }
  } finally {
    Pop-Location
  }
}

function Invoke-BuildAndDeploy {
  param(
    [string]$WorkDir,
    [string]$TargetDir,
    [switch]$SkipLaunch,
    [switch]$NoAi,
    [switch]$SkipCheckpoint
  )

  if (-not (Test-Path -LiteralPath (Join-Path $WorkDir 'package.json'))) {
    throw "package.json not found in $WorkDir. Run -InitWorkspace first."
  }

  Push-Location $WorkDir
  try {
    if (-not (Test-Path -LiteralPath (Join-Path $WorkDir 'node_modules'))) {
      Write-Host 'node_modules missing, running npm install...'
      & npm install
      if ($LASTEXITCODE -ne 0) { throw "npm install failed (exit $LASTEXITCODE)" }
    }
  } finally {
    Pop-Location
  }

  # Strict 5-stage gate: 1 static review -> 2 tsc -> 3 tests -> 4 AI review -> 5 pack/deploy/checkpoint
  Invoke-ReviewGates -WorkDir $WorkDir -NoAi:$NoAi

  Push-Location $WorkDir
  try {
    Write-Host '[5/5] Building unpacked app (npm run pack:dir)...'
    & npm run pack:dir
    if ($LASTEXITCODE -ne 0) { throw "pack:dir failed (exit $LASTEXITCODE). Deploy aborted." }
  } finally {
    Pop-Location
  }

  $unpackedDir = Join-Path $WorkDir 'release\win-unpacked'
  if (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'LoL Draft Advisor.exe'))) {
    throw "Build output missing: $unpackedDir\LoL Draft Advisor.exe"
  }

  Stop-RunningAdvisor

  $icoPath = Join-Path $TargetDir 'app.ico'
  $icoBackup = if (Test-Path -LiteralPath $icoPath) { [System.IO.File]::ReadAllBytes($icoPath) } else { $null }
  New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

  # Never touch %APPDATA%\lol-bot-advisor\*; preserve app.ico in install dir.
  robocopy $unpackedDir $TargetDir /MIR /XF app.ico /NFL /NDL /NJH /NJS /NC /NS | Out-Null
  if ($LASTEXITCODE -ge 8) {
    throw "robocopy deploy failed with exit code $LASTEXITCODE"
  }

  if ($null -ne $icoBackup) {
    [System.IO.File]::WriteAllBytes($icoPath, $icoBackup)
  } else {
    $resIcon = Join-Path $TargetDir 'resources\icon.ico'
    if (Test-Path -LiteralPath $resIcon) {
      Copy-Item -LiteralPath $resIcon -Destination $icoPath -Force
    }
  }

  $deployedExe = Join-Path $TargetDir 'LoL Draft Advisor.exe'
  Ensure-StartMenuShortcut -TargetExe $deployedExe -WorkDir $TargetDir -IconPath $icoPath
  Write-Host "Deployed custom build -> $TargetDir"

  if (-not $SkipCheckpoint) {
    Save-LocalCheckpointCommit -WorkDir $WorkDir
  }

  if (-not $SkipLaunch) {
    Start-Process -FilePath $deployedExe -ArgumentList '--background' | Out-Null
    Start-Sleep -Milliseconds 1200
    Write-Host 'Relaunched LoL Draft Advisor (--background).'
  }
}

if ($InitWorkspace) {
  Ensure-Tooling
  $repoUrl = "https://github.com/$Repo.git"
  if (-not (Test-Path -LiteralPath (Join-Path $WorkspaceDir '.git'))) {
    $parent = Split-Path -Parent $WorkspaceDir
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
      New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }
    Write-Host "Cloning $repoUrl -> $WorkspaceDir ..."
    & git clone $repoUrl $WorkspaceDir
    if ($LASTEXITCODE -ne 0) { throw "git clone failed (exit $LASTEXITCODE)" }
  } else {
    Write-Host "Workspace already initialized: $WorkspaceDir"
  }

  Ensure-LocalGitIdentity -WorkDir $WorkspaceDir

  Push-Location $WorkspaceDir
  try {
    if (-not (Test-Path -LiteralPath (Join-Path $WorkspaceDir 'node_modules'))) {
      Write-Host 'Installing dependencies (npm install)...'
      & npm install
      if ($LASTEXITCODE -ne 0) { throw "npm install failed (exit $LASTEXITCODE)" }
    }
  } finally {
    Pop-Location
  }
}

if ($SyncUpstream) {
  Ensure-Tooling
  if (-not (Test-Path -LiteralPath (Join-Path $WorkspaceDir '.git'))) {
    throw "Git workspace not found at $WorkspaceDir. Run -InitWorkspace first."
  }
  Push-Location $WorkspaceDir
  try {
    $dirty = @(& git status --porcelain | ForEach-Object { "$_" } | Where-Object { $_.Trim().Length -gt 0 })
    Write-Host 'Fetching origin/main...'
    & git fetch origin main
    if ($LASTEXITCODE -ne 0) { throw "git fetch failed (exit $LASTEXITCODE)" }
    if ($dirty.Count -gt 0) {
      Write-Host 'Local uncommitted changes detected; leaving working tree untouched. Review/commit or rollback before merging origin/main.'
    } else {
      & git merge --ff-only origin/main
      if ($LASTEXITCODE -ne 0) {
        Write-Host 'Fast-forward merge not possible (local branch diverged). Please ask your agent to review conflicts carefully.'
      } else {
        Write-Host 'Synced with origin/main.'
      }
    }
  } finally {
    Pop-Location
  }
}

if ($ReviewOnly) {
  Ensure-Tooling
  if (-not (Test-Path -LiteralPath (Join-Path $WorkspaceDir 'package.json'))) {
    throw "package.json not found in $WorkspaceDir. Run -InitWorkspace first."
  }
  Invoke-ReviewGates -WorkDir $WorkspaceDir -NoAi:$SkipAiReview
  Write-Host 'All review gates passed.'
}

if ($RollbackLast) {
  Ensure-Tooling
  if (-not (Test-Path -LiteralPath (Join-Path $WorkspaceDir '.git'))) {
    throw "Git workspace not found at $WorkspaceDir."
  }
  $needRebuild = $false
  Push-Location $WorkspaceDir
  try {
    $dirty = @(& git status --porcelain | ForEach-Object { "$_" } | Where-Object { $_.Trim().Length -gt 0 })
    if ($dirty.Count -gt 0) {
      Write-Host 'Discarding uncommitted local changes...'
      & git reset --hard HEAD
      if ($LASTEXITCODE -ne 0) { throw "git reset --hard HEAD failed (exit $LASTEXITCODE)" }
      & git clean -fd
      if ($LASTEXITCODE -ne 0) { throw "git clean -fd failed (exit $LASTEXITCODE)" }
      Write-Host 'Uncommitted changes discarded (reverted to last checkpoint).'
    } else {
      $headSha = [string]((& git rev-parse HEAD 2>$null | Select-Object -First 1))
      $originSha = [string]((& git rev-parse --verify origin/main 2>$null | Select-Object -First 1))
      $hasParent = $false
      & git rev-parse --verify HEAD~1 2>$null | Out-Null
      if ($LASTEXITCODE -eq 0) { $hasParent = $true }
      if ($originSha -and $headSha -ne $originSha -and $hasParent) {
        Write-Host 'Reverting last local checkpoint commit (HEAD~1)...'
        & git reset --hard HEAD~1
        if ($LASTEXITCODE -ne 0) { throw "git reset --hard HEAD~1 failed (exit $LASTEXITCODE)" }
        $needRebuild = $true
      } else {
        Write-Host 'Already at official origin/main; nothing to roll back.'
      }
    }
  } finally {
    Pop-Location
  }
  if ($needRebuild) {
    Invoke-BuildAndDeploy -WorkDir $WorkspaceDir -TargetDir $InstallDir -SkipLaunch:$NoLaunch -NoAi -SkipCheckpoint
  }
}

if ($Rollback) {
  if (Test-Path -LiteralPath (Join-Path $WorkspaceDir '.git')) {
    Ensure-Tooling
    Push-Location $WorkspaceDir
    try {
      Write-Host 'Fetching origin/main for full rollback...'
      & git fetch origin main
      if ($LASTEXITCODE -ne 0) { throw "git fetch failed (exit $LASTEXITCODE)" }
      & git checkout -B main origin/main
      if ($LASTEXITCODE -ne 0) { throw "git checkout -B main origin/main failed (exit $LASTEXITCODE)" }
      & git reset --hard origin/main
      if ($LASTEXITCODE -ne 0) { throw "git reset --hard origin/main failed (exit $LASTEXITCODE)" }
      & git clean -fd
      if ($LASTEXITCODE -ne 0) { throw "git clean -fd failed (exit $LASTEXITCODE)" }
    } finally {
      Pop-Location
    }
    Invoke-BuildAndDeploy -WorkDir $WorkspaceDir -TargetDir $InstallDir -SkipLaunch:$NoLaunch -NoAi -SkipCheckpoint
  } else {
    Write-Host 'No local source workspace found; reinstalling latest official release...'
    $setupScript = Join-Path $PSScriptRoot 'agent-setup.ps1'
    if (Test-Path -LiteralPath $setupScript) {
      if ($NoLaunch) {
        & powershell -NoProfile -ExecutionPolicy Bypass -File $setupScript -Install -InstallDir $InstallDir -Repo $Repo
      } else {
        & powershell -NoProfile -ExecutionPolicy Bypass -File $setupScript -Install -Launch -InstallDir $InstallDir -Repo $Repo
      }
    } else {
      throw "Neither source workspace ($WorkspaceDir) nor agent-setup.ps1 found."
    }
  }
}

if ($BuildAndDeploy) {
  Ensure-Tooling
  Invoke-BuildAndDeploy -WorkDir $WorkspaceDir -TargetDir $InstallDir -SkipLaunch:$NoLaunch -NoAi:$SkipAiReview
}

if ($ExportPatch) {
  Ensure-Tooling
  if (-not (Test-Path -LiteralPath (Join-Path $WorkspaceDir '.git'))) {
    throw "Git workspace not found at $WorkspaceDir."
  }
  $patchOut = Join-Path $env:USERPROFILE 'Desktop\lol-advisor-my-changes.patch'
  Push-Location $WorkspaceDir
  try {
    $baseRef = 'HEAD'
    & git rev-parse --verify origin/main 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { $baseRef = 'origin/main' }

    $diffLines = @(& git diff $baseRef -- . ':(exclude)package-lock.json' ':(exclude)data/patch_latest.json' | ForEach-Object { "$_" })
    $diffText = ($diffLines -join "`n")
    if ($diffText) { $diffText += "`n" }
    Write-Utf8NoBom -Path $patchOut -Text $diffText
    $untracked = @(& git ls-files --others --exclude-standard | ForEach-Object { "$_" } | Where-Object { $_.Trim().Length -gt 0 })
    Write-Host "Exported patch (vs $baseRef) -> $patchOut ($($diffLines.Count) lines)"
    if ($untracked.Count -gt 0) {
      Write-Host "Note: untracked new files were not included in git diff: $($untracked -join ', ')"
    }
  } finally {
    Pop-Location
  }
}

if ($PrintDevStatus) {
  Refresh-ProcessPath
  $hasGit = Test-CmdAvailable 'git'
  $hasNode = (Test-CmdAvailable 'node') -and (Test-CmdAvailable 'npm')
  $gitVer = ''
  $nodeVer = ''
  if ($hasGit) {
    try { $gitVer = [string]((& git --version | Select-Object -First 1)) } catch {}
  }
  if ($hasNode) {
    try { $nodeVer = [string]((& node --version | Select-Object -First 1)) } catch {}
  }

  $wsExists = Test-Path -LiteralPath $WorkspaceDir
  $isGitRepo = Test-Path -LiteralPath (Join-Path $WorkspaceDir '.git')
  $branch = ''
  $headSha = ''
  $dirtyFiles = @()
  if ($hasGit -and $isGitRepo) {
    Push-Location $WorkspaceDir
    try {
      $branch = [string]((& git rev-parse --abbrev-ref HEAD 2>$null | Select-Object -First 1))
      $headSha = [string]((& git rev-parse --short HEAD 2>$null | Select-Object -First 1))
      $dirtyFiles = @(& git status --porcelain 2>$null | ForEach-Object { "$_" } | Where-Object { $_.Trim().Length -gt 0 })
    } finally {
      Pop-Location
    }
  }

  $pbChars = 0
  if (Test-Path -LiteralPath $PlaybookPath) {
    try {
      $pbRaw = [System.IO.File]::ReadAllText($PlaybookPath, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF).Trim()
      $pbChars = $pbRaw.Length
    } catch {}
  }

  $lastReviewVerdict = ''
  $lastReviewScore = $null
  $lastReviewSummary = ''
  $lastReviewAt = ''
  $reviewReportPath = Join-Path $WorkspaceDir '.review-last.json'
  if (Test-Path -LiteralPath $reviewReportPath) {
    try {
      $revObj = [System.IO.File]::ReadAllText($reviewReportPath, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF) | ConvertFrom-Json
      if ($revObj.verdict) { $lastReviewVerdict = [string]$revObj.verdict }
      if ($null -ne $revObj.score) { $lastReviewScore = [int]$revObj.score }
      if ($revObj.summaryZh) { $lastReviewSummary = [string]$revObj.summaryZh }
      if ($revObj.reviewedAt) { $lastReviewAt = [string]$revObj.reviewedAt }
    } catch {}
  }

  $statusObj = [ordered]@{
    workspaceDir      = [string]$WorkspaceDir
    workspaceExists   = [bool]$wsExists
    isGitRepo         = [bool]$isGitRepo
    hasGit            = [bool]$hasGit
    hasNode           = [bool]$hasNode
    gitVersion        = [string]$gitVer
    nodeVersion       = [string]$nodeVer
    branch            = [string]$branch
    headSha           = [string]$headSha
    dirtyFiles        = [string[]]$dirtyFiles
    changedFileCount  = [int]$dirtyFiles.Count
    installDir        = [string]$InstallDir
    installedVersion  = [string](Get-InstalledVersion)
    playbookPath      = [string]$PlaybookPath
    playbookChars     = [int]$pbChars
    lastReviewVerdict = [string]$lastReviewVerdict
    lastReviewScore   = $lastReviewScore
    lastReviewSummary = [string]$lastReviewSummary
    lastReviewAt      = [string]$lastReviewAt
  }
  Write-Output ($statusObj | ConvertTo-Json -Depth 5)
}
