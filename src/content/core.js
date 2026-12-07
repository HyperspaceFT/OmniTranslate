// 内容脚本的公共部分：和后台通信、设置缓存、界面宿主（Shadow DOM）和样式。
// 内容脚本不能用 ES Module，几个文件按 manifest 里的顺序加载，通过 globalThis.__omniTranslate 共享
(() => {
  if (globalThis.__omniTranslate) return;
  // SVG、XML 文件等不是 HTML 的文档不处理（建不了界面宿主）
  if (!(document.documentElement instanceof HTMLElement)) return;
  const OT = (globalThis.__omniTranslate = {});

  const STALE_MESSAGE = '扩展已更新或重新加载，请刷新页面后再用';
  const configListeners = new Set();

  // 扩展重新加载后旧的内容脚本还留在页面里。后台重新注入前会先调 dispose 把旧的清掉：
  // 页面上的事件监听都挂在 OT.signal 上，一起移除
  const lifetime = new AbortController();
  const disposers = [];
  OT.signal = lifetime.signal;
  OT.onDispose = (fn) => disposers.push(fn);
  OT.dispose = () => {
    lifetime.abort();
    for (const fn of disposers) {
      try {
        fn();
      } catch {
        // 清理尽力而为
      }
    }
    host?.remove();
    if (globalThis.__omniTranslate === OT) delete globalThis.__omniTranslate;
  };

  // 扩展重新加载后，旧页面里的内容脚本还在，但已经和扩展断开
  OT.contextValid = () => {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  };

  function staleError() {
    return Object.assign(new Error(STALE_MESSAGE), { code: 'STALE' });
  }

  OT.send = async (message) => {
    if (!OT.contextValid()) throw staleError();
    const response = await chrome.runtime.sendMessage(message);
    if (response?.error) throw new Error(response.error);
    return response;
  };

  // { settings, languages, tasks, providers }，settings 里没有 API Key
  OT.config = null;
  OT.loadConfig = async () => {
    try {
      OT.config = await OT.send({ type: 'getConfig' });
      for (const listener of configListeners) listener(OT.config);
    } catch (error) {
      console.warn('[OmniTranslate]', error.message);
    }
    return OT.config;
  };
  OT.onConfig = (listener) => configListeners.add(listener);
  OT.ready = OT.loadConfig();
  // 设置变了由后台发 configChanged 通知（见 background.js），这里不监听 chrome.storage.onChanged：
  // 那样每次保存都会把带 API Key 的完整设置、侧边栏历史记录推给每个网页里的内容脚本

  OT.languageLabel = (code) => OT.config?.languages.find((l) => l.code === code)?.label ?? code;

  // 当前用哪个服务（网页翻译可以单独指定）
  OT.providerFor = (task) => {
    const s = OT.config?.settings;
    if (!s) return null;
    const id = (task === 'page' && s.pageProvider) || s.activeProvider;
    return OT.config.providers.find((p) => p.id === id) ?? null;
  };

  // 通过长连接在后台执行任务。返回 { promise, cancel }；promise 结果是 { text, segments? }
  OT.runTask = (request, { onMeta, onUpdate } = {}) => {
    let port = null;
    let settle = null;
    const promise = new Promise((resolve, reject) => {
      let finished = false;
      let ping = null;
      settle = (ok, value) => {
        if (finished) return;
        finished = true;
        clearInterval(ping);
        try {
          port?.disconnect();
        } catch {
          // 已经断开
        }
        (ok ? resolve : reject)(value);
      };
      if (!OT.contextValid()) {
        settle(false, staleError());
        return;
      }
      try {
        port = chrome.runtime.connect({ name: 'task' });
      } catch {
        settle(false, staleError());
        return;
      }
      port.onMessage.addListener((message) => {
        if (message.type === 'meta') onMeta?.(message);
        else if (message.type === 'update') onUpdate?.(message.text);
        else if (message.type === 'done') settle(true, message);
        else if (message.type === 'error') settle(false, Object.assign(new Error(message.message), { code: message.code }));
      });
      port.onDisconnect.addListener(() => {
        const reason = OT.contextValid() ? '和扩展后台的连接断开了，请重试' : STALE_MESSAGE;
        settle(false, Object.assign(new Error(reason), { code: OT.contextValid() ? 'DISCONNECTED' : 'STALE' }));
      });
      // 首个字节来得慢时（思考型模型）定时发心跳，让后台 Service Worker 保持活动
      ping = setInterval(() => {
        try {
          port.postMessage({ type: 'ping' });
        } catch {
          // 连接已断开，onDisconnect 会处理
        }
      }, 20000);
      port.postMessage({ type: 'run', request });
    });
    return {
      promise,
      cancel: () => settle?.(false, Object.assign(new Error('已取消'), { code: 'ABORT' })),
    };
  };

  OT.copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // http 页面没有 navigator.clipboard，或页面权限策略不允许，退回 execCommand
    }
    const selection = window.getSelection();
    const saved = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.documentElement.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } finally {
      area.remove();
      if (saved) {
        selection.removeAllRanges();
        selection.addRange(saved);
      }
    }
    return ok;
  };

  // 本扩展插进页面的节点：界面宿主和网页翻译的译文
  OT.isOwnNode = (node) => {
    const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    return Boolean(el?.closest?.('omni-tr, omni-translate-ui'));
  };

  OT.icon = (name, size) => globalThis.OmniIcons.create(name, size);

  OT.el = (tag, props = {}, children = []) => {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? '' : value);
    }
    el.append(...[children].flat().filter(Boolean));
    return el;
  };

  // 界面都放在一个 closed Shadow DOM 里，和网页的样式互不影响
  let host = null;
  let root = null;
  OT.host = () => {
    if (host?.isConnected) return { host, root };
    if (!host) {
      host = document.createElement('omni-translate-ui');
      host.style.cssText = 'all: initial !important; position: fixed !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; z-index: 2147483647 !important; display: block !important;';
      root = host.attachShadow({ mode: 'closed' });
      // adoptedStyleSheets 不受网页 CSP 的 style-src 限制
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(UI_CSS);
      root.adoptedStyleSheets = [sheet];
    }
    document.documentElement.append(host);
    return { host, root };
  };

  let toastTimer = null;
  OT.toast = (message, duration = 2600) => {
    const { root } = OT.host();
    root.querySelector('.toast')?.remove();
    const el = OT.el('div', { class: 'ot toast', role: 'status', text: message });
    root.append(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.remove(), duration);
  };

  // 后台发给标签页的消息，各模块往 OT.handlers 里注册
  OT.handlers = {
    configChanged: () => OT.loadConfig().then(() => ({ ok: true })),
  };
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const handler = OT.handlers[message?.type];
    if (!handler) return false;
    Promise.resolve()
      .then(() => handler(message))
      .then(sendResponse, (error) => sendResponse({ error: error.message }));
    return true;
  });

  const UI_CSS = `
:host {
  --bg: #ffffff;
  --bg-soft: #f6f7f9;
  --fg: #1d2129;
  --muted: #6b7280;
  --border: rgba(15, 23, 42, 0.12);
  --hover: rgba(15, 23, 42, 0.06);
  --accent: #4f5bd5;
  --accent-soft: rgba(79, 91, 213, 0.12);
  --accent-fg: #ffffff;
  --danger: #d14343;
  --ok: #1f9d6b;
  --shadow: 0 12px 32px rgba(15, 23, 42, 0.18), 0 2px 6px rgba(15, 23, 42, 0.08);
}
@media (prefers-color-scheme: dark) {
  :host {
    --bg: #1f2126;
    --bg-soft: #272a31;
    --fg: #e6e8ec;
    --muted: #9aa1ad;
    --border: rgba(255, 255, 255, 0.12);
    --hover: rgba(255, 255, 255, 0.08);
    --accent: #8b95f7;
    --accent-soft: rgba(139, 149, 247, 0.16);
    --accent-fg: #14161b;
    --danger: #f07a7a;
    --ok: #4cc79a;
    --shadow: 0 12px 32px rgba(0, 0, 0, 0.5), 0 2px 6px rgba(0, 0, 0, 0.3);
  }
}
* { box-sizing: border-box; }
.ot {
  font: 13px/1.5 system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  color: var(--fg);
  letter-spacing: normal;
  text-align: left;
  -webkit-font-smoothing: antialiased;
}
[hidden] { display: none !important; }
button { all: unset; box-sizing: border-box; cursor: pointer; }
button:focus-visible, select:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
svg { flex: none; display: block; }
@keyframes ot-pop { from { opacity: 0; transform: translateY(4px) scale(0.98); } }
@keyframes ot-blink { 50% { opacity: 0; } }
@keyframes ot-pulse { 50% { opacity: 0.35; } }

/* 划词工具栏 */
.toolbar {
  position: fixed;
  display: flex;
  align-items: center;
  gap: 1px;
  padding: 3px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow);
  animation: ot-pop 0.12s ease-out;
  user-select: none;
}
.toolbar button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border-radius: 7px;
  font-size: 12.5px;
  white-space: nowrap;
  color: var(--fg);
}
.toolbar button.icon-only { padding: 0 6px; }
.toolbar button:hover { background: var(--hover); }
.toolbar button svg { color: var(--accent); }
.toolbar button.done svg { color: var(--ok); }
.toolbar .sep { width: 1px; height: 16px; margin: 0 3px; background: var(--border); }

/* 结果卡片 */
.card {
  position: fixed;
  width: 420px;
  max-width: calc(100vw - 24px);
  display: flex;
  flex-direction: column;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
  overflow: hidden;
  animation: ot-pop 0.14s ease-out;
}
.card-head {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 6px 6px 8px;
  border-bottom: 1px solid var(--border);
  cursor: grab;
  user-select: none;
}
.card-head.dragging { cursor: grabbing; }
.tabs { display: flex; flex-wrap: wrap; gap: 2px; flex: 1; }
.tab {
  padding: 3px 9px;
  border-radius: 6px;
  font-size: 12.5px;
  color: var(--muted);
}
.tab:hover { background: var(--hover); color: var(--fg); }
.tab.active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.icon-btn {
  width: 28px;
  height: 28px;
  display: inline-grid;
  place-items: center;
  border-radius: 7px;
  color: var(--muted);
}
.icon-btn:hover { background: var(--hover); color: var(--fg); }
.card-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px 0;
  font-size: 12px;
  color: var(--muted);
  min-height: 30px;
}
.card-meta .model { margin-left: auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 60%; }
select {
  font: inherit;
  font-size: 12px;
  color: var(--fg);
  background: var(--bg-soft);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 2px 4px;
  cursor: pointer;
}
.card-source {
  margin: 8px 12px 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--bg-soft);
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-body {
  padding: 10px 12px 12px;
  overflow: auto;
  font-size: 14px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
  cursor: text;
  min-height: 48px;
}
.card-body.md { white-space: normal; }
.card-body.streaming::after {
  content: "▍";
  color: var(--accent);
  animation: ot-blink 1s steps(2) infinite;
}
.card-body.waiting::after { content: "思考中…"; color: var(--muted); font-size: 13px; animation: ot-pulse 1.4s ease-in-out infinite; }
.md p, .md ul, .md ol, .md blockquote, .md pre { margin: 0 0 0.6em; }
.md > :last-child { margin-bottom: 0; }
.md ul, .md ol { padding-left: 1.4em; }
.md li { margin: 0.15em 0; }
.md h3, .md h4, .md h5, .md h6 { margin: 0.4em 0 0.3em; font-size: 14px; }
.md blockquote { padding-left: 10px; border-left: 3px solid var(--border); color: var(--muted); }
.md code { font-family: ui-monospace, Consolas, monospace; font-size: 12.5px; background: var(--hover); padding: 0 4px; border-radius: 4px; }
.md pre { background: var(--bg-soft); padding: 8px 10px; border-radius: 6px; overflow: auto; }
.md pre code { background: none; padding: 0; }
.md hr { border: 0; border-top: 1px solid var(--border); }
.card-error { color: var(--danger); white-space: normal; font-size: 13px; }
.card-error .btn { margin-top: 8px; }
.card-foot {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 5px 6px;
  border-top: 1px solid var(--border);
}
.btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  font-size: 12.5px;
  color: var(--fg);
}
.btn:hover { background: var(--hover); }
.btn.primary { background: var(--accent); color: var(--accent-fg); }
.btn.primary:hover { filter: brightness(1.08); }
.btn.done svg { color: var(--ok); }
.status { margin-left: auto; padding-right: 6px; font-size: 12px; color: var(--muted); white-space: nowrap; }

/* 网页翻译状态 */
.pill {
  position: fixed;
  right: 16px;
  bottom: 16px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 999px;
  box-shadow: var(--shadow);
  animation: ot-pop 0.14s ease-out;
  user-select: none;
}
.pill .label { display: flex; align-items: center; gap: 7px; padding: 0 8px 0 8px; font-size: 12.5px; white-space: nowrap; }
.pill .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); }
.pill .dot.busy { background: var(--accent); animation: ot-pulse 1s ease-in-out infinite; }
.pill .dot.error { background: var(--danger); }
.pill .btn { height: 28px; border-radius: 999px; }
.pill .icon-btn { border-radius: 50%; }
.pill.collapsed { padding: 0; }
.pill.collapsed .bubble {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  color: var(--accent);
}
.pill.collapsed .bubble.busy { animation: ot-pulse 1s ease-in-out infinite; }

.toast {
  position: fixed;
  left: 50%;
  bottom: 28px;
  transform: translateX(-50%);
  max-width: min(480px, calc(100vw - 32px));
  padding: 9px 14px;
  border-radius: 9px;
  background: var(--fg);
  color: var(--bg);
  font-size: 13px;
  box-shadow: var(--shadow);
  animation: ot-pop 0.14s ease-out;
}
`;
})();
