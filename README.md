# OmniTranslate

一个 Manifest V3 的 Chrome 扩展：用你自己的大模型 API Key 翻译网页、划词翻译、润色和纠错。纯 HTML / CSS / 原生 ES Module，无需构建。

支持 8 家模型服务：**OpenAI、Anthropic Claude、Google Gemini、xAI Grok、DeepSeek、通义千问 Qwen、Kimi（月之暗面）、MiniMax**。
每家都可以换接口地址（代理 / 中转）和模型，也可以从服务端拉取模型列表。

## 功能

- **网页翻译**（`Alt+A`，或点工具栏图标展开侧边栏 → 翻译此页面，或右键菜单）
  - 双语对照：译文插在每段原文后面；仅译文：只显示译文（块里还有子块、图片等不翻译的内容时仍显示双语，避免把内容藏掉）
  - 按需翻译：只翻屏幕附近的段落，往下滚再接着翻，长页面不会一次烧掉大量 token
  - 无限滚动、单页应用后来加载的内容会自动接着翻
  - 右下角状态条：进度、失败重试、切换显示方式、显示原文；可以收起成小圆点
  - 可以设置「总是翻译这个网站」
  - API Key、模型名、接口地址或余额有问题时整页翻译会停下来并提示，改好设置后自动接着翻
  - 已经是目标语言的段落会跳过（简体和繁体中文之间按常用字粗略区分）
- **划词工具栏**：选中文字后弹出 —— 翻译、润色、纠错、总结、解释、复制、在侧边栏中打开；末尾的齿轮可以直接换模型、开关 Fast、调思考预算，以及勾选工具栏上显示哪些功能
  - 结果在选区旁的卡片里流式显示，可以在卡片里切换任务和目标语言、复制、重试
  - 选中单个单词或短词组时，「翻译」会给出词典式结果（读音、词性、释义、例句）
  - 选区在输入框或可编辑区域里时，可以「替换原文」（支持撤销；生成期间原文被改过、或选区超过 2 万字时不替换）
  - 卡片拖动后会固定，点页面其它地方不会关掉；`Esc` 关闭
  - 可以按网站关闭工具栏，也可以选择工具栏上显示哪些按钮
- **侧边栏**（点击工具栏图标或 `Alt+S`）：顶部可一键翻译当前网页、切换双语/仅译文与本站开关；下方可输入或粘贴文字后翻译 / 润色 / 纠错 / 总结 / 解释，`Enter` 执行、`Shift+Enter` 换行（可在设置里改成 `Ctrl+Enter` 执行），结果可以「用作输入」继续处理，保留最近 30 条历史
- **右键菜单**：翻译所选文字、在侧边栏中处理所选文字、翻译此页面 / 显示原文、打开侧边栏
  （右键菜单和快捷键在当前页面用不了时，工具栏图标上会出现几秒「!」，鼠标停在图标上能看到原因）

## 安装

1. 打开 `chrome://extensions`，打开右上角的「开发者模式」
2. 点「加载已解压的扩展程序」，选择这个文件夹（包含 `manifest.json` 的那一层）
3. 第一次安装会自动打开设置页，选一家服务填上 API Key，点「测试连接」确认能用

需要 Chrome 116 或更新版本。

## 模型服务

默认模型和参数按 2026 年 12 月各家官方文档选的。模型名留空就用默认值，以后扩展更新了默认模型会跟着变。

| 服务 | 默认模型 | 思考预算（加粗为默认） | Fast 模式 | 默认接口地址 |
| --- | --- | --- | --- | --- |
| OpenAI | `gpt-6.1-terra` | **关闭** / 低 / 中 / 高 / 很高 / 最高 | `service_tier: fast`，约 2.5 倍速，2 倍价格，仅 GPT-6.1 Terra、GPT-6 Luna | `https://api.openai.com/v1` |
| Anthropic Claude | `claude-sonnet-5-5` | **关闭** / 低 / 中 / 高 / 很高 / 最高 | `speed: fast`，仅 Opus 5.5、Fable 5.2、Mythos 5.2 | `https://api.anthropic.com/v1`（Messages API） |
| Google Gemini | `gemini-4-hydrogen` | **低** / 中 / 高 / 很高（关不掉） | 无 | `https://generativelanguage.googleapis.com/v1beta/openai` |
| xAI Grok | `grok-4.7` | **低** / 中 / 高 / 很高（关不掉） | 无 | `https://api.x.ai/v1` |
| DeepSeek | `deepseek-flash` | **关闭** / 低 / 高 / 最高 | 无 | `https://api.deepseek.com` |
| 通义千问 Qwen | `qwen3.8-flash` | **关闭** / 低 / 中 / 很高 | 无 | 中国 `dashscope.aliyuncs.com` / 国际 `dashscope-intl.aliyuncs.com`（`/compatible-mode/v1`） |
| Kimi | `kimi-k3.1-pro-highspeed` | **低** / 高 / 最高（关不掉） | 开：`kimi-k3.1-pro-highspeed`，约 2～3 倍速，2 倍价格；关：`kimi-k3.1-pro`。默认跟着模型名，默认模型是高速版所以开着 | 中国 `api.moonshot.cn/v1` / 国际 `api.moonshot.ai/v1` |
| MiniMax | `MiniMax-M4` | **低** / 中 / 高 / 很高 / 最高（关不掉） | 无 | 中国 `api.minimax.cn/v1`（旧域名 `api.minimaxi.com`）/ 国际 `api.minimax.io/v1` |

- **思考预算**：翻译讲究快，默认选最快的一档：能关的关掉，关不掉的用最低档。各家的写法不一样，扩展会换成对应的参数：
  OpenAI、Grok、Gemini、Kimi、MiniMax 用 `reasoning_effort`，Claude 用 `output_config.effort`（关闭时 Sonnet 5.5 用 `thinking: between_tools`），
  DeepSeek 关闭用 `thinking`、开启用 `reasoning_effort`，通义千问用 `enable_thinking` 加 `thinking_budget`。
  所选档位当前模型不支持时会换成能用的写法：有的退一档（例如 Claude Opus 5.5 关不掉思考，选「关闭」按「低」发送），
  有的不发（例如 `grok-4.20` 系列不发思考强度）。部分说明会跟着设置页填的模型变
- 每家都有「不指定」一档：不发任何思考参数，由服务端决定。用代理、中转或者模型不认这些参数（报 400）时选它
- **Fast 模式**：只有官方提供提速方式的服务才显示开关，价格一般是标准的 2 倍；当前模型不支持时不发这个参数。Grok、Gemini 只有「优先处理」队列（`service_tier: priority`），不算提速，没有加
- Claude 默认用 Sonnet 5.5 兼顾质量和速度（它不支持 Fast 模式）；整页翻译量大时可以换成更快更便宜的 `claude-haiku-5-5`，要最好的质量就换 `claude-opus-5-5`
- Grok 4.7 官方文档只列了 Responses API，扩展用的 Chat Completions 接口能否调用没有写明；用不了时把模型换成 `grok-4.20-0309-non-reasoning`
- 通义千问的 Qwen3.8-Flash-Next 是开源权重，阿里云上对应的托管模型就是 `qwen3.8-flash`
- 通义千问、Kimi、MiniMax 的中国站和国际站 Key 不通用，接口地址要选和 Key 对应的那个
- 设置页「高级」里的「附加请求参数」会合并进请求体，同名字段覆盖思考预算、Fast 模式生成的字段；附加参数里写了这家控制思考的字段（比如 `reasoning_effort`、`thinking`，Gemini 的 `extra_body.google.thinking_config`）时，思考预算这一项不再生成字段，以附加参数为准。留空用默认值（只有 MiniMax 默认带 `{"reasoning_split":true}`），填 `{}` 表示不附加额外参数（思考预算、Fast 模式照常生效）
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
  pages/               侧边栏、设置页
```

## 已知限制

- Chrome 内置页面（`chrome://`）、Chrome 网上应用店等页面不能注入脚本，无法使用
- 网页翻译不处理 iframe 里的内容和网页组件 Shadow DOM 里的文字；代码块（`<pre>`）、输入框、按钮、标了 `translate="no"` 的内容不翻译
- 从网页内容脚本（划词工具栏 / 悬浮球）打开原生侧边栏仍受部分 Chrome 版本手势策略限制；打不开时文字已经放进侧边栏了，点一下浏览器右上角扩展图标即可直接展开
- 「仅译文」模式下被隐藏的段落里的链接点不到，需要时切回「双语对照」

## 许可证

本项目以 [GNU 通用公共许可证第 3 版（GPL-3.0）](LICENSE) 发布：可以自由使用、修改和分发，但分发修改后的版本时必须同样以 GPL-3.0 公开完整源码。
