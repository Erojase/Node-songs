# Fills resources\ on Windows with pinned, sha256-verified yt-dlp, mpv and ffmpeg.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # the progress bar makes downloads crawl

$resources = Join-Path (Split-Path -Parent $PSScriptRoot) 'resources'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid())
New-Item -ItemType Directory -Force $resources, $tmp | Out-Null

function Get-Pinned($name, $url, $sha256) {
    $zip = Join-Path $tmp "$name.zip"
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
    $actual = (Get-FileHash -Algorithm SHA256 $zip).Hash
    if ($actual -ne $sha256) { throw "$name sha256 mismatch: got $actual, want $sha256" }
    $dir = Join-Path $tmp $name
    Expand-Archive $zip $dir
    return $dir
}

try {
    $ytdlp = Get-Pinned 'yt-dlp' 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_win.zip' '838224680e56894d2873fad6441c29a6f52641d96f7ecfd03dd3c799be53a9d7'
    $mpv = Get-Pinned 'mpv' 'https://github.com/mpv-player/mpv/releases/download/v0.42.0/mpv-v0.42.0-x86_64-pc-windows-msvc.zip' '8dd69cbab079086765fa5d873c09513b2834b85d146c1301718a757e8c0595ef'
    $ffmpeg = Get-Pinned 'ffmpeg' 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip' 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd'

    Remove-Item -Recurse -Force (Join-Path $resources '_internal'), (Join-Path $resources 'mpv') -ErrorAction SilentlyContinue
    Copy-Item -Recurse -Force (Join-Path $ytdlp '*') $resources # yt-dlp.exe and _internal\
    Copy-Item -Recurse $mpv (Join-Path $resources 'mpv')        # the DLLs stay beside mpv.exe
    Copy-Item -Force (Join-Path $ffmpeg '*\bin\ffmpeg.exe') $resources
    foreach ($exe in 'yt-dlp.exe', 'mpv\mpv.exe', 'ffmpeg.exe') {
        if (-not (Test-Path (Join-Path $resources $exe))) { throw "missing after provisioning: $exe" }
    }
} finally {
    Remove-Item -Recurse -Force $tmp
}
Write-Host "resources ready in $resources"
