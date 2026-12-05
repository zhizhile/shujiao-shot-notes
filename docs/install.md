# 第一次在 Windows 上使用薯角拉片室

[下载当前 Windows 源码包](downloads/shot-notes-windows.zip?raw=1) · [先在网页看示例](https://site-6ps8.pocketbay.app/)

解压到普通文件夹，打开能看到 `Start Shot Notes.cmd` 的那一层。准备好 Python 和可写的 D 盘。已有模型接口可看下方第一种方法，使用 Codex 登录可直接跳到[第二种方法](#用-codex-登录)。

**也可以把这句话发给能操作本机的 Agent：**

> 请按本仓库的安装指南，在我的 Windows 电脑上启动薯角拉片室。先检查 Python、D 盘和我的模型配置，等我自己完成登录后，带我导入第一条视频。

## 用自己的模型接口

如果服务提供兼容 Chat Completions 的接口，可用它在工作台内自动分析新片和写稿。模型需支持图片输入，并能按给定结构返回 JSON。请在项目文件夹打开 PowerShell，使用自己的接口地址和模型名替换前两行示例值。如需密钥，第三行会以隐藏输入方式读取。模型服务会收到分析所需的关键帧、文字和写稿要求。

```powershell
$env:SHOT_NOTES_API_BASE = 'https://你的服务地址/v1'
$env:SHOT_NOTES_MODEL = '你的视觉模型名'
$env:SHOT_NOTES_API_KEY = [Net.NetworkCredential]::new('', (Read-Host '模型 API 密钥' -AsSecureString)).Password
python -B local/setup.py
& '.\Start Shot Notes.cmd'
```

此路线需要 Python 和可写的 D 盘，安装时跳过 Node.js 和 Codex。启动命令须在设置变量的同一个窗口执行。启动器会复用已运行的服务，切换模型前请先结束原来的工作台服务。以下步骤适用于默认的 Codex 路线。

## 用 Codex 登录

1. 下载并解压本页顶部的 Windows 源码包，打开能看到 `Start Shot Notes.cmd` 的文件夹。当前启动脚本需要一块可写的 D 盘，用于保存模型、原片和分析结果。
2. 安装 Python、Node.js 和随附的 npm。本机开发环境使用 Python 3.12 和 Node.js 22。在这个文件夹的地址栏输入 `powershell` 并回车。依次运行下面三行，确认都能看到版本号。

   ```powershell
   python --version
   node --version
   npm.cmd --version
   ```

3. 首次安装时运行以下命令，等到提示“本地依赖已就绪”。安装会联网下载语音、文字识别和声音分析组件。随后用自己的账号完成 Codex 登录。

   ```powershell
   python -B local/setup.py
   & 'D:\ShotNotesData\tools\codex\node_modules\.bin\codex.cmd' login
   ```

4. 双击 **Start Shot Notes.cmd**。浏览器打开本机工作台后，选择导入本地视频，先试一条较短的 H.264 MP4。使用小红书视频时，选择 **小红书链接**，粘贴完整分享文案。如果链接读取失败，也可以导入自己已有的视频文件。
5. 等逐镜头结果出现，点一张镜头卡核对时间和台词。切到内容层看开场与结构，切到剪辑层看画面与字幕。点击 **用这个对标写稿**，输入自己的选题和素材。拍完后可打开 **剪辑参考**，选择 **复制剪辑任务**，将任务和自己的实拍素材一起交给常用的智能体。已安装的剪辑 Skill 可选用。

## 常见问题

- **下次怎么打开？** 双击同一个启动文件。项目保存在本机，再次启动后可从项目库继续查看。
- **双击后网页没打开？** 先确认 D 盘可写、`python --version` 有输出，再查看 `D:\ShotNotesData\logs\service-error.log`。启动成功后也可在浏览器打开 `http://127.0.0.1:8873/`。
- **素材会发到哪里？** 原片和分析结果保存在本机 D 盘。AI 分析时，选取的关键帧和文字会发给所选模型服务。

## 可以导入哪些视频？

支持本机 H.264 MP4、MOV、WebM，最大 250 MB、最长 45 分钟。小红书视频用完整分享文案导入。逐镜头结果先出现，内容和剪辑分析会继续生成。点镜头卡能播放对应片段。

