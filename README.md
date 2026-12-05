# 薯角拉片室

用 AI 把同赛道的对标视频从头拆到尾，看清它怎么写、怎么剪，再用到自己的下一条视频。

**[在线体验 · 看完整拉片](https://site-6ps8.pocketbay.app/)**　·　[Windows 安装指南](docs/install.md)　·　[下载 Windows 源码包](docs/downloads/shot-notes-windows.zip?raw=1)

## 拉片是怎么做的？

**拉片就是把一条视频按时间拆开，边回看边记这一段讲什么、画面在哪儿切。**

做自媒体时，你可能收藏了不少同赛道的好视频，准备写稿或开剪，才发现得反复暂停、记台词、数切点。第一次拉片，还容易看完一遍也不知道要记什么。

导入对标视频，薯角拉片室会沿着原片时间轴拆完整条片。每个镜头从哪秒开始、持续多久，哪段切得密、哪段留时间让人看清，口播怎么从开场讲到结尾，都能对着原片回看。

下面是景德镇画瓷案例的实际界面。点右边的镜头卡，左边的原片就会跳到那几秒。看完整条片的讲述顺序，可以点「叙事结构」。想看画面、字幕和声音怎么处理，切到「剪辑层」。

<a href="docs/guide/jingdezhen-workbench.webp"><img src="docs/guide/jingdezhen-workbench.gif" width="1180" alt="景德镇画瓷案例的完整工作台界面。点击右栏第二张镜头卡，左边原片跳到 1.5 秒的喷涂盘面，再切换到叙事结构和剪辑层。"></a>

[看全屏静态截图](docs/guide/jingdezhen-workbench.webp) · [打开示例自己点](https://site-6ps8.pocketbay.app/)

- **写稿**　看对标片先讲什么、什么时候给结果、怎么接到下一段。点「用这个对标写稿」，带着拆出的结构和自己的选题一起改稿。
- **剪辑**　看一段里换了几个画面、哪一句配实拍、哪里用字幕强调。点「剪辑参考」复制整片拆解，和素材一起交给常用的智能体讨论剪法。

支持小红书分享链接和本地视频导入。手头已有的抖音视频文件也可以从本地导入。

## 一条视频能拆到什么程度？

以单眼皮vk的景德镇画瓷攻略为例。**全长 3 分 44 秒，拆出 37 个镜头。** 整片分析能看出作者怎样从制作现场讲到采购和费用。把前 10 秒单独放大，又能数到这一段经过 7 个镜头、切换 6 次。

<a href="docs/guide/full-film.webp"><img src="docs/guide/full-film.webp" width="440" alt="景德镇画瓷的全片拉片结果，共 3 分 44 秒、37 个镜头。从开场展示制作到最后汇总费用，图中还放大了前 10 秒的 7 个镜头和 6 次切换。"></a>

<details>
<summary>展开看镜头回放、字幕、写稿与智能体操作图</summary>

<p>
  <a href="docs/guide/01-opening.webp"><img src="docs/guide/01-opening.webp" width="390" alt="前 3 秒先出现人物和画笔，再切到喷涂黄色盘面的特写。点击「口播分析」里的画面可以回放。"></a>
  <a href="docs/guide/02-caption.webp"><img src="docs/guide/02-caption.webp" width="390" alt="在「剪辑层」看第 15.7 秒的原片和字幕样式，了解“7 天画 34 件”如何在同一行突出成果。"></a>
</p>

### 写自己的稿，再把拆解交给智能体

<p>
  <a href="docs/guide/03-writing.webp"><img src="docs/guide/03-writing.webp" width="390" alt="本机点「用这个对标写稿」，把原片的开场结构换成自己的经历。图中用开裂的杯子和成品举例。"></a>
  <a href="docs/guide/04-agent.webp"><img src="docs/guide/04-agent.webp" width="390" alt="打开「剪辑参考」，点「复制剪辑任务」，把带时间点的拆解和自己的素材交给常用智能体。"></a>
</p>

点击图片可放大。画瓷镜头和界面截自在线示例，写稿对话为示范。

</details>

<details>
<summary>第一次试，怎么跟自己的智能体说？</summary>

打开示例右上角的 **「剪辑参考」→「复制剪辑任务」**，粘贴到常用智能体的对话框，再补上你的选题和素材。

> 我准备做一条同赛道的视频。这是我的选题和已经拍好的素材。先参考这份全片拆解，帮我排一版口播结构，再标出哪些句子适合配实拍、哪些地方值得切镜头。

如果已经拍完，把实拍素材也附上。文字智能体可以列剪辑清单；能操作剪辑软件的智能体还可以搭配[薯角剪辑 Skill](https://github.com/zhizhile/shujiao-editing)制作草稿。

</details>

[导入自己的视频](docs/install.md) · [查看拉片结果与数据说明](docs/analysis.md)
