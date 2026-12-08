# Artifact Portal

IPA / APK 构建分发服务 —— 面向测试和产品人员的极简安装页面。

## ✨ 功能特性

- 📱 **一键安装**：扫码即可安装 iOS / Android 应用
- 📋 **一键复制**：复制安装链接，方便分享到群聊
- 📝 **更新日志**：AI 智能总结 + 原始 commit 列表
- 🌙 **深色模式**：跟随系统 + 手动切换
- 🔗 **固定链接**：`/latest` 永远指向最新构建
- 📊 **历史版本**：查看和安装历史构建
- 🔍 **分支筛选**：按分支过滤构建列表

## 🚀 快速开始

### 1. 安装依赖

```bash
cd artifact-portal
npm install
```

### 2. 配置环境变量

```bash
cp .env.example .env
# 编辑 .env 文件
```

### 3. 启动服务

```bash
# 开发模式（自动重启）
npm run dev

# 生产模式
npm start
```

### 4. 访问页面

打开 http://localhost:8088（或配置的端口）

## 📁 项目结构

```
artifact-portal/
├── src/
│   ├── server/           # 后端代码
│   │   ├── index.js      # 入口文件
│   │   ├── config.js     # 配置管理
│   │   ├── artifacts.js  # 构建管理
│   │   ├── routes.js     # API 路由
│   │   └── utils/        # 工具函数
│   └── web/              # 前端代码
│       ├── index.html
│       ├── styles.css
│       └── app.js
├── scripts/              # 脚本工具
│   └── cleanup-builds.sh # 构建清理
├── deploy/               # 部署配置
├── deploy.local.example  # 部署配置模板
└── deploy.sh             # 部署脚本
```

## ⚙️ 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PORT` | `8088` | HTTP 服务端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `PUBLIC_BASE_URL` | 自动检测 | 公网访问地址（用于页面访问和 IPA 下载） |
| `BUILDS_DIR` | `./builds` | 构建目录路径 |
| `APP_NAME` | `构建中心` | 页面标题 |
| `APP_ICON` | - | 应用图标路径 |
| `IOS_PLIST_PROXY_URL` | - | iOS plist 代理服务 URL（见下文） |
| `IOS_PLIST_LOGO` | - | iOS 安装时显示的图标 URL（用于 plist 代理） |
| `IOS_DISPLAY_NAME` | - | iOS 应用显示名称（fallback，优先从 Info.plist 解析） |
| `UPLOAD_TOKEN` | - | 上传接口鉴权 Token，未配置时禁用上传 |
| `DESKTOP_UPLOAD_TOKEN` | - | IMWE Desktop 独立上传 Token；未单独配置时兼容 `UPLOAD_TOKEN`，不影响移动端鉴权 |
| `UPLOAD_MAX_BYTES` | `2147483648` | 上传文件大小限制，默认 2GB |
| `MAX_BUILDS` | `50` | 保留的最大构建数 |
| `MAX_AGE_DAYS` | `30` | 保留的最大天数 |
| `DISK_THRESHOLD_GB` | `50` | 磁盘使用告警阈值 |

## 🔗 API 端点

| 端点 | 说明 |
|------|------|
| `GET /` | 主页面 |
| `GET /imwe-desktop` | IMWE Desktop 下载与本地产物上传页面 |
| `GET /api/desktop/builds` | 桌面安装包列表，支持 `platform=windows\|macos`、`env=pre\|production` 筛选 |
| `POST /api/upload/desktop` | 上传本地打包的 Windows / macOS 安装包 |
| `POST /api/upload` | 兼容 Qt 本地流水线上传协议（`fileName`、`env=prod`、`X-Upload-Password`） |
| `GET /latest` | 跳转到最新构建 |
| `GET /latest?platform=ios&env=pre` | 跳转到指定身份的最新 iOS 构建（缺省 production） |
| `GET /latest?branch=main` | 跳转到指定分支的最新构建 |
| `GET /api/builds` | 获取构建列表 |
| `GET /api/builds/latest?env=production` | 获取指定身份的最新构建详情（缺省 production） |
| `GET /api/health` | 健康检查 |
| `POST /api/upload/ios` | 上传 iOS IPA 文件 |
| `POST /api/upload/android` | 上传 Android APK 文件 |
| `POST /api/upload/android/mapping` | 上传 Android mapping（混淆映射）文件 |
| `GET /qr?text=...` | 生成二维码 |
| `GET /download/:dir/:file` | 下载构建文件 |

### 上传 iOS IPA

```bash
curl -X POST \
  -H "Authorization: Bearer $UPLOAD_TOKEN" \
  --data-binary "@/path/to/IMWE-1.2.0(123).ipa" \
  "http://127.0.0.1:8088/api/upload/ios?branch=origin/dev&env=pre&version=1.2.0&filename=IMWE-1.2.0%28123%29.ipa"
```

`env` 对外只使用 `pre` / `production`；兼容读取历史 `sandbox` 值并归一为 `pre`。
省略 `env` 时按 `production` 处理。IPA 存储路径为
`ios/<branch>/<env>/<version>/<filename>`。

### 上传 Android APK

```bash
curl -X POST \
  -H "Authorization: Bearer $UPLOAD_TOKEN" \
  --data-binary "@/path/to/IMWE_v1.2.0.123_06_02_10_30_online-release.apk" \
  "http://127.0.0.1:8088/api/upload/android?branch=origin/dev&filename=IMWE_v1.2.0.123_06_02_10_30_online-release.apk"
```

存储路径的版本目录名为 `<version>.<build>`（从文件名自动解析，如上例中的 `1.2.0.123`），
存储路径为 `android/<branch>/<version>.<build>/<filename>`。
目录名带上 build 号是为了避免同一版本号下多次打包（build 递增）时互相冲突或混在一起。
页面会读取 APK 的 `AndroidManifest.xml` 中 `application` 的直接 `label` 字符串：名称中包含 `pre` 的包进入 Android pre 环境列，其他包进入 test 列。
Git 分支与环境相互独立；test 列默认显示所有分支的 test 环境包，也可切换 Git 分支。无法读取包名的旧文件按 test 环境显示。

### 上传 Android mapping 文件

mapping 通过 `apk` 参数与已上传的 APK 绑定，**必须先上传 APK**，否则返回 404。
mapping 只接受 `.zip`（R8/ProGuard 混淆映射打包产物，通常内含 `mapping.txt` 等多个文件）。

```bash
curl -X POST \
  -H "Authorization: Bearer $UPLOAD_TOKEN" \
  --data-binary "@/path/to/mapping.zip" \
  "http://127.0.0.1:8088/api/upload/android/mapping?branch=origin/dev&apk=IMWE_v1.2.0.123_06_02_10_30_online-release.apk&filename=mapping.zip"
```

| 参数 | 必填 | 说明 |
|------|------|------|
| `branch` | 是 | 分支名，与 APK 上传时保持一致 |
| `apk` | 是 | 对应的 APK 文件名（含 `.apk`） |
| `filename` | 否 | 仅支持 `.zip`，默认 `mapping.zip`；其他扩展名会被拒绝 |

版本目录名（`<version>.<build>`）会从 APK 文件名自动解析（无需额外传参），存储路径固定为
`android/<branch>/<version>.<build>/<APK 文件名去掉 .apk>.mapping.zip`，与对应 APK 放在同一目录下。
由于扩展名唯一，重复上传同一 APK 的 mapping 会覆盖旧文件。
上传后该构建在页面上会在「下载 APK」下方出现「下载 mapping」小按钮。

### IMWE Desktop 本地打包与上传

点击顶部 **IMWE Desktop** 进入独立页面，Windows / macOS 的 **预演环境（pre）** 与
**生产环境（production）** 分别显示最新安装包，可按系统、环境筛选历史版本。
支持 Windows `.zip` / `.exe` / `.msi`，macOS `.dmg` / `.pkg` / `.zip`，并区分 x64 / arm64 / macOS universal。
页面只负责上传和下载，在本地 Windows / macOS 完成打包后使用，不在门户运行打包任务。
页面上传 Token 仅用于本次请求，不保存到浏览器存储，也不会通过 API 下发。

门户服务端在私密 `.env` 配置 `DESKTOP_UPLOAD_TOKEN`。通过 `deploy.sh` 部署时，在私密
`deploy.local` 配置同名变量；不要将真实凭据写入示例文件或提交到 Git。
该变量不改变 iOS / Android 原有的 `UPLOAD_TOKEN` 配置。
部署脚本会完整保留远端已有 `.env`；仅在显式设置 `DESKTOP_UPLOAD_TOKEN` 时原子更新该键，
不会覆盖移动端 Token、iOS 代理或已有静态分发配置。首次部署才生成 `.env`，并读取
`UPLOAD_TOKEN` / `DESKTOP_UPLOAD_TOKEN` 初始化上传鉴权；新建或更新后的文件权限为 `600`。

`imwe-qt-desktop` 的 `tools/build-pipeline`（Windows）和 `tools/build-pipeline-macos`（macOS）
已在本地打包完成后自动上传，失败后可使用原有的“仅重新上传”。

两套本地流水线也支持共用私密配置：将桌面仓库的
`scripts/local-build-upload.example.json` 复制为 `scripts/local-build-upload.json`，
填写 `IMWE_UPLOAD_URL`（当前门户的实际地址）和 `IMWE_UPLOAD_PASSWORD`（门户的 `DESKTOP_UPLOAD_TOKEN`），
然后重启本地流水线。真实配置已被桌面仓库忽略，不会提交 Git，也不会复制到打包 worktree。
进程环境变量优先于该文件；也可使用以下临时环境变量方式：

```bash
# macOS：替换为当前构建中心的真实访问地址
export IMWE_UPLOAD_URL="http://<portal-host>:8088"
read -rs IMWE_UPLOAD_PASSWORD
export IMWE_UPLOAD_PASSWORD
# 然后从同一终端启动 tools/build-pipeline-macos/start.command
```

```powershell
# Windows PowerShell：同一终端中设置后启动 tools/build-pipeline/start.bat
$env:IMWE_UPLOAD_URL = "http://<portal-host>:8088"
$credential = Get-Credential -UserName upload -Message '输入门户的 DESKTOP_UPLOAD_TOKEN'
$env:IMWE_UPLOAD_PASSWORD = $credential.GetNetworkCredential().Password
```

本地流水线保持原来的二进制上传协议：

```bash
curl --fail-with-body -X POST \
  -H "Content-Type: application/octet-stream" \
  -H "X-Upload-Password: $IMWE_UPLOAD_PASSWORD" \
  --data-binary "@/path/to/IMWE-1.0.0-100-prod-windows-x64.zip" \
  "$IMWE_UPLOAD_URL/api/upload?platform=windows&env=prod&fileName=IMWE-1.0.0-100-prod-windows-x64.zip"
```

兼容 `IMWE-<version>-<build>-<pre|prod>-<windows|macos>-<arch>.<ext>` 命名，自动读取版本和架构。
`env` 必填，`prod` 统一归一为 `production`；参数与已知文件名的环境、平台等不一致时拒绝上传，避免误投。
上传成功返回 `{ success: true, downloadUrl, data: { ... } }`，供现有流水线日志使用。

新接口也可接收自定义文件名，需显式提供版本、架构、环境：

```bash
curl --fail-with-body -X POST \
  -H "Content-Type: application/octet-stream" \
  -H "Authorization: Bearer $DESKTOP_UPLOAD_TOKEN" \
  --data-binary "@/path/to/IMWE.dmg" \
  "http://<portal-host>:8088/api/upload/desktop?platform=macos&env=pre&arch=arm64&branch=dev&version=1.0.0&filename=IMWE.dmg"
```

安装包存储在 `BUILDS_DIR/imwe-desktop/<platform>/<env>/<arch>/<branch>/<version>/<filename>`，
未提供分支时使用 `local`。自定义文件名可另传数字 `build` 构建号，版本目录使用 `<version>.<build>`，
保留同一版本的不同构建。同一文件可重传覆盖，上传过程中保留旧文件直至新文件接收完成。
下载路径为 `/download/imwe-desktop/...`，支持断点续传。桌面端不使用移动端 SQLite、扫描缓存或清理逻辑；
已有 E2EE Lab `/desktop` 与 `/updater` 静态分发也保持原状。

## 📱 iOS 安装说明

iOS 应用安装（OTA）的 manifest.plist 文件**必须通过受信任的 HTTPS 证书提供**。本服务通过 plist 代理服务解决此问题。

### 配置 plist 代理服务

如果你有一个带有正式 SSL 证书的公网服务可以生成 manifest.plist，可以配置为代理服务：

```env
# plist 代理服务 URL
IOS_PLIST_PROXY_URL=https://your-proxy.example.com/plist

# 公网访问地址（代理服务会使用此地址构建 IPA 下载链接）
PUBLIC_BASE_URL=http://192.168.1.100:8088

# iOS 安装时显示的图标（可选）
IOS_PLIST_LOGO=https://your-cdn.com/logo.png

# iOS 应用显示名称（可选，优先从 Info.plist 解析）
IOS_DISPLAY_NAME=MyApp
```

**代理服务参数**：
- `host` - 下载主机地址（从 PUBLIC_BASE_URL 提取）
- `downloadPath` - IPA 下载路径
- `bundleId` - 应用包名（从 Info.plist 解析）
- `appName` - 应用名称（从 Info.plist 解析）
- `logo` - 安装时显示的图标 URL（可选）

**工作原理**：
1. 前端生成安装链接时，使用代理服务 URL
2. iOS 设备访问代理服务获取 manifest（代理服务有受信任的 HTTPS 证书）
3. iOS 从 manifest 中的 URL 下载 IPA（从 PUBLIC_BASE_URL 下载，HTTP）
4. 安装完成

**优势**：
- iOS 设备无需信任自签名证书即可安装应用
- 本服务只需提供 HTTP 服务，简化部署

### manifest.plist

每个构建目录需要包含 `manifest.plist` 文件，格式如下：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "...">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key>
          <string>software-package</string>
          <key>url</key>
          <string>https://your-domain.com/download/BUILD_DIR/app.ipa</string>
        </dict>
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key>
        <string>com.your.app</string>
        <key>bundle-version</key>
        <string>1.0.0</string>
        <key>title</key>
        <string>Your App</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>
```

## 🛠 部署

### 使用 systemd

```bash
# 复制服务文件
sudo cp deploy/artifact-portal.service /etc/systemd/system/

# 重载 systemd
sudo systemctl daemon-reload

# 启动服务
sudo systemctl start artifact-portal

# 开机自启
sudo systemctl enable artifact-portal

# 查看状态
sudo systemctl status artifact-portal
```

## 🧹 构建清理

使用清理脚本定期删除旧构建。脚本支持当前上传目录结构：

```text
builds/ios/<branch>/<env>/<version>/*.ipa
builds/android/<branch>/<version>.<build>/*.apk
builds/android/<branch>/<version>.<build>/*.mapping.zip
```

```bash
# 模拟运行（不实际删除）
DRY_RUN=true MAX_BUILDS=10 MAX_AGE_DAYS=30 ./scripts/cleanup-builds.sh

# 实际清理
DRY_RUN=false MAX_BUILDS=10 MAX_AGE_DAYS=30 ./scripts/cleanup-builds.sh
```

清理规则：

- `MAX_BUILDS`：iOS 每个分支/身份、Android 每个分支保留的最大包数量，默认 `50`
- `MAX_PER_BRANCH`：与 `MAX_BUILDS` 等价，优先级更高
- `MAX_AGE_DAYS`：超过指定天数的包会被删除，默认 `30`
- `BUILDS_DIR`：构建目录，优先读取环境变量，其次读取 `.env`
- `DRY_RUN=true`：只预览，不删除文件

配置 cron 定时执行：

```bash
# 每天凌晨 3 点执行清理
0 3 * * * DRY_RUN=false MAX_BUILDS=10 MAX_AGE_DAYS=30 /opt/artifact-portal/scripts/cleanup-builds.sh >> /var/log/artifact-cleanup.log 2>&1
```

## 📝 构建目录结构

每个构建目录需要遵循以下结构：

```
20260110_456_abc1234/
├── build.json          # 必需：构建元信息
├── manifest.plist      # iOS 安装清单
├── app.ipa            # iOS 安装包
└── app.apk            # Android 安装包
```

### build.json 格式

```json
{
  "appId": "myapp",
  "displayName": "MyApp",
  "version": "1.3.0",
  "build": "456",
  "time": "2026-01-10T18:22:00+08:00",
  "branch": "main",
  "commit": "abc1234",
  "platforms": {
    "ios": {
      "bundleId": "com.example.app",
      "ipa": "app.ipa",
      "manifest": "manifest.plist"
    },
    "android": {
      "apk": "app.apk"
    }
  },
  "releaseNotes": {
    "summary": ["更新说明1", "更新说明2"],
    "commits": ["feat: ...", "fix: ..."]
  }
}
```

## ❓ 常见问题

### iOS 安装失败

1. 确认 `PUBLIC_BASE_URL` 是 HTTPS
2. 确认 SSL 证书有效
3. 检查 `manifest.plist` 中的 URL 是否正确
4. 确认设备已信任企业证书

### 页面显示空白

1. 检查 `BUILDS_DIR` 路径是否正确
2. 确认构建目录中有 `build.json` 文件
3. 查看服务器日志排查错误

### 二维码无法扫描

1. 检查网络是否可达公网地址
2. 确认 `PUBLIC_BASE_URL` 配置正确
3. 尝试增大二维码尺寸

## 📄 License

MIT
