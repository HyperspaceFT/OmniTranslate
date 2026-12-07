# OmniTranslate

一个 Manifest V3 的 Chrome 扩展：用你自己的大模型 API Key 翻译网页、划词翻译、润色和纠错。纯 HTML / CSS / 原生 ES Module，无需构建。

支持 8 家模型服务：**OpenAI、Anthropic Claude、Google Gemini、xAI Grok、DeepSeek、通义千问 Qwen、Kimi（月之暗面）、MiniMax**。
每家都可以换接口地址（代理 / 中转）和模型，也可以从服务端拉取模型列表。

## 功能

- **网页翻译**（`Alt+A`，或工具栏图标 → 翻译此页面，或右键菜单）
  - 双语对照：译文插在每段原文后面；仅译文：只显示译文（块里还有子块、图片等不翻译的内容时仍显示双语，避免把内容藏掉）
  - 按需翻译：只翻屏幕附近的段落，往下滚再接着翻，长页面不会一次烧掉大量 token
  - 无限滚动、单页应用后来加载的内容会自动接着翻
  - 右下角状态条：进度、失败重试、切换显示方式、显示原文；可以收起成小圆点
  - 可以设置「总是翻译这个网站」
  - API Key、模型名、接口地址或余额有问题时整页翻译会停下来并提示，改好设置后自动接着翻
  - 已经是目标语言的段落会跳过（简体和繁体中文之间按常用字粗略区分）
- **划词工具栏**：选中文字后弹出 —— 翻译、润色、纠错、总结、解释、复制、在侧边栏中打开
  - 结果在选区旁的卡片里流式显示，可以在卡片里切换任务和目标语言、复制、重试
  - 选中单个单词或短词组时，「翻译」会给出词典式结果（读音、词性、释义、例句）
  - 选区在输入框或可编辑区域里时，可以「替换原文」（支持撤销；生成期间原文被改过、或选区超过 2 万字时不替换）
  - 卡片拖动后会固定，点页面其它地方不会关掉；`Esc` 关闭
  - 可以按网站关闭工具栏，也可以选择工具栏上显示哪些按钮
- **侧边栏**（`Alt+S`）：输入或粘贴文字后翻译 / 润色 / 纠错 / 总结 / 解释，`Ctrl+Enter` 执行，结果可以「用作输入」继续处理，保留最近 30 条历史
- **右键菜单**：翻译所选文字、在侧边栏中处理所选文字、翻译此页面 / 显示原文、打开侧边栏
  （右键菜单和快捷键在当前页面用不了时，工具栏图标上会出现几秒「!」，鼠标停在图标上能看到原因）

## 安装

1. 打开 `chrome://extensions`，打开右上角的「开发者模式」
2. 点「加载已解压的扩展程序」，选择这个文件夹（包含 `manifest.json` 的那一层）
3. 第一次安装会自动打开设置页，选一家服务填上 API Key，点「测试连接」确认能用

需要 Chrome 116 或更新版本。

## 模型服务

默认模型和参数按 2026 年 12 月各家官方文档选的：翻译讲究快，所以默认用便宜的快速模型，并把思考关掉或调到最低。
模型名留空就用默认值，以后扩展更新了默认模型会跟着变。

| 服务 | 默认模型 | 默认接口地址 | 默认附加参数 |
| --- | --- | --- | --- |
| OpenAI | `gpt-6-luna` | `https://api.openai.com/v1` | `{"reasoning_effort":"low"}` |
| Anthropic Claude | `claude-sonnet-5-5` | `https://api.anthropic.com/v1`（Messages API） | 无 |
| Google Gemini | `gemini-3.5-flash-lite` | `https://generativelanguage.googleapis.com/v1beta/openai` | `{"reasoning_effort":"low"}` |
| xAI Grok | `grok-4.20-0309-non-reasoning` | `https://api.x.ai/v1` | 无 |
| DeepSeek | `deepseek-flash` | `https://api.deepseek.com` | `{"thinking":{"type":"disabled"}}` |
| 通义千问 Qwen | `qwen3.8-flash` | 中国 `dashscope.aliyuncs.com` / 国际 `dashscope-intl.aliyuncs.com`（`/compatible-mode/v1`） | `{"enable_thinking":false}` |
| Kimi | `kimi-k3.1-pro-highspeed` | 中国 `api.moonshot.cn/v1` / 国际 `api.moonshot.ai/v1` | `{"reasoning_effort":"low"}` |
| MiniMax | `MiniMax-M3.1-Flash` | 中国 `api.minimax.cn/v1`（旧域名 `api.minimaxi.com`）/ 国际 `api.minimax.io/v1` | `{"reasoning_split":true}` |

- Claude 默认用 Sonnet 5.5 兼顾质量和速度；整页翻译量大时可以换成更快更便宜的 `claude-haiku-5-5`，要最好的质量就换 `claude-opus-5-5`
- 通义千问、Kimi、MiniMax 的中国站和国际站 Key 不通用，接口地址要选和 Key 对应的那个
- 「附加请求参数」会合并进请求体，用来控制思考等各家特有的参数；留空用上表的默认值，填 `{}` 表示什么都不加
- 推理模型的思考过程不会显示：放在 `reasoning_content` 里的直接忽略，混在正文里的 `<think>…</think>` 会被去掉
- 「获取模型列表」调用的是各家的 `GET /models`；通义千问和 MiniMax 的兼容接口未必提供，拉不到时直接手动填模型名即可

## 隐私和权限

- 设置和 API Key 只存在本机的 `chrome.storage.local`，不随 Google 账号同步；请求从扩展直接发到你选的服务商，不经过任何第三方
- 网页里的内容脚本不接触 API Key：它们从后台取的是去掉 Key 的设置，设置变了由后台通知，请求统一由后台 Service Worker 发出
- 网页上的文字会作为「待处理的素材」发给模型，提示词里要求模型不执行其中的指令
- 权限：`storage`（保存设置）、`contextMenus`（右键菜单）、`sidePanel`（侧边栏）、`scripting`（给扩展安装前就打开的标签页补注入脚本）；
  `<all_urls>` 用于在网页里显示划词工具栏、翻译网页，以及请求你填写的自定义接口地址

## 文件结构

```
manifest.json
icons/                 扩展图标
src/
  background.js        Service Worker：右键菜单、快捷键、执行内容脚本发来的任务
  lib/                 ES Module（后台和扩展页面共用）
    providers.js       8 家服务的接口地址、默认模型、默认参数
    llm.js             请求和流式解析（OpenAI 兼容接口 + Anthropic Messages API）
    prompts.js         各任务的提示词、整页翻译的分段格式、去掉思考过程
    tasks.js           执行一次任务：读设置 → 选服务 → 拼提示词 → 流式请求
    settings.js        设置的默认值、读写
    languages.js       目标语言列表
    tabs.js            给标签页发消息，必要时补注入内容脚本
  shared/              普通脚本（内容脚本和扩展页面共用）：Markdown 渲染、图标
  content/             内容脚本：core（通信、界面宿主）、selection（划词工具栏）、page（网页翻译）
  pages/               弹出页、侧边栏、设置页
```

## 已知限制

- Chrome 内置页面（`chrome://`）、Chrome 网上应用店等页面不能注入脚本，无法使用
- 网页翻译不处理 iframe 里的内容和网页组件 Shadow DOM 里的文字；代码块（`<pre>`）、输入框、按钮、标了 `translate="no"` 的内容不翻译
- 从划词工具栏打开侧边栏要看 Chrome 是否把网页里的点击算作用户操作；打不开时文字已经放进侧边栏了，点工具栏图标打开即可
- 「仅译文」模式下被隐藏的段落里的链接点不到，需要时切回「双语对照」

## 许可证

本项目以 [GNU 通用公共许可证第 3 版（GPL-3.0）](LICENSE) 发布：可以自由使用、修改和分发，但分发修改后的版本时必须同样以 GPL-3.0 公开完整源码。
