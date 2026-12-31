param(
  [switch]$Install,
  [switch]$Update,
  [switch]$Launch,
  [switch]$ShowWindow,
  [switch]$PrintStatus,
  [switch]$ResetSecondaryPos,

  [ValidateSet('', 'agy-cli', 'codex-cli', 'claude-cli', 'http-api')]
  [string]$Provider = '',
  [ValidateSet('', 'adaptive', 'fixed')]
  [string]$RoutingMode = '',
  [string]$Model = '',
  [ValidateSet('', 'low', 'medium', 'high')]
  [string]$Effort = '',
  [ValidateSet('', 'na', 'kr', 'euw', 'global')]
  [string]$Region = '',
  [ValidateSet('', 'secondary-auto', 'tray')]
  [string]$InGameDisplay = '',
  [ValidateSet('', 'f6-f8', 'f9-f11', 'alt-f6-f8')]
  [string]$Hotkeys = '',
  [ValidateSet('', 'on-demand', 'minimal', 'standard')]
  [string]$Proactive = '',

  [string]$VoiceEnabled = '',
  [double]$VoiceRate = -1,
  [double]$VoiceVolume = -1,
  [string]$SubtitleEnabled = '',
  [ValidateSet('', 'right-upper', 'top-center')]
  [string]$SubtitlePosition = '',

  [string]$ShowSrDraft = '',
  [string]$ShowAram = '',
  [string]$ShowArena = '',
  [string]$AutoTriggerLlm = '',
  [string]$IncludeApc = '',
  [string]$PostGame = '',
  [string]$AutoHideToTray = '',
  [string]$AlwaysOnTop = '',

  [string]$ExcludeChampions = '',
  [string]$ClearExcludedChampions = '',
  [string]$ClearHabits = '',
  [string]$TeachNote = '',
  [string]$PlaybookText = '',
  [string]$ClearPlaybook = '',
  [string]$SettingsJson = '',

  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\LoLDraftAdvisor'),
  [string]$Repo = 'susuzheng/lol-draft-advisor'
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$AppDataDir = Join-Path $env:APPDATA 'lol-bot-advisor'
$SettingsPath = Join-Path $AppDataDir 'settings.json'
$MemoryPath = Join-Path $AppDataDir 'coach_memory.json'
$PlaybookPath = Join-Path $AppDataDir 'user_playbook.md'
$MainLogPath = Join-Path $AppDataDir 'main.log'
$ExePath = Join-Path $InstallDir 'LoL Draft Advisor.exe'
$ShortcutPath = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\LoL Draft Advisor.lnk'
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Utf8NoBom {
  param([string]$Path, [string]$Text)
  $parent = Split-Path -Parent $Path
  if ($parent -and -not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  $tmp = "$Path.tmp"
  [System.IO.File]::WriteAllText($tmp, $Text, $Utf8NoBom)
  try {
    Move-Item -LiteralPath $tmp -Destination $Path -Force
  } catch {
    [System.IO.File]::WriteAllText($Path, $Text, $Utf8NoBom)
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
  }
}

function Parse-OptionalBool {
  param([string]$Raw, [string]$FlagName)
  if ([string]::IsNullOrWhiteSpace($Raw)) { return $null }
  switch ($Raw.Trim().ToLowerInvariant()) {
    'true'  { return $true }
    '1'     { return $true }
    'yes'   { return $true }
    'on'    { return $true }
    'false' { return $false }
    '0'     { return $false }
    'no'    { return $false }
    'off'   { return $false }
    default { throw "Invalid boolean for -$FlagName`: '$Raw' (use true/false)" }
  }
}

function Compare-Semver {
  param([string]$A, [string]$B)
  $cleanA = ($A -replace '^[vV]', '') -split '[-+]' | Select-Object -First 1
  $cleanB = ($B -replace '^[vV]', '') -split '[-+]' | Select-Object -First 1
  $pa = $cleanA.Split('.') | ForEach-Object { [int]($_.Trim()) }
  $pb = $cleanB.Split('.') | ForEach-Object { [int]($_.Trim()) }
  for ($i = 0; $i -lt 3; $i++) {
    $va = if ($i -lt $pa.Count) { $pa[$i] } else { 0 }
    $vb = if ($i -lt $pb.Count) { $pb[$i] } else { 0 }
    if ($va -lt $vb) { return -1 }
    if ($va -gt $vb) { return 1 }
  }
  return 0
}

function Refresh-ProcessPath {
  $m = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $u = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:PATH = (@($env:PATH, $m, $u) | Where-Object { $_ }) -join ';'
}

function Find-FirstExisting {
  param([string[]]$Candidates)
  foreach ($c in $Candidates) {
    if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) {
      return $c
    }
  }
  return ''
}

function Detect-Clis {
  Refresh-ProcessPath
  $codex = Find-FirstExisting @(
    (Join-Path $env:LOCALAPPDATA 'Programs\OpenAI\Codex\bin\codex.exe'),
    (Join-Path $env:USERPROFILE '.local\bin\codex.exe'),
    (Join-Path $env:APPDATA 'npm\codex.cmd'),
    (Join-Path $env:APPDATA 'npm\codex.exe')
  )
  if (-not $codex) {
    $cmd = Get-Command codex -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { $codex = $cmd.Source }
  }

  $claude = Find-FirstExisting @(
    (Join-Path $env:USERPROFILE '.local\bin\claude.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\claude\claude.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\claude-code\claude.exe'),
    (Join-Path $env:LOCALAPPDATA 'claude\claude.exe'),
    (Join-Path $env:APPDATA 'npm\claude.cmd'),
    (Join-Path $env:APPDATA 'npm\claude.exe')
  )
  if (-not $claude) {
    $cmd = Get-Command claude -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { $claude = $cmd.Source }
  }

  $agy = Find-FirstExisting @(
    (Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'),
    (Join-Path $env:LOCALAPPDATA 'agy\bin\agy.cmd'),
    (Join-Path $env:USERPROFILE '.local\bin\agy.exe'),
    (Join-Path $env:USERPROFILE '.local\bin\agy.cmd')
  )
  if (-not $agy) {
    $cmd = Get-Command agy -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { $agy = $cmd.Source }
  }

  return [ordered]@{
    codex  = $codex
    claude = $claude
    agy    = $agy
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

function Get-LatestRelease {
  param([string]$TargetRepo)
  $uri = "https://api.github.com/repos/$TargetRepo/releases/latest"
  $headers = @{
    Accept       = 'application/vnd.github+json'
    'User-Agent' = 'LoL-Draft-Advisor-AgentSetup/1.0'
  }
  return Invoke-RestMethod -Uri $uri -Headers $headers -TimeoutSec 15 -ErrorAction Stop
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

function Load-SettingsHashtable {
  $map = [ordered]@{}
  if (Test-Path -LiteralPath $SettingsPath) {
    $raw = [System.IO.File]::ReadAllText($SettingsPath, [System.Text.Encoding]::UTF8)
    $raw = $raw.TrimStart([char]0xFEFF)
    if (-not [string]::IsNullOrWhiteSpace($raw)) {
      $obj = $raw | ConvertFrom-Json
      foreach ($prop in $obj.PSObject.Properties) {
        $map[$prop.Name] = $prop.Value
      }
    }
  }
  return $map
}

function Resolve-ChampionIds {
  param([string]$NamesCsv)
  $patchCandidates = @(
    (Join-Path $InstallDir 'resources\data\patch_latest.json'),
    (Join-Path $PSScriptRoot '..\data\patch_latest.json')
  )
  $patchFile = Find-FirstExisting $patchCandidates
  $champions = $null
  if ($patchFile) {
    $patchObj = [System.IO.File]::ReadAllText($patchFile, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF) | ConvertFrom-Json
    $champions = $patchObj.champions
  }

  $ids = New-Object System.Collections.Generic.List[int]
  $unresolved = New-Object System.Collections.Generic.List[string]
  foreach ($token in ($NamesCsv -split '[,，]' | ForEach-Object { $_.Trim() } | Where-Object { $_ })) {
    if ($token -match '^\d+$') {
      $idNum = [int]$token
      if ($idNum -gt 0 -and -not $ids.Contains($idNum)) { $ids.Add($idNum) }
      continue
    }
    $foundId = 0
    if ($champions) {
      $norm = $token.ToLowerInvariant()
      foreach ($prop in $champions.PSObject.Properties) {
        $c = $prop.Value
        $zh = if ($c.zhName) { [string]$c.zhName } else { '' }
        $en = if ($c.enName) { [string]$c.enName } else { '' }
        $key = if ($c.key) { [string]$c.key } else { '' }
        $aliases = @()
        if ($c.aliases) { $aliases = @($c.aliases | ForEach-Object { ([string]$_).ToLowerInvariant() }) }
        if ($zh.ToLowerInvariant() -eq $norm -or $en.ToLowerInvariant() -eq $norm -or $key.ToLowerInvariant() -eq $norm -or $aliases -contains $norm) {
          $foundId = [int]$c.id
          break
        }
      }
    }
    if ($foundId -gt 0) {
      if (-not $ids.Contains($foundId)) { $ids.Add($foundId) }
    } else {
      $unresolved.Add($token)
    }
  }
  if ($unresolved.Count -gt 0) {
    throw "Could not resolve champion names: $($unresolved -join ', ')"
  }
  return @($ids)
}

$didInstallOrUpdate = $false
if ($Install -or $Update) {
  $release = Get-LatestRelease -TargetRepo $Repo
  $latestTag = [string]$release.tag_name
  $latestVer = $latestTag -replace '^[vV]', ''
  $curVer = Get-InstalledVersion

  $needDownload = $Install.IsPresent -or (-not $curVer) -or ((Compare-Semver $curVer $latestVer) -lt 0)
  if ($needDownload) {
    $zipAsset = @($release.assets) | Where-Object { $_.name -match '\.zip$' } | Select-Object -First 1
    $exeAsset = @($release.assets) | Where-Object { $_.name -match '\.exe$' } | Select-Object -First 1

    Stop-RunningAdvisor

    if ($zipAsset) {
      $tmpZip = Join-Path $env:TEMP ("LoL-Draft-Advisor-$latestVer-" + [guid]::NewGuid().ToString('N') + '.zip')
      $tmpExtract = Join-Path $env:TEMP ("LoL-Draft-Advisor-ext-" + [guid]::NewGuid().ToString('N'))
      try {
        Write-Host "Downloading $($zipAsset.name)..."
        Invoke-WebRequest -Uri $zipAsset.browser_download_url -OutFile $tmpZip -UseBasicParsing -ErrorAction Stop
        New-Item -ItemType Directory -Force -Path $tmpExtract | Out-Null
        Expand-Archive -LiteralPath $tmpZip -DestinationPath $tmpExtract -Force

        $srcDir = $tmpExtract
        if (-not (Test-Path -LiteralPath (Join-Path $srcDir 'LoL Draft Advisor.exe'))) {
          $nested = Get-ChildItem -LiteralPath $tmpExtract -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'LoL Draft Advisor.exe') } | Select-Object -First 1
          if ($nested) { $srcDir = $nested.FullName }
        }
        if (-not (Test-Path -LiteralPath (Join-Path $srcDir 'LoL Draft Advisor.exe'))) {
          throw 'Downloaded portable archive does not contain LoL Draft Advisor.exe'
        }

        $icoPath = Join-Path $InstallDir 'app.ico'
        $icoBackup = if (Test-Path -LiteralPath $icoPath) { [System.IO.File]::ReadAllBytes($icoPath) } else { $null }
        New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
        robocopy $srcDir $InstallDir /MIR /XF app.ico /NFL /NDL /NJH /NJS /NC /NS | Out-Null
        if ($LASTEXITCODE -ge 8) {
          throw "robocopy failed with exit code $LASTEXITCODE"
        }
        if ($null -ne $icoBackup) {
          [System.IO.File]::WriteAllBytes($icoPath, $icoBackup)
        } else {
          $resIcon = Join-Path $InstallDir 'resources\icon.ico'
          if (Test-Path -LiteralPath $resIcon) {
            Copy-Item -LiteralPath $resIcon -Destination $icoPath -Force
          }
        }
        Ensure-StartMenuShortcut -TargetExe $ExePath -WorkDir $InstallDir -IconPath $icoPath
        $didInstallOrUpdate = $true
        Write-Host "Installed LoL Draft Advisor v$latestVer -> $InstallDir"
      } finally {
        if (Test-Path -LiteralPath $tmpZip) { Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $tmpExtract) { Remove-Item -LiteralPath $tmpExtract -Recurse -Force -ErrorAction SilentlyContinue }
      }
    } elseif ($exeAsset) {
      $tmpExe = Join-Path $env:TEMP ("LoL-Draft-Advisor-Setup-$latestVer-" + [guid]::NewGuid().ToString('N') + '.exe')
      try {
        Write-Host "Downloading $($exeAsset.name)..."
        Invoke-WebRequest -Uri $exeAsset.browser_download_url -OutFile $tmpExe -UseBasicParsing -ErrorAction Stop
        $proc = Start-Process -FilePath $tmpExe -ArgumentList '/S' -Wait -PassThru
        if ($proc.ExitCode -ne 0) {
          throw "NSIS silent install failed with exit code $($proc.ExitCode)"
        }
        $didInstallOrUpdate = $true
      } finally {
        if (Test-Path -LiteralPath $tmpExe) { Remove-Item -LiteralPath $tmpExe -Force -ErrorAction SilentlyContinue }
      }
    } else {
      throw "No Windows .zip or .exe asset found on release $latestTag"
    }
  } else {
    Write-Host "Already up to date: v$curVer"
  }
}

$clis = Detect-Clis
$settingsChanged = $false
$settings = Load-SettingsHashtable

$shouldAutoSelectProvider = ($Install.IsPresent -and -not $Provider -and (-not $settings.Contains('provider')))
if ($Provider) {
  $settings['provider'] = $Provider
  $settings['onboardingCompleted'] = $true
  if ($Provider -eq 'codex-cli' -and $clis.codex) { $settings['codexPath'] = $clis.codex }
  if ($Provider -eq 'claude-cli' -and $clis.claude) { $settings['claudePath'] = $clis.claude }
  if ($Provider -eq 'agy-cli' -and $clis.agy) { $settings['agyPath'] = $clis.agy }
  $settingsChanged = $true
} elseif ($shouldAutoSelectProvider) {
  if ($clis.codex) {
    $settings['provider'] = 'codex-cli'
    $settings['codexPath'] = $clis.codex
    $settings['onboardingCompleted'] = $true
    $settingsChanged = $true
  } elseif ($clis.claude) {
    $settings['provider'] = 'claude-cli'
    $settings['claudePath'] = $clis.claude
    $settings['onboardingCompleted'] = $true
    $settingsChanged = $true
  } elseif ($clis.agy) {
    $settings['provider'] = 'agy-cli'
    $settings['agyPath'] = $clis.agy
    $settings['onboardingCompleted'] = $true
    $settingsChanged = $true
  }
}

$activeProvider = if ($settings.Contains('provider')) { [string]$settings['provider'] } else { 'agy-cli' }
if ($RoutingMode) {
  switch ($activeProvider) {
    'codex-cli'  { $settings['codexRoutingMode'] = $RoutingMode }
    'claude-cli' { $settings['claudeRoutingMode'] = $RoutingMode }
    'agy-cli'    { $settings['agyRoutingMode'] = $RoutingMode }
  }
  $settingsChanged = $true
}
if ($Model) {
  switch ($activeProvider) {
    'codex-cli'  { $settings['codexModel'] = $Model }
    'claude-cli' { $settings['claudeModel'] = $Model }
    'agy-cli'    { $settings['agyModel'] = $Model }
    'http-api'   { $settings['httpModel'] = $Model }
  }
  $settingsChanged = $true
}
if ($Effort) {
  switch ($activeProvider) {
    'codex-cli'  { $settings['codexEffort'] = $Effort }
    'claude-cli' { $settings['claudeEffort'] = $Effort }
    'agy-cli'    { $settings['agyEffort'] = $Effort }
  }
  $settingsChanged = $true
}

if ($Region) { $settings['patchRegion'] = $Region; $settingsChanged = $true }
if ($InGameDisplay) { $settings['coachInGameDisplay'] = $InGameDisplay; $settingsChanged = $true }
if ($Hotkeys) { $settings['coachHotkeyPreset'] = $Hotkeys; $settingsChanged = $true }
if ($Proactive) { $settings['coachProactiveLevel'] = $Proactive; $settingsChanged = $true }
if ($SubtitlePosition) { $settings['coachSubtitlePosition'] = $SubtitlePosition; $settingsChanged = $true }
if ($ResetSecondaryPos) { $settings['coachSecondaryPos'] = $null; $settingsChanged = $true }

if ($VoiceRate -ge 0) {
  $settings['coachVoiceRate'] = [math]::Round([math]::Max(0.9, [math]::Min(1.35, $VoiceRate)), 2)
  $settingsChanged = $true
}
if ($VoiceVolume -ge 0) {
  $settings['coachVoiceVolume'] = [math]::Round([math]::Max(0.1, [math]::Min(1.0, $VoiceVolume)), 2)
  $settingsChanged = $true
}

$boolMappings = @(
  @{ Raw = $VoiceEnabled;   Flag = 'VoiceEnabled';   Key = 'coachVoiceEnabled' },
  @{ Raw = $SubtitleEnabled; Flag = 'SubtitleEnabled'; Key = 'coachSubtitleEnabled' },
  @{ Raw = $ShowSrDraft;    Flag = 'ShowSrDraft';    Key = 'autoShowSrDraft' },
  @{ Raw = $ShowAram;       Flag = 'ShowAram';       Key = 'autoShowAram' },
  @{ Raw = $ShowArena;      Flag = 'ShowArena';      Key = 'autoShowArena' },
  @{ Raw = $AutoTriggerLlm; Flag = 'AutoTriggerLlm'; Key = 'autoTriggerLlm' },
  @{ Raw = $IncludeApc;     Flag = 'IncludeApc';     Key = 'includeApc' },
  @{ Raw = $PostGame;       Flag = 'PostGame';       Key = 'coachPostGameEnabled' },
  @{ Raw = $AutoHideToTray; Flag = 'AutoHideToTray'; Key = 'autoHideToTray' },
  @{ Raw = $AlwaysOnTop;    Flag = 'AlwaysOnTop';    Key = 'alwaysOnTop' }
)
foreach ($bm in $boolMappings) {
  $val = Parse-OptionalBool -Raw $bm.Raw -FlagName $bm.Flag
  if ($null -ne $val) {
    $settings[$bm.Key] = $val
    $settingsChanged = $true
  }
}

$clearExclVal = Parse-OptionalBool -Raw $ClearExcludedChampions -FlagName 'ClearExcludedChampions'
if ($clearExclVal -eq $true) {
  $settings['excludedChampIds'] = @()
  $settingsChanged = $true
}
if ($ExcludeChampions) {
  $settings['excludedChampIds'] = @(Resolve-ChampionIds -NamesCsv $ExcludeChampions)
  $settingsChanged = $true
}

if ($SettingsJson) {
  $patchObj = $SettingsJson | ConvertFrom-Json
  foreach ($prop in $patchObj.PSObject.Properties) {
    $settings[$prop.Name] = $prop.Value
  }
  $settingsChanged = $true
}

if ($settingsChanged) {
  $jsonOut = $settings | ConvertTo-Json -Depth 6
  Write-Utf8NoBom -Path $SettingsPath -Text $jsonOut
}

$clearHabitsVal = Parse-OptionalBool -Raw $ClearHabits -FlagName 'ClearHabits'
if ($clearHabitsVal -eq $true) {
  Write-Utf8NoBom -Path $MemoryPath -Text '{"habits":[]}'
}

$clearPlaybookVal = Parse-OptionalBool -Raw $ClearPlaybook -FlagName 'ClearPlaybook'
if ($clearPlaybookVal -eq $true) {
  Write-Utf8NoBom -Path $PlaybookPath -Text ''
}
if ($PlaybookText) {
  $normalizedPb = ($PlaybookText -replace "`r`n", "`n" -replace "`r", "`n").TrimStart([char]0xFEFF).Trim()
  if ($normalizedPb) {
    $normalizedPb = "$normalizedPb`n"
  }
  Write-Utf8NoBom -Path $PlaybookPath -Text $normalizedPb
}
if ($TeachNote) {
  $cleanNote = ($TeachNote -replace "`r`n|`r|`n", ' ').TrimStart([char]0xFEFF).Trim()
  if ($cleanNote) {
    $bullet = if ($cleanNote -match '^[-*]\s+') { $cleanNote } else { "- $cleanNote" }
    $existingLines = @()
    if (Test-Path -LiteralPath $PlaybookPath) {
      $existingRaw = [System.IO.File]::ReadAllText($PlaybookPath, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF)
      $existingLines = @(($existingRaw -split "`r?`n") | ForEach-Object { "$_".TrimEnd() } | Where-Object { $_.Trim().Length -gt 0 })
    }
    $normTarget = ($bullet -replace '^[-*]\s+', '').Trim().ToLowerInvariant()
    $alreadyHas = $false
    foreach ($line in $existingLines) {
      $normLine = ($line -replace '^[-*]\s+', '').Trim().ToLowerInvariant()
      if ($normLine -eq $normTarget) {
        $alreadyHas = $true
        break
      }
    }
    if (-not $alreadyHas) {
      $updatedLines = @($existingLines) + @($bullet)
      Write-Utf8NoBom -Path $PlaybookPath -Text (($updatedLines -join "`n") + "`n")
    }
  }
}

if ($Launch -or $ShowWindow) {
  if (-not (Test-Path -LiteralPath $ExePath)) {
    throw "LoL Draft Advisor.exe not found at $ExePath (run with -Install first)"
  }
  if ($ShowWindow) {
    Start-Process -FilePath $ExePath | Out-Null
  } else {
    Start-Process -FilePath $ExePath -ArgumentList '--background' | Out-Null
  }
  Start-Sleep -Milliseconds 1200
}

if ($PrintStatus) {
  $installed = Test-Path -LiteralPath $ExePath
  $installedVer = Get-InstalledVersion
  $latestVer = ''
  $hasUpdate = $false
  try {
    $rel = Get-LatestRelease -TargetRepo $Repo
    $latestVer = ([string]$rel.tag_name) -replace '^[vV]', ''
    if ($installedVer -and $latestVer) {
      $hasUpdate = (Compare-Semver $installedVer $latestVer) -lt 0
    }
  } catch {}

  $running = (@(Get-Process -Name 'LoL Draft Advisor' -ErrorAction SilentlyContinue).Count -gt 0)
  $habitsCount = 0
  if (Test-Path -LiteralPath $MemoryPath) {
    try {
      $memObj = [System.IO.File]::ReadAllText($MemoryPath, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF) | ConvertFrom-Json
      if ($memObj.habits) { $habitsCount = @($memObj.habits).Count }
    } catch {}
  }
  $recentLog = @()
  if (Test-Path -LiteralPath $MainLogPath) {
    $recentLog = @(Get-Content -LiteralPath $MainLogPath -Tail 8 -Encoding UTF8 -ErrorAction SilentlyContinue | ForEach-Object { "$_" })
  }

  $playbookContent = ''
  if (Test-Path -LiteralPath $PlaybookPath) {
    try {
      $playbookContent = [string]([System.IO.File]::ReadAllText($PlaybookPath, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF).Trim())
    } catch {}
  }

  $statusObj = [ordered]@{
    installed            = [bool]$installed
    installPath          = [string]$ExePath
    installedVersion     = [string]$installedVer
    latestReleaseVersion = [string]$latestVer
    hasUpdate            = [bool]$hasUpdate
    running              = [bool]$running
    detectedClis         = [ordered]@{
      codex  = [string]$clis.codex
      claude = [string]$clis.claude
      agy    = [string]$clis.agy
    }
    settingsPath         = [string]$SettingsPath
    settings             = (Load-SettingsHashtable)
    playbookPath         = [string]$PlaybookPath
    playbookText         = [string]$playbookContent
    habitsCount          = [int]$habitsCount
    recentLogLines       = [string[]]$recentLog
  }
  Write-Output ($statusObj | ConvertTo-Json -Depth 6)
}
