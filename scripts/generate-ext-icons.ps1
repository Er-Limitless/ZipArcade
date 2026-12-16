Add-Type -AssemblyName System.Drawing
$destDir = Join-Path $PSScriptRoot "..\browser-extension\icons"
if (-not (Test-Path $destDir)) {
    New-Item -ItemType Directory -Path $destDir -Force | Out-Null
}

$srcPath = Join-Path $PSScriptRoot "..\resources\icon.png"
$src = [System.Drawing.Image]::FromFile((Resolve-Path $srcPath))

foreach ($sz in @(16, 32, 48, 128)) {
    $bmp = New-Object System.Drawing.Bitmap $sz, $sz
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($src, 0, 0, $sz, $sz)
    $outPath = Join-Path $destDir "icon$sz.png"
    $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
}

$src.Dispose()
Get-ChildItem $destDir | Select-Object Name, Length
