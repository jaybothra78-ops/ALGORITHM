param(
    [string]$AppDir = $PSScriptRoot,
    [switch]$DryRunLocalOnly
)

$ErrorActionPreference = 'Continue'
if ([string]::IsNullOrWhiteSpace($AppDir)) {
    $AppDir = (Get-Location).Path
}
Set-Location -LiteralPath $AppDir

function Say([string]$Msg, [string]$Color = 'White') {
    Write-Host $Msg -ForegroundColor $Color
    try { [Console]::Out.Flush() } catch {}
}

Say "=====================================================================" "Cyan"
Say "  STRATLAB Mobile HTTPS & Wi-Fi Launcher (Android & iOS)" "Cyan"
Say "=====================================================================" "Cyan"
Say ""

# 1. Locate Python executable
$pyCandidates = @(
    (Join-Path $AppDir ".venv\Scripts\python.exe"),
    "C:\Users\jaybo\AppData\Local\Python\pythoncore-3.14-64\python.exe",
    "python"
)
$pyCmd = $null
foreach ($cand in $pyCandidates) {
    if ($cand -eq "python") {
        $cmdObj = Get-Command python -ErrorAction SilentlyContinue
        if ($cmdObj) { $pyCmd = $cmdObj.Source; break }
    } elseif (Test-Path -LiteralPath $cand) {
        $pyCmd = $cand
        break
    }
}
if (-not $pyCmd) {
    Write-Host "[ERROR] Python executable not found." -ForegroundColor Red
    exit 1
}

# 2. Locate cloudflared.exe (or install via winget)
$cfCandidates = @(
    "C:\Program Files (x86)\cloudflared\cloudflared.exe",
    "C:\Program Files\cloudflared\cloudflared.exe",
    (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\cloudflared.exe")
)
$cfCmd = $null
$cfWhere = Get-Command cloudflared -ErrorAction SilentlyContinue
if ($cfWhere) { $cfCmd = $cfWhere.Source }
if (-not $cfCmd) {
    foreach ($c in $cfCandidates) {
        if (Test-Path -LiteralPath $c) { $cfCmd = $c; break }
    }
}
if (-not $cfCmd -and -not $DryRunLocalOnly) {
    Write-Host "[INFO] Installing cloudflared via winget..." -ForegroundColor Yellow
    & winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
    $cfWhere = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cfWhere) { $cfCmd = $cfWhere.Source }
    if (-not $cfCmd) {
        foreach ($c in $cfCandidates) {
            if (Test-Path -LiteralPath $c) { $cfCmd = $c; break }
        }
    }
}
if (-not $cfCmd -and -not $DryRunLocalOnly) {
    Write-Host "[ERROR] cloudflared.exe not found. Run: winget install --id Cloudflare.cloudflared -e" -ForegroundColor Red
    exit 1
}

function Test-Health([int]$Port) {
    try {
        $resp = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2 -ErrorAction Stop
        return ($resp.StatusCode -eq 200)
    } catch {
        return $false
    }
}

# 3. Check if STRATLAB backend is already healthy, otherwise start it cleanly
$targetPort = $null
foreach ($p in (@(8000..8020) + @(8080, 8500))) {
    if (Test-Health -Port $p) {
        $targetPort = $p
        break
    }
}

$backendProc = $null
if (-not $targetPort) {
    $resolved = & $pyCmd -c "from core.config import resolve_local_port; print(resolve_local_port(8000))" 2>$null
    if ($resolved -match '^\d+$') {
        $targetPort = [int]$resolved
    } else {
        $targetPort = 8000
    }
    Write-Host "[INFO] Starting STRATLAB backend on port $targetPort..." -ForegroundColor Yellow
    $env:PORT = "$targetPort"
    $backendProc = Start-Process -FilePath $pyCmd -ArgumentList "main.py" -WorkingDirectory $AppDir -WindowStyle Minimized -PassThru

    $ready = $false
    for ($i = 0; $i -lt 50; $i++) {
        Start-Sleep -Milliseconds 500
        if (Test-Health -Port $targetPort) {
            $ready = $true
            break
        }
        if ($backendProc.HasExited) {
            Write-Host "[ERROR] Backend exited early with code $($backendProc.ExitCode)." -ForegroundColor Red
            exit 1
        }
    }
    if (-not $ready) {
        Write-Host "[ERROR] Backend did not respond on http://127.0.0.1:$targetPort/health." -ForegroundColor Red
        exit 1
    }
    Write-Host "[OK] Backend is live on http://127.0.0.1:$targetPort" -ForegroundColor Green
} else {
    Write-Host "[OK] Detected running STRATLAB backend on port $targetPort" -ForegroundColor Green
}

# 4. Show Same-Wi-Fi LAN URL
$lanIp = ""
try {
    $lanIp = (& $pyCmd -c "from main import _get_lan_ipv4_addresses; ips=_get_lan_ipv4_addresses(); print(ips[0] if ips else '')" 2>$null).Trim()
    if ($lanIp) {
        Write-Host "  Same Wi-Fi iPhone/Android URL : http://${lanIp}:${targetPort}" -ForegroundColor White
    }
} catch {}

if ($DryRunLocalOnly) {
    Write-Host "[DRY-RUN OK] Local backend health & LAN detection verified." -ForegroundColor Green
    if ($backendProc -and -not $backendProc.HasExited) {
        try { Stop-Process -Id $backendProc.Id -Force -ErrorAction SilentlyContinue } catch {}
    }
    exit 0
}

Write-Host ""
Write-Host "  Starting Cloudflare HTTPS tunnel (please wait ~5-15 seconds for URL)..." -ForegroundColor Cyan
Write-Host "  Keep this window open while using the app on your phone." -ForegroundColor DarkGray
Write-Host ""

$cfLog = Join-Path $env:TEMP ("stratlab_cf_" + [guid]::NewGuid().ToString("N").Substring(0, 8) + ".log")
$cfOut = Join-Path $env:TEMP ("stratlab_cf_out_" + [guid]::NewGuid().ToString("N").Substring(0, 8) + ".log")
$cfProc = $null

function Read-TextShared([string]$FilePath) {
    try {
        if (-not (Test-Path -LiteralPath $FilePath)) { return "" }
        $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        try {
            $sr = New-Object System.IO.StreamReader($fs)
            return $sr.ReadToEnd()
        } finally {
            $fs.Dispose()
        }
    } catch {
        return ""
    }
}

try {
    $cfArgs = @("tunnel", "--url", "http://127.0.0.1:$targetPort", "--logfile", $cfLog)
    $cfProc = Start-Process -FilePath $cfCmd -ArgumentList $cfArgs -RedirectStandardError $cfOut -WindowStyle Hidden -PassThru

    $tunnelUrl = $null
    $announced = $false
    $warnedSlow = $false
    $edgeVerified = $false
    $startWait = Get-Date

    while (-not $cfProc.HasExited) {
        Start-Sleep -Milliseconds 600

        if (-not $tunnelUrl) {
            foreach ($path in @($cfLog, $cfOut)) {
                $raw = Read-TextShared -FilePath $path
                if (-not [string]::IsNullOrEmpty($raw)) {
                    $m = [regex]::Match($raw, 'https://[a-zA-Z0-9-]+\.trycloudflare\.com')
                    if ($m.Success) {
                        $tunnelUrl = $m.Value
                        break
                    }
                }
            }
            if ($tunnelUrl) {
                try { Set-Clipboard -Value $tunnelUrl } catch {}
                Say "  [TUNNEL CREATED] $tunnelUrl" "Yellow"
                Say "  Verifying public reachability & SSL..." "Cyan"
            } elseif (((Get-Date) - $startWait).TotalSeconds -ge 20 -and -not $warnedSlow) {
                $warnedSlow = $true
                Say "[WARN] Cloudflare has not printed a URL yet. Recent cloudflared log:" "Yellow"
                foreach ($path in @($cfLog, $cfOut)) {
                    $tailRaw = Read-TextShared -FilePath $path
                    if (-not [string]::IsNullOrEmpty($tailRaw)) {
                        ($tailRaw -split "`r?`n" | Select-Object -Last 15) | ForEach-Object { Say "  $_" "Gray" }
                    }
                }
            }
        }

        if ($tunnelUrl -and -not $announced) {
            try {
                $chk = Invoke-WebRequest -UseBasicParsing -Uri "$tunnelUrl/health" -TimeoutSec 3 -ErrorAction Stop
                if ($chk.StatusCode -eq 200) {
                    $edgeVerified = $true
                }
            } catch {}

            if ($edgeVerified -or (((Get-Date) - $startWait).TotalSeconds -ge 25)) {
                $announced = $true
                Say ""
                Say "=====================================================================" "Green"
                if ($edgeVerified) {
                    Say "  LIVE & VERIFIED MOBILE URL (copied to clipboard!):" "Green"
                } else {
                    Say "  LIVE MOBILE URL (copied to clipboard! Wait ~10s if iPhone is slow):" "Yellow"
                }
                Say "  $tunnelUrl" "Yellow"
                Say ""
                if ($lanIp) {
                    Say "  Or Same-Wi-Fi URL (no internet needed): http://${lanIp}:${targetPort}" "White"
                }
                Say "  Open the link in Safari (iPhone) or Chrome (Android)." "White"
                Say "  If Jio/Airtel 4G/5G shows 'Server cannot be found', enable 1.1.1.1 DNS" "Gray"
                Say "  on your phone or use the Same-Wi-Fi URL above." "Gray"
                Say "=====================================================================" "Green"
                Say ""
            }
        }
    }

    if ($cfProc.HasExited) {
        Write-Host "[WARN] Cloudflare tunnel exited (code $($cfProc.ExitCode)). Recent log:" -ForegroundColor Red
        foreach ($path in @($cfLog, $cfOut)) {
            if (Test-Path -LiteralPath $path) {
                Get-Content -LiteralPath $path -Tail 20 -ErrorAction SilentlyContinue | Write-Host
            }
        }
    }
} finally {
    if ($cfProc -and -not $cfProc.HasExited) {
        try { Stop-Process -Id $cfProc.Id -Force -ErrorAction SilentlyContinue } catch {}
    }
    if ($backendProc -and -not $backendProc.HasExited) {
        Write-Host "[INFO] Stopping STRATLAB backend started by this session..." -ForegroundColor Yellow
        try { Stop-Process -Id $backendProc.Id -Force -ErrorAction SilentlyContinue } catch {}
    }
    Remove-Item -LiteralPath $cfLog, $cfOut -Force -ErrorAction SilentlyContinue
}
