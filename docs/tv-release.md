# TV 维护者发布流程

正式分发只使用 `Misakamiro/Tigerest-Theater-TV` 的 GitHub Releases。请勿通过上游仓库或旧手机版签名脚本发布。每次发布都保留现有签名密钥的离线备份；更换 APK 密钥会影响覆盖安装，更换清单密钥会使旧客户端无法识别更新。

1. 在 `android/app/build.gradle.kts` 同步提升 TV 的 `versionName`、`versionCode`，准备中文发行说明。公开前检查源文件与截图不含个人信息。确认源码已提交、工作树干净。
2. 在待发布的提交上运行 `Android TV` 工作流，核对工作流成功、提交 SHA 和产物 `unsigned-tv-<完整提交 SHA>`，下载并解压其中的未签名 APK。不要从其他提交或 PR 取包。
3. 在 Windows 维护机设置 `ANDROID_HOME`（含 build-tools 36.0.0）、`JAVA_HOME`，安装 Python 及 `cryptography`。在仓库根目录运行下列命令，按实际发布调整版本、说明和路径；`$out` 指向仓库外的新目录，`$unsigned` 指向上一步的 APK。

```powershell
$version = '1.0.0'
$notes = "docs/releases/tv-v$version.md"
$keys = Join-Path $env:LOCALAPPDATA 'Tigerest-TV-Signing'
./android/tools/sign_tv_release.ps1 -Unsigned $unsigned -Version $version -OutputDirectory $out
$apk = Join-Path $out "TigerestTheater-$version-android-tv.apk"
python android/tools/tv_manifest.py --apk $apk --notes $notes --key "$keys/feed.p12" --password-file "$keys/keypass.txt" --output "$out/tv-stable.json"
```

4. 准备上游 `v3.2.0` 的 `TigerestTheater-3.2.0-android-Sources.zip`（SHA-256 `61a3416869db4a4e9294e571099d18234c3e8be36b61d56ed1e94428a2de8619`）和 `android/native-runtime.lock.json` 指定的原始通用 mpv APK。将两者路径分别赋给 `$previous` 和 `$runtime`。若底层依赖版本变化，请重新准备对应源码，不能沿用旧包。

```powershell
python android/tools/package_sources.py --previous $previous --tv-runtime $runtime --apk $apk --output "$out/TigerestTheater-$version-android-tv-Sources.zip"
```

5. 核对以上各步退出码。将签名 APK、`tv-stable.json`、对应源码 ZIP、源码清单和校验和附到与 CI 相同提交的正式 Release，**不要**发布私钥、密码、原始截图、历史包或整个暂存目录。不要把测试标签设为 Latest。
6. 发布后以匿名请求下载 `releases/latest/download/tv-stable.json` 和其中的 APK，再从较低版本、相同签名的 TV 包核验应用内更新与登录保留。分别模拟清单直连失败、APK 直连失败；国内网络可达性需在相应网络实测。后续发布保留旧附件，不用同名文件替换已发布的包。
