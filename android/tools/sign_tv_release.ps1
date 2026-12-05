param(
    [Parameter(Mandatory)][string]$Unsigned,
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+(\.[1-9]\d?)?$')][string]$Version,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$SigningDirectory = (Join-Path $env:LOCALAPPDATA 'Tigerest-TV-Signing')
)
$ErrorActionPreference = 'Stop'
$tools = Join-Path $env:ANDROID_HOME 'build-tools\36.0.0'
$signer = Join-Path $tools 'apksigner.bat'
$unsignedPath = (Resolve-Path -LiteralPath $Unsigned).Path
$meta = & (Join-Path $tools 'aapt.exe') dump badging $unsignedPath
if ($LASTEXITCODE -or $meta[0] -notmatch "^package: name='top\.tigerest\.theater\.tvnext' .*versionName='$([regex]::Escape($Version))'") {
    throw 'Unsigned APK is not the specified TV release.'
}
$dir = [IO.Directory]::CreateDirectory($OutputDirectory).FullName
$out = Join-Path $dir "TigerestTheater-$Version-android-tv.apk"
if (Test-Path -LiteralPath $out) { throw 'Refusing to replace an existing release APK.' }
$tmp = Join-Path $dir ("pending-{0}.apk" -f [Guid]::NewGuid())
try {
    & $signer sign --ks (Join-Path $SigningDirectory 'apk.p12') --ks-pass ('file:' + (Join-Path $SigningDirectory 'keypass.txt')) --v4-signing-enabled false --out $tmp $unsignedPath
    if ($LASTEXITCODE) { throw 'TV APK signing failed.' }
    $cert = & $signer verify --verbose --print-certs $tmp
    if ($LASTEXITCODE -or -not ($cert -contains 'Signer #1 certificate SHA-256 digest: f5625d83632fcc7fe965f59911e88b8f4ef404ceade4943141951f0ce1f2e4b8')) {
        throw 'TV release signer mismatch.'
    }
    & python (Join-Path $PSScriptRoot 'verify_apk.py') $tmp --flavor tv
    if ($LASTEXITCODE) { throw 'TV APK validation failed.' }
    [IO.File]::Move($tmp, $out)
    Get-FileHash -LiteralPath $out -Algorithm SHA256
} finally {
    foreach ($file in @($tmp, [IO.Path]::ChangeExtension($tmp, 'verification.json'))) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
}
