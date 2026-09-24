# scripts/start-tunnel.ps1
# Script khoi tao Cloudflare Tunnel cho buoi phong van, tu dong update config va rollback sach se

$ErrorActionPreference = "Stop"
$root = (Get-Item $PSScriptRoot).Parent.FullName
Set-Location $root

Write-Host "=========================================================" -ForegroundColor Cyan
Write-Host " 🚀 KHOI TAO PUBLIC TUNNEL CHO BUOI PHONG VAN (FULL STACK)" -ForegroundColor Cyan
Write-Host "=========================================================" -ForegroundColor Cyan

# 1. Kiem tra cloudflared
$cfCmd = Get-Command "cloudflared" -ErrorAction SilentlyContinue
if (-not $cfCmd) {
    Write-Host "[-] Khong tim thay 'cloudflared' trong PATH!" -ForegroundColor Red
    Write-Host "    Vui long cai dat: winget install Cloudflare.cloudflared" -ForegroundColor Yellow
    exit 1
}

# 2. Backup cac file cau hinh
Write-Host "`n[1/5] Sao luu cac file cau hinh..." -ForegroundColor Yellow

$feEnv = Join-Path $root "frontend\.env.local"
$feBak = Join-Path $root "frontend\.env.local.tunnel.bak"
if (Test-Path $feEnv) {
    Copy-Item $feEnv $feBak -Force
    Write-Host "  -> Backed up frontend\.env.local" -ForegroundColor Gray
}

$apiEnv = Join-Path $root "api-gateway\.env"
$apiBak = Join-Path $root "api-gateway\.env.tunnel.bak"
if (Test-Path $apiEnv) {
    Copy-Item $apiEnv $apiBak -Force
    Write-Host "  -> Backed up api-gateway\.env" -ForegroundColor Gray
}

$rootEnv = Join-Path $root ".env"
$rootBak = Join-Path $root ".env.tunnel.bak"
if (Test-Path $rootEnv) {
    Copy-Item $rootEnv $rootBak -Force
    Write-Host "  -> Backed up .env" -ForegroundColor Gray
}

# 3. Ham khoi dong tunnel va lay URL
function Start-CloudflareTunnel([int]$Port, [string]$ServiceName) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "cloudflared"
    $psi.Arguments = "tunnel --url http://localhost:$Port"
    $psi.UseShellExecute = $false
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true

    $proc = [System.Diagnostics.Process]::Start($psi)
    $url = $null
    $sw = [System.Diagnostics.Stopwatch]::StartNew()

    while (-not $proc.HasExited -and $sw.ElapsedMilliseconds -lt 30000) {
        $line = $proc.StandardError.ReadLine()
        if ($line -match "(https://[a-zA-Z0-9-]+\.trycloudflare\.com)") {
            $url = $matches[1]
            break
        }
    }

    if (-not $url) {
        try { $proc.Kill() } catch {}
        throw "Khong the lay URL tunnel cho $ServiceName (port $Port, timeout 30s)"
    }

    return [PSCustomObject]@{
        Process = $proc
        Url = $url
        Port = $Port
        ServiceName = $ServiceName
    }
}

$apiTunnel = $null
$feTunnel = $null
$minioTunnel = $null

try {
    Write-Host "`n[2/5] Dang mo tunnel cho API Gateway (Port 3001)..." -ForegroundColor Yellow
    $apiTunnel = Start-CloudflareTunnel 3001 "API Gateway"
    Write-Host "  -> API Gateway: $($apiTunnel.Url)" -ForegroundColor Green

    Write-Host "`n[3/5] Dang mo tunnel cho MinIO Storage (Port 9000)..." -ForegroundColor Yellow
    $minioTunnel = Start-CloudflareTunnel 9000 "MinIO Storage"
    $minioHost = $minioTunnel.Url -replace "^https?://", "" -replace "/$", ""
    Write-Host "  -> MinIO Upload: $($minioTunnel.Url)" -ForegroundColor Green

    Write-Host "`n[4/5] Dang mo tunnel cho Frontend (Port 3000)..." -ForegroundColor Yellow
    $feTunnel = Start-CloudflareTunnel 3000 "Frontend"
    Write-Host "  -> Frontend:    $($feTunnel.Url)" -ForegroundColor Green

    # 4. Cap nhat cau hinh
    Write-Host "`n[5/5] Cap nhat tam thoi cac bien moi truong..." -ForegroundColor Yellow

    # Frontend .env.local (cho dev mode neu chay npm run dev)
    $feContent = "NEXT_PUBLIC_API_URL=$($apiTunnel.Url)`n"
    [System.IO.File]::WriteAllText($feEnv, $feContent)
    Write-Host "  -> Da cap nhat frontend\.env.local" -ForegroundColor Gray

    # Function update env file helper
    function Update-EnvFile([string]$FilePath, [string]$feUrl, [string]$apiUrl, [string]$mHost) {
        if (-not (Test-Path $FilePath)) { return }
        $lines = Get-Content $FilePath
        $newLines = @()
        $keysUpdated = @{}

        foreach ($line in $lines) {
            if ($line -match "^CORS_ORIGINS=") {
                $newLines += "CORS_ORIGINS=http://localhost:3000,http://localhost:3001,http://frontend:3000,http://api-gateway:3001,$feUrl"
                $keysUpdated["CORS_ORIGINS"] = $true
            } elseif ($line -match "^COOKIE_SAMESITE=") {
                $newLines += "COOKIE_SAMESITE=none"
                $keysUpdated["COOKIE_SAMESITE"] = $true
            } elseif ($line -match "^#?\s*COOKIE_SECURE=") {
                $newLines += "COOKIE_SECURE=true"
                $keysUpdated["COOKIE_SECURE"] = $true
            } elseif ($line -match "^#?\s*COOKIE_DOMAIN=") {
                $newLines += "COOKIE_DOMAIN="
                $keysUpdated["COOKIE_DOMAIN"] = $true
            } elseif ($line -match "^PUBLIC_APP_URL=") {
                $newLines += "PUBLIC_APP_URL=$feUrl"
                $keysUpdated["PUBLIC_APP_URL"] = $true
            } elseif ($line -match "^NEXT_PUBLIC_API_URL=") {
                $newLines += "NEXT_PUBLIC_API_URL=$apiUrl"
                $keysUpdated["NEXT_PUBLIC_API_URL"] = $true
            } elseif ($line -match "^API_PUBLIC_URL=") {
                $newLines += "API_PUBLIC_URL=$apiUrl"
                $keysUpdated["API_PUBLIC_URL"] = $true
            } elseif ($line -match "^MINIO_PUBLIC_HOST=") {
                $newLines += "MINIO_PUBLIC_HOST=$mHost"
                $keysUpdated["MINIO_PUBLIC_HOST"] = $true
            } elseif ($line -match "^MINIO_PUBLIC_PORT=") {
                $newLines += "MINIO_PUBLIC_PORT=443"
                $keysUpdated["MINIO_PUBLIC_PORT"] = $true
            } elseif ($line -match "^MINIO_PUBLIC_USE_SSL=") {
                $newLines += "MINIO_PUBLIC_USE_SSL=true"
                $keysUpdated["MINIO_PUBLIC_USE_SSL"] = $true
            } else {
                $newLines += $line
            }
        }

        # Neu key chua co trong file goc thi bo sung them
        if (-not $keysUpdated["CORS_ORIGINS"]) { $newLines += "CORS_ORIGINS=http://localhost:3000,http://localhost:3001,http://frontend:3000,http://api-gateway:3001,$feUrl" }
        if (-not $keysUpdated["COOKIE_SAMESITE"]) { $newLines += "COOKIE_SAMESITE=none" }
        if (-not $keysUpdated["COOKIE_SECURE"]) { $newLines += "COOKIE_SECURE=true" }
        if (-not $keysUpdated["PUBLIC_APP_URL"]) { $newLines += "PUBLIC_APP_URL=$feUrl" }
        if (-not $keysUpdated["NEXT_PUBLIC_API_URL"]) { $newLines += "NEXT_PUBLIC_API_URL=$apiUrl" }
        if (-not $keysUpdated["API_PUBLIC_URL"]) { $newLines += "API_PUBLIC_URL=$apiUrl" }
        if (-not $keysUpdated["MINIO_PUBLIC_HOST"]) { $newLines += "MINIO_PUBLIC_HOST=$mHost" }
        if (-not $keysUpdated["MINIO_PUBLIC_PORT"]) { $newLines += "MINIO_PUBLIC_PORT=443" }
        if (-not $keysUpdated["MINIO_PUBLIC_USE_SSL"]) { $newLines += "MINIO_PUBLIC_USE_SSL=true" }

        [System.IO.File]::WriteAllLines($FilePath, $newLines)
    }

    Update-EnvFile $apiEnv $feTunnel.Url $apiTunnel.Url $minioHost
    Write-Host "  -> Da cap nhat api-gateway\.env (CORS + Cookie HTTPS + MinIO Presign)" -ForegroundColor Gray

    if (Test-Path $rootEnv) {
        Update-EnvFile $rootEnv $feTunnel.Url $apiTunnel.Url $minioHost
        Write-Host "  -> Da cap nhat root .env (cho Docker Compose)" -ForegroundColor Gray
    }

    # Tu dong cap nhat lai container neu dang chay
    $dockerCmd = Get-Command "docker" -ErrorAction SilentlyContinue
    if ($dockerCmd) {
        $runningContainers = docker ps --format "{{.Names}}" 2>$null
        $targetServices = @()
        if ($runningContainers -contains "interview-api-gateway") {
            $targetServices += "api-gateway"
        }
        if ($runningContainers -contains "interview-frontend") {
            $targetServices += "frontend"
        }

        if ($targetServices.Count -gt 0) {
            Write-Host "  -> Phat hien cac container dang chay ($($targetServices -join ', ')), dang ap dung config moi..." -ForegroundColor Yellow
            $composeArgs = @("compose")
            if (Test-Path "docker-compose.gpu.yml") {
                $composeArgs += @("-f", "docker-compose.yml", "-f", "docker-compose.gpu.yml")
            } else {
                $composeArgs += @("-f", "docker-compose.yml")
            }
            $composeArgs += @("up", "-d", "--no-deps", "--build") + $targetServices
            & docker $composeArgs | Out-Null
            Write-Host "  -> Da cap nhat container voi environment tunnel moi." -ForegroundColor Green
        }
    }

    Write-Host "`n==========================================================================" -ForegroundColor Green
    Write-Host " 🎉 PUBLIC LINK SAN SANG CHO BUOI PHONG VAN TRUC TUYEN!" -ForegroundColor Green
    Write-Host "==========================================================================" -ForegroundColor Green
    <#
    Write-Host " 👉 Link gui cho Ung Vien / Client:" -ForegroundColor White
    Write-Host "    $($feTunnel.Url)" -ForegroundColor Cyan -NoNewline
    Write-Host "  (Ctrl + Click de mo)" -ForegroundColor Gray
    Write-Host "`n 🔗 API Gateway URL: $($apiTunnel.Url)" -ForegroundColor Gray
    Write-Host " 📦 MinIO Upload URL: $($minioTunnel.Url)" -ForegroundColor Gray
    Write-Host "==========================================================================" -ForegroundColor Green
    Write-Host "`n 📌 LUU Y:" -ForegroundColor Yellow
    Write-Host " - Hay giu nguyen cua so nay mo trong suot buoi test."
    Write-Host " - Khi test xong, chi can nhan ENTER hoac Ctrl+C de tu dong ROLLBACK ve ban dau.`n"

    Read-Host "👉 Nhan [ENTER] de DUNG TUNNEL va KHOI PHUC (ROLLBACK) toan bo cau hinh"

    #>
    Write-Host " Link gui cho Ung Vien / Client:" -ForegroundColor White
    Write-Host "    $($feTunnel.Url)" -ForegroundColor Cyan -NoNewline
    Write-Host "  (Ctrl + Click de mo)" -ForegroundColor Gray
    Write-Host "`n API Gateway URL: $($apiTunnel.Url)" -ForegroundColor Gray
    Write-Host " MinIO Upload URL: $($minioTunnel.Url)" -ForegroundColor Gray
    Write-Host "==========================================================================" -ForegroundColor Green
    Write-Host "`n LUU Y:" -ForegroundColor Yellow
    Write-Host " - Hay giu nguyen cua so nay mo trong suot buoi test."
    Write-Host " - Khi test xong, chi can nhan ENTER hoac Ctrl+C de tu dong ROLLBACK ve ban dau.`n"
    Read-Host "Nhan [ENTER] de DUNG TUNNEL va KHOI PHUC (ROLLBACK) toan bo cau hinh"

} finally {
    Write-Host "`n---------------------------------------------------------" -ForegroundColor Yellow
    Write-Host " ⏳ Dang dung tunnel va khoi phuc (rollback) he thong..." -ForegroundColor Yellow

    if ($apiTunnel -and $apiTunnel.Process -and -not $apiTunnel.Process.HasExited) {
        try { $apiTunnel.Process.Kill() } catch {}
    }
    if ($minioTunnel -and $minioTunnel.Process -and -not $minioTunnel.Process.HasExited) {
        try { $minioTunnel.Process.Kill() } catch {}
    }
    if ($feTunnel -and $feTunnel.Process -and -not $feTunnel.Process.HasExited) {
        try { $feTunnel.Process.Kill() } catch {}
    }

    # Restore backups
    if (Test-Path $feBak) {
        Move-Item $feBak $feEnv -Force
        Write-Host "  -> Da khoi phuc frontend\.env.local" -ForegroundColor Gray
    }
    if (Test-Path $apiBak) {
        Move-Item $apiBak $apiEnv -Force
        Write-Host "  -> Da khoi phuc api-gateway\.env" -ForegroundColor Gray
    }
    if (Test-Path $rootBak) {
        Move-Item $rootBak $rootEnv -Force
        Write-Host "  -> Da khoi phuc .env" -ForegroundColor Gray
    }

    # Khoi phuc container ve config goc neu dang chay
    $dockerCmd = Get-Command "docker" -ErrorAction SilentlyContinue
    if ($dockerCmd) {
        $runningContainers = docker ps --format "{{.Names}}" 2>$null
        $targetServices = @()
        if ($runningContainers -contains "interview-api-gateway") {
            $targetServices += "api-gateway"
        }
        if ($runningContainers -contains "interview-frontend") {
            $targetServices += "frontend"
        }

        if ($targetServices.Count -gt 0) {
            Write-Host "  -> Dang khoi phuc lai cac container ($($targetServices -join ', ')) ve config local ban dau..." -ForegroundColor Gray
            $composeArgs = @("compose")
            if (Test-Path "docker-compose.gpu.yml") {
                $composeArgs += @("-f", "docker-compose.yml", "-f", "docker-compose.gpu.yml")
            } else {
                $composeArgs += @("-f", "docker-compose.yml")
            }
            $composeArgs += @("up", "-d", "--no-deps") + $targetServices
            & docker $composeArgs | Out-Null
        }
    }

    Write-Host "`n ✅ HOAN TAT ROLLBACK! He thong da tro ve trang thai local ban dau." -ForegroundColor Green
    Write-Host "---------------------------------------------------------" -ForegroundColor Yellow
}
