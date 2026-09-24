# scripts/rollback-tunnel.ps1
# Script khoi phuc khan cap ve cau hinh local ban dau neu cua so start bi dong dot ngot

$root = (Get-Item $PSScriptRoot).Parent.FullName
Set-Location $root

Write-Host "=========================================================" -ForegroundColor Yellow
Write-Host " 🔄 DANG KHOI PHUC (ROLLBACK) VE CAU HINH BAN DAU " -ForegroundColor Yellow
Write-Host "=========================================================" -ForegroundColor Yellow

# 1. Dung cac process cloudflared con sot lai
$cfProcs = Get-Process "cloudflared" -ErrorAction SilentlyContinue
if ($cfProcs) {
    Write-Host "[1/3] Dang tat cac process cloudflared..." -ForegroundColor Yellow
    $cfProcs | ForEach-Object {
        try { Stop-Process -Id $_.Id -Force } catch {}
    }
    Write-Host "  -> Da tat $($cfProcs.Count) process cloudflared." -ForegroundColor Gray
} else {
    Write-Host "[1/3] Khong co process cloudflared nao dang chay." -ForegroundColor Gray
}

# 2. Khoi phuc cac file cau hinh tu file .bak
Write-Host "`n[2/3] Dang khoi phuc cac file cau hinh tu backup..." -ForegroundColor Yellow

$feEnv = Join-Path $root "frontend\.env.local"
$feBak = Join-Path $root "frontend\.env.local.tunnel.bak"
if (Test-Path $feBak) {
    Move-Item $feBak $feEnv -Force
    Write-Host "  -> Da khoi phuc frontend\.env.local" -ForegroundColor Green
} else {
    Write-Host "  -> Khong co backup cho frontend\.env.local (bo qua)" -ForegroundColor Gray
}

$apiEnv = Join-Path $root "api-gateway\.env"
$apiBak = Join-Path $root "api-gateway\.env.tunnel.bak"
if (Test-Path $apiBak) {
    Move-Item $apiBak $apiEnv -Force
    Write-Host "  -> Da khoi phuc api-gateway\.env" -ForegroundColor Green
} else {
    Write-Host "  -> Khong co backup cho api-gateway\.env (bo qua)" -ForegroundColor Gray
}

$rootEnv = Join-Path $root ".env"
$rootBak = Join-Path $root ".env.tunnel.bak"
if (Test-Path $rootBak) {
    Move-Item $rootBak $rootEnv -Force
    Write-Host "  -> Da khoi phuc .env" -ForegroundColor Green
} else {
    Write-Host "  -> Khong co backup cho .env (bo qua)" -ForegroundColor Gray
}

# 3. Khoi phuc cac docker container ve cau hinh local neu dang chay
Write-Host "`n[3/3] Kiem tra va khoi phuc Docker containers..." -ForegroundColor Yellow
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
        Write-Host "  -> Dang ap dung lai config local cho containers: $($targetServices -join ', ')..." -ForegroundColor Yellow
        $composeArgs = @("compose")
        if (Test-Path "docker-compose.gpu.yml") {
            $composeArgs += @("-f", "docker-compose.yml", "-f", "docker-compose.gpu.yml")
        } else {
            $composeArgs += @("-f", "docker-compose.yml")
        }
        $composeArgs += @("up", "-d", "--no-deps") + $targetServices
        & docker $composeArgs | Out-Null
        Write-Host "  -> Da cap nhat lai cac container ve local thanh cong." -ForegroundColor Green
    } else {
        Write-Host "  -> Khong co container nao dang chay can cap nhat." -ForegroundColor Gray
    }
}

Write-Host "`n=========================================================" -ForegroundColor Green
Write-Host " ✅ HOAN TAT ROLLBACK VE TRANG THAI LOCAL BAN DAU!" -ForegroundColor Green
Write-Host "=========================================================" -ForegroundColor Green
