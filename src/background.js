import { PROVIDERS, resolveModel } from './lib/providers.js';
import { LANGUAGES } from './lib/languages.js';
import { TASKS } from './lib/prompts.js';
import { isConfigured, loadSettings, saveSettings } from './lib/settings.js';
import { runTask } from './lib/tasks.js';
import { sendToTab } from './lib/tabs.js';

chrome.runtime.onInstalled.addListener(({ reason }) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'translate-selection', title: '翻译“%s”', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'sidepanel-selection', title: '在侧边栏中处理“%s”', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'toggle-page', title: '翻译此页面 / 显示原文', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'open-sidepanel', title: '打开侧边栏', contexts: ['page'] });
  });
  if (reason === 'install') chrome.runtime.openOptionsPage();
});

// 侧边栏要处理的文字先放进 session 存储，侧边栏打开后（或已经开着时）从那里取
function queueSidePanelInput(text, task) {
  return chrome.storage.session.set({ pendingInput: { text, task, at: Date.now() } });
}

// sidePanel.open 必须在用户操作的回调里同步调用，前面不能有 await
function openSidePanel(windowId) {
  return chrome.sidePanel.open({ windowId }).catch((error) => console.warn('[OmniTranslate] 打不开侧边栏', error.message));
}

// 右键菜单和快捷键没有界面可以报错：失败时在工具栏图标上显示「!」，鼠标停在图标上能看到原因
async function sendWithFeedback(tabId, message) {
  const result = await sendToTab(tabId, message);
  if (!result?.error) return;
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#d14343' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: '!' }).catch(() => {});
  chrome.action.setTitle({ tabId, title: `OmniTranslate：${result.error}` }).catch(() => {});
  setTimeout(() => {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    chrome.action.setTitle({ tabId, title: 'OmniTranslate' }).catch(() => {});
  }, 5000);
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  switch (info.menuItemId) {
    case 'translate-selection':
      if (tab?.id !== undefined) sendWithFeedback(tab.id, { type: 'runAction', action: 'translate', text: info.selectionText });
      break;
    case 'sidepanel-selection':
      queueSidePanelInput(info.selectionText ?? '', 'translate');
      if (tab) openSidePanel(tab.windowId);
      break;
    case 'toggle-page':
      if (tab?.id !== undefined) sendWithFeedback(tab.id, { type: 'togglePage' });
      break;
    case 'open-sidepanel':
      if (tab) openSidePanel(tab.windowId);
      break;
  }
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (!tab) return;
  if (command === 'open-side-panel') openSidePanel(tab.windowId);
  if (command === 'toggle-page-translation' && tab.id !== undefined) sendWithFeedback(tab.id, { type: 'togglePage' });
});

// 设置变了通知各标签页的内容脚本重新取设置（它们拿到的版本里没有 API Key）。
// 连续保存（设置页边打字边存）合并成一次
let broadcastTimer = null;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(async () => {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, { type: 'configChanged' }).catch(() => {});
    }
  }, 300);
});

// 给内容脚本的设置：去掉 API Key，只说哪些服务配好了
function contentConfig(settings) {
  const { providers, ...rest } = settings;
  return {
    settings: rest,
    languages: LANGUAGES,
    tasks: TASKS,
    providers: PROVIDERS.map((p) => ({
      id: p.id,
      name: p.name,
      model: resolveModel(p, providers[p.id]),
      configured: isConfigured(settings, p.id),
    })),
  };
}

// 内容脚本只能改这几项设置
const CONTENT_WRITABLE = new Set(['targetLang', 'pageMode', 'activeProvider']);

const handlers = {
  async getConfig() {
    return contentConfig(await loadSettings());
  },
  async saveSettings({ patch }) {
    const allowed = Object.fromEntries(Object.entries(patch ?? {}).filter(([k]) => CONTENT_WRITABLE.has(k)));
    await saveSettings(allowed);
    return { ok: true };
  },
  openSidePanel({ text, task }, sender) {
    queueSidePanelInput(text ?? '', task ?? 'translate');
    // 内容脚本里的点击能不能算作用户操作要看 Chrome 版本，打不开时让页面提示用户点工具栏图标
    return chrome.sidePanel.open({ windowId: sender.tab.windowId }).then(() => ({ ok: true }), (e) => ({ error: e.message }));
  },
  async openOptions() {
    await chrome.runtime.openOptionsPage();
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = handlers[message?.type];
  if (!handler) return false;
  Promise.resolve()
    .then(() => handler(message, sender))
    .then(sendResponse, (error) => sendResponse({ error: error.message ?? String(error) }));
  return true;
});

// 内容脚本通过长连接执行任务：结果分段推回去，连接断开（关掉结果卡片、恢复原文）就中止请求。
// 往连接里发消息也会让 Service Worker 保持活动，长回复不会被中途回收；
// 模型只在思考、还没有正文的时候，收到流里的任何数据也每 10 秒发一次 alive
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'task') return;
  const controller = new AbortController();
  let closed = false;
  port.onDisconnect.addListener(() => {
    closed = true;
    controller.abort();
  });
  const post = (message) => {
    if (!closed) port.postMessage(message);
  };

  port.onMessage.addListener(async (message) => {
    if (message?.type !== 'run') return;
    const request = message.request ?? {};
    const isPage = request.task === 'page';

    // 流式结果最多每 60ms 推一次；整页翻译只推进度，内容等整批完成再解析
    let latest = '';
    let timer = null;
    const flush = () => {
      timer = null;
      post(isPage ? { type: 'progress', chars: latest.length } : { type: 'update', text: latest });
    };
    const onText = (text) => {
      latest = text;
      if (!timer) timer = setTimeout(flush, isPage ? 1000 : 60);
    };
    let lastAlive = Date.now();
    const onActivity = () => {
      if (Date.now() - lastAlive < 10000) return;
      lastAlive = Date.now();
      post({ type: 'alive' });
    };

    try {
      const result = await runTask(request, {
        signal: controller.signal,
        onMeta: (meta) => post({ type: 'meta', ...meta }),
        onText,
        onActivity,
      });
      clearTimeout(timer);
      post({ type: 'done', ...result });
    } catch (error) {
      clearTimeout(timer);
      if (error.code !== 'ABORT') post({ type: 'error', message: error.message ?? String(error), code: error.code ?? 'HTTP' });
    }
  });
});
