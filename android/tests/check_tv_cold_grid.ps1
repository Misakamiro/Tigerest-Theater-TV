param(
    [Parameter(Mandatory)][string]$Serial,
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][string]$Library,
    [ValidateRange(1,100)][int]$Rounds = 1
)
$ErrorActionPreference = 'Stop'
$pkg = 'top.tigerest.theater.tvnext.debug'
function Device { $data = & adb -s $Serial @args; if ($LASTEXITCODE) { throw "ADB failed: $($args[0])" }; $data }
function Tree {
    [xml]((Device shell 'uiautomator dump /data/local/tmp/tv-cold-grid.xml >/dev/null && cat /data/local/tmp/tv-cold-grid.xml') -join '')
}
function CheckHome($tree) {
    if (!$tree.SelectSingleNode("//node[@package='$pkg' and @text='我的媒体']") -or
        $tree.SelectSingleNode('//node[@class="android.widget.GridView"]')) { throw 'Expected native home' }
}
function Stats($file) {
    $raw = @(Device shell dumpsys gfxinfo $pkg framestats)
    $raw | Set-Content -LiteralPath $file -Encoding utf8
    $text = $raw -join "`n"
    $frames = [regex]::Match($text,'Total frames rendered:\s*(\d+)')
    $jank = [regex]::Match($text,'Janky frames:\s*(\d+)')
    if (!$frames.Success -or !$jank.Success -or [int]$frames.Groups[1].Value -eq 0) { throw 'No frame counters' }
    $rows = @($raw | Where-Object { $_ -match '^(Flags,|\d+,)' } | ForEach-Object { $_.TrimEnd(',') } |
        ConvertFrom-Csv | Where-Object Flags -eq '0')
    if (!$rows.Count) { throw 'No measured frames' }
    $traversal = $rows | ForEach-Object { ([long]$_.DrawStart - [long]$_.PerformTraversalsStart) / 1e6 } | Measure-Object -Maximum
    [pscustomobject]@{ frames=[int]$frames.Groups[1].Value; jank=[int]$jank.Groups[1].Value; maxTraversalMs=[math]::Round($traversal.Maximum,1) }
}
if (Test-Path -LiteralPath $Directory) { throw 'Choose a new evidence directory' }
$music = (Device shell dumpsys audio) -join "`n"
$music = [regex]::Match($music,'(?ms)^- STREAM_MUSIC:.*?(?=^- STREAM_|\z)').Value
foreach ($rule in '(?m)^\s*Muted: true\s*$','\(hdmi\): 0(?:,|\s|$)','(?m)^\s*Devices: hdmi\s*$','(?m)^\s*streamVolume:\s*0\s*$') {
    if ($music -notmatch $rule) { throw 'Muted HDMI output required' }
}
CheckHome (Tree)
$null = New-Item -ItemType Directory -Path $Directory
$sound = (Device shell settings get system sound_effects_enabled).Trim()
$results = @()
try {
    Device shell settings put system sound_effects_enabled 0
    for ($round=1; $round -le $Rounds; $round++) {
        $start = Device shell am start -S -W -n "$pkg/top.tigerest.theater.MainActivity"
        Start-Sleep -Seconds 5
        $homeTree = Tree
        CheckHome $homeTree
        $startup = Stats (Join-Path $Directory "startup-$round.txt")
        if ($homeTree.SelectSingleNode('//node[@focused="true"]').GetAttribute('content-desc') -ne $Library) { Device shell input keyevent 21 }
        $homeTree = Tree
        if ($homeTree.SelectSingleNode('//node[@focused="true"]').GetAttribute('content-desc') -ne $Library) { throw 'Wrong library; no confirmation key sent' }
        Device shell dumpsys gfxinfo $pkg reset | Out-Null
        Device shell input keyevent 23
        Start-Sleep -Milliseconds 1400
        $grid = Stats (Join-Path $Directory "grid-$round.txt")
        $x = Tree
        $counter = $x.SelectSingleNode('//node[contains(@text,"部作品")]')
        if (!$counter -or !$x.SelectSingleNode('//node[@class="android.widget.GridView" and @focused="true"]')) { throw 'Grid not focused' }
        Device shell input keyevent 4
        CheckHome (Tree)
        $results += [pscustomobject]@{round=$round;activity=($start -match 'TotalTime:');counter=$counter.GetAttribute('text');startup=$startup;grid=$grid}
        ConvertTo-Json -InputObject $results -Depth 5 | Set-Content -LiteralPath (Join-Path $Directory 'results.json') -Encoding utf8
        Write-Output "Round $round grid $($grid.jank)/$($grid.frames) longest traversal $($grid.maxTraversalMs) ms"
    }
} finally {
    if ($sound -eq 'null') { Device shell settings delete system sound_effects_enabled } else { Device shell settings put system sound_effects_enabled $sound }
}
