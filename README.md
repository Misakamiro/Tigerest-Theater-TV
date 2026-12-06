# 大河影院 TV · Tigerest Theater TV

基于[大河影院（Tigerest Theater）](https://github.com/Tigerest/Tigerest-Theater) Android 3.2.0 二次开发的**非官方 Android TV 客户端**。首页和媒体库为遥控器重新编写，使用原生 Android UI；播放沿用上游的 mpv 内核。TV 版独立维护和编号，与上游、Emby 和 Jellyfin 均无隶属关系。

## 下载与安装

[下载 TV 正式版](https://github.com/Misakamiro/Tigerest-Theater-TV/releases/latest) · [反馈问题](https://github.com/Misakamiro/Tigerest-Theater-TV/issues)

1. 使用运行 **Android 11 或更高版本**的 ARM 电视或机顶盒。安装包同时包含 `armeabi-v7a` 和 `arm64-v8a`，面向包括 S905X4 在内的盒子；不支持 Android 9 或 x86。
2. 在正式版页面下载名称以 `-android-tv.apk` 结尾的文件，通过 U 盘或 ADB 安装到电视。通过文件管理器安装时，按系统提示为该来源允许安装应用。
3. 打开应用，连接自己的 Emby / Jellyfin 服务器并登录。客户端不提供影视资源。正式版和调试版可并存，首次安装正式版需要单独登录。

## 电视实机截图

以下画面来自 S905X4 盒子上的 TV v1.0.0 候选版。灰色遮挡用于隐藏私人媒体库名称和作品总数，并非应用界面的一部分。

![电视首页：左侧选择媒体库，右侧预览作品，下方是继续观看海报。](screenshots/tv/home.webp)

| 媒体库 | 剧集详情与分集 | 播放控制栏 |
| --- | --- | --- |
| [![五列媒体库海报](screenshots/tv/library.webp)](screenshots/tv/library.webp) | [![作品简介和第一季的分集剧照](screenshots/tv/episodes.webp)](screenshots/tv/episodes.webp) | [![视频画面和底部遥控操作栏](screenshots/tv/player.webp)](screenshots/tv/player.webp) |

## 客厅操作

| 页面 | 遥控器怎么用 |
| --- | --- |
| 首页 | 左侧切换媒体库，右侧预览作品，底部海报可进入详情或续看。 |
| 媒体库 | 用方向键浏览五列海报；在第一列按左打开侧栏，按右或返回收起。 |
| 剧集详情 | 每季下直接查看各集的剧照、标题和简介，可从指定集开始播放。 |
| 播放 | 控制栏隐藏时左右键快退或快进；显示时左右键移动焦点。可选字幕、音轨、分集或弹幕。返回先收起控件。 |
| 显示区域 | 电视裁掉界面边缘时，可在显示区域设置中调整安全边距，不会缩小视频。 |

## 应用更新

TV 版只接受本仓库的正式 TV 安装包，不会提示安装上游手机版。进入前台时自动检查，两次自动检查至少间隔六小时；也可手动检查。播放时不弹出自动更新提示，安装前仍需在电视上确认。

更新清单与 APK 分别优先直连 GitHub，失败后尝试公共 GitHub 下载加速服务。加速服务只转发公开文件，不需要媒体服务器账号。客户端验证清单签名、文件 SHA-256 以及 APK 的包名和签名。线路可用性取决于当地网络，不保证所有地区随时可用。

## 源码与鸣谢

感谢上游作者和贡献者。TV v1.0.0 的 Android 基线为 [`8e02ecc4`](https://github.com/Tigerest/Tigerest-Theater/commit/8e02ecc4ca1ec4fa2d1e339592be58ed08329898)。[上游项目说明](README.upstream.md)保留桌面端等平台的原文，不代表本 TV 版提供那些功能。

[TV 构建工作流](.github/workflows/android-tv.yml)产出未签名 APK；正式包在本地签名，私钥不存放于仓库或 Actions。项目许可证见 [LICENSE](LICENSE)，Android 播放组件及第三方许可见 [NOTICE](android/app/src/main/assets/licenses/NOTICE.txt)。
