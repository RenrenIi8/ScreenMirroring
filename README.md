# ScreenDock

ScreenDock 是一款 Windows Android 多设备投屏工具。它使用 Node.js、Vue 3、Electron 和 scrcpy-server，可通过 USB 或局域网 Wi-Fi 连接手机，在同一投屏墙上查看多台设备。

## Windows 便携版

发布包位于 `release/ScreenDock-0.1.0-portable.exe`。直接双击即可运行，无需另外安装 Node.js、ADB 或项目依赖。程序包已包含运行所需的 Electron、ADB 工具和 scrcpy-server。

退出程序后再次双击即可启动。手机通过 USB 连接时，Windows 可能需要安装对应的 USB/ADB 驱动。

## 连接手机

### USB

1. 在手机上开启“开发者选项”和“USB 调试”。
2. 用 USB 数据线连接电脑，并在手机弹窗中允许 USB 调试。
3. 在 ScreenDock 的设备列表中点击“刷新设备”。

如果手机未出现，请检查数据线是否支持数据传输、USB 调试授权是否已确认，以及 Windows 是否已正确识别手机。

### Wi-Fi

电脑和手机需要连接到同一局域网。在“添加 Wi-Fi 设备”中选择一种方式：

- **直接连接**：输入手机 IP 和 ADB TCP 端口，例如 `192.168.1.20:5555`。手机需已开启网络 ADB 连接。
- **USB 切换 Wi-Fi**：先用 USB 连接并授权手机，选择设备并填写端口，默认端口为 `5555`。成功后可拔掉 USB，继续通过 Wi-Fi 投屏。
- **无线调试配对**：适用于 Android 11 及以上版本。在手机“开发者选项 > 无线调试”中填写配对地址和配对码；若配对后未自动连接，再填写无线调试页面显示的连接地址。

设备连接或断开后，点击“刷新设备”更新列表。设备列表不会自动轮询刷新。

## 投屏与控制

- **列表视图**显示设备在线状态和连接类型，可通过预览按钮打开该设备的视频窗口。
- **格子视图**用于显示多台设备的视频画面。点击画面可启动视频流并进行触控，关闭按钮可停止画面；已在独立窗口预览的设备会在格子中高亮，且不能重复启动格子视频流。
- 在设置页可统一设置刷新率和画质，并分别为每台设备设置视频分辨率。
- 独立预览窗口点击画面后可直接使用电脑键盘输入，支持中文输入法、功能键及 Ctrl 快捷键；`Ctrl+C`/`Ctrl+X` 从手机复制到电脑，`Ctrl+V` 将电脑剪贴板粘贴到手机。
- 默认视频分辨率读取手机当前物理分辨率。“恢复默认”只恢复视频分辨率，保留当前刷新率和画质：在线设备会重新读取手机原始分辨率，已保存的离线设备会清除自定义视频分辨率并在下次预览时重新读取。无在线设备时仍可清除已保存的自定义视频分辨率。
- 视频分辨率只影响投屏编码尺寸，不会更改手机系统分辨率。
- 设置页支持中文/English 和白天/黑夜模式。
- “移除设备”只会从 ScreenDock 列表中隐藏设备，不会卸载手机组件或断开手机系统设置的连接。

## 从源码运行

需要 Windows x64、Node.js 20.19+（或 22.12+）和 npm。

```powershell
npm install --no-package-lock
npm start
```

`npm start` 会先构建 Vue 前端，再启动 Electron 桌面应用。项目需要 `vendor` 目录中的 `adb.exe`、ADB DLL 和 `scrcpy-server`。

开发时运行 `npm run dev:desktop` 可同时启动 Vite 和 Electron。Vue 页面支持热更新，修改界面后会自动刷新；主进程或设备服务代码修改后需重启桌面应用。ADB 固定从项目内的 `vendor` 目录加载。

常用命令：

```powershell
npm run dev       # 启动 Vite 开发服务器
npm run web       # 启动本地网页模式，地址为 http://127.0.0.1:3210
npm run build     # 仅构建前端
npm run check     # 检查 Node.js 主进程脚本语法
npm run dist:win  # 构建 Windows x64 便携版 EXE
```

打包完成后，便携版 EXE 输出到 `release` 目录。重新打包时请保留 `vendor` 目录。

## 技术说明

界面使用 Vue 3 和 Element Plus；桌面壳和设备服务使用 Electron 与 Node.js。视频由手机端 `scrcpy-server` 编码为 H.264，再由桌面端实时解码显示。ADB 用于发现和配置设备、启动 scrcpy-server 及建立连接；视频和触控由 scrcpy 协议通道传输。
