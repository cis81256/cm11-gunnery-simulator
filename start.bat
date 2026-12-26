@echo off
cd /d "%~dp0"
title CM11 Tank Gunnery Simulator Server

set PORT=8000
set URL=http://localhost:%PORT%/index.html

echo ========================================================
echo   CM11 Tank Gunnery 3D Simulator Starting...
echo   Working Dir: %CD%
echo ========================================================
echo.
echo [1/2] Opening Browser (%URL%)...
start "" "%URL%"

echo [2/2] Starting Local HTTP Server on Port %PORT%...
echo       (Keep this window open while playing)
echo.

where python >nul 2>nul
if %errorlevel% equ 0 (
    python -m http.server %PORT%
) else (
    powershell -NoProfile -ExecutionPolicy Bypass -Command "$listener = New-Object System.Net.HttpListener; $listener.Prefixes.Add('http://localhost:%PORT%/'); $listener.Start(); Write-Host 'PowerShell Server Running on %URL%'; while ($listener.IsListening) { $ctx = $listener.GetContext(); $reqPath = $ctx.Request.Url.LocalPath.TrimStart('/'); if ([string]::IsNullOrEmpty($reqPath)) { $reqPath = 'index.html' }; $filePath = Join-Path (Get-Location) $reqPath; if (Test-Path $filePath -PathType Leaf) { $ext = [System.IO.Path]::GetExtension($filePath).ToLower(); $mime = switch ($ext) { '.html' {'text/html; charset=utf-8'} '.js' {'application/javascript; charset=utf-8'} '.css' {'text/css; charset=utf-8'} default {'application/octet-stream'} }; $ctx.Response.ContentType = $mime; $bytes = [System.IO.File]::ReadAllBytes($filePath); $ctx.Response.ContentLength64 = $bytes.Length; $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length); } else { $ctx.Response.StatusCode = 404; }; $ctx.Response.Close(); }"
)

pause