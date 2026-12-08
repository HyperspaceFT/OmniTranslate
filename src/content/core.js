// 内容脚本的公共部分：和后台通信、设置缓存、界面宿主（Shadow DOM）、自定义下拉菜单和统一样式。
// 内容脚本不能用 ES Module，几个文件按 manifest 里的顺序加载，通过 globalThis.__omniTranslate 共享
(() => {
  if (globalThis.__omniTranslate) return;
  // SVG、XML 文件等不是 HTML 的文档不处理（建不了界面宿主）
  if (!(document.documentElement instanceof HTMLElement)) return;
  const OT = (globalThis.__omniTranslate = {});

  const STALE_MESSAGE = '扩展已更新或重新加载，请刷新页面后再用';
  const configListeners = new Set();
  const pageStateListeners = new Set();
  const menuListeners = new Set();

  // 扩展重新加载后旧的内容脚本还留在页面里。后台重新注入前会先调 dispose 把旧的清掉：
  // 页面上的事件监听都挂在 OT.signal 上，一起移除
  const lifetime = new AbortController();
  const disposers = [];
  OT.signal = lifetime.signal;
  OT.onDispose = (fn) => disposers.push(fn);
  OT.dispose = () => {
    OT.closeMenu?.();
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

  function applyConfig(next) {
    if (!next) return OT.config;
    OT.config = next;
    for (const listener of configListeners) listener(OT.config);
    return OT.config;
  }

  // { settings, languages, tasks, providers, modelCatalog, activeSelection, pageSelection }，不含 API Key
  OT.config = null;
  OT.loadConfig = async () => {
    try {
      applyConfig(await OT.send({ type: 'getConfig' }));
    } catch (error) {
      console.warn('[OmniTranslate]', error.message);
    }
    return OT.config;
  };
  OT.updateSettings = async (patch) => {
    const res = await OT.send({ type: 'saveSettings', patch });
    if (res?.config) applyConfig(res.config);
    return OT.config;
  };
  OT.toggleSiteSetting = async (key, on) => {
    const res = await OT.send({ type: 'toggleSiteSetting', key, on });
    if (res?.config) applyConfig(res.config);
    return OT.config;
  };
  OT.onConfig = (listener) => configListeners.add(listener);
  OT.ready = OT.loadConfig();
  // 设置变了由后台发 configChanged 通知（见 background.js），这里不监听 chrome.storage.onChanged：
  // 那样每次保存都会把带 API Key 的完整设置、侧边栏历史记录推给每个网页里的内容脚本

  OT.pageState = { active: false, mode: 'bilingual', total: 0, done: 0, failed: 0, busy: false, error: null, fatalCode: null };
  OT.onPageState = (listener) => pageStateListeners.add(listener);
  // 同步当前标签页的整页翻译状态给已打开的侧边栏：进度变化合并节流，关键状态切换立即发
  let stateSyncTimer = null;
  let lastSyncedKey = '';
  const pushPageState = () => {
    stateSyncTimer = null;
    if (!OT.contextValid()) return;
    try {
      chrome.runtime.sendMessage({ type: 'pageStateChanged', state: OT.pageState }).catch(() => {});
    } catch {
      // 扩展已重载或当前无监听者时忽略
    }
  };
  OT.onDispose(() => {
    clearTimeout(stateSyncTimer);
    stateSyncTimer = null;
  });
  OT.emitPageState = (next) => {
    OT.pageState = next;
    for (const listener of pageStateListeners) listener(next);
    const key = `${next.active}|${next.mode}|${next.busy}|${next.failed > 0}|${next.error ?? ''}`;
    if (key !== lastSyncedKey) {
      lastSyncedKey = key;
      clearTimeout(stateSyncTimer);
      pushPageState();
    } else if (!stateSyncTimer) {
      stateSyncTimer = setTimeout(pushPageState, 250);
    }
  };

  OT.languageLabel = (code) => OT.config?.languages.find((l) => l.code === code)?.label ?? code;

  OT.findModelInfo = (providerId, modelId) => {
    const items = OT.config?.modelCatalog?.items ?? [];
    const hit = items.find((m) => m.providerId === providerId && m.id === modelId);
    if (hit) return hit;
    for (const sel of [OT.config?.activeSelection, OT.config?.pageSelection]) {
      if (sel && sel.providerId === providerId && sel.model === modelId) {
        return {
          id: sel.model,
          providerId: sel.providerId,
          providerName: sel.providerName,
          supportsFast: sel.supportsFast,
          defaultFast: sel.fast,
          fastVariantOn: sel.fastVariantOn ?? sel.model,
          fastVariantOff: sel.fastVariantOff ?? sel.model,
          fastNote: sel.fastNote,
          supportsReasoning: sel.supportsReasoning,
          reasoningLevels: sel.reasoningLevels,
          defaultReasoning: sel.reasoning,
          reasoningNote: sel.reasoningNote,
          configured: sel.configured,
        };
      }
    }
    return null;
  };

  // 当前用哪个服务（网页翻译可以单独指定）
  OT.providerFor = (task) => {
    if (!OT.config) return null;
    const sel = task === 'page' ? OT.config.pageSelection : OT.config.activeSelection;
    if (sel) return { id: sel.providerId, name: sel.providerName, model: sel.displayModel, configured: sel.configured };
    const s = OT.config.settings;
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

  // 可见区域大小（不含滚动条）
  OT.viewWidth = () => document.documentElement.clientWidth || window.innerWidth;
  OT.viewHeight = () => document.documentElement.clientHeight || window.innerHeight;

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

  // ---------- 共享自定义下拉菜单（渲染在 Shadow DOM 根部，避免被容器 overflow 裁剪，也不会在 Windows 下因原生 select 触发 mouseleave） ----------

  let activeMenu = null;

  function notifyMenuChange(reason = 'dismiss') {
    const open = Boolean(activeMenu);
    for (const fn of menuListeners) fn(open, reason);
  }

  OT.hasOpenMenu = () => Boolean(activeMenu);
  OT.onMenuChange = (fn) => menuListeners.add(fn);

  OT.closeMenu = (reason = 'dismiss') => {
    if (!activeMenu) return;
    const prev = activeMenu;
    activeMenu = null;
    prev.cleanup();
    prev.el.remove();
    prev.anchor?.classList.remove('open');
    prev.onClose?.(reason);
    notifyMenuChange(reason);
  };

  // 提前注册 Escape 监听（早于 selection.js / dock.js），确保按 Esc 时先关闭展开的下拉菜单而不是直接关掉整张卡片
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && activeMenu) {
      event.stopImmediatePropagation();
      OT.closeMenu();
    }
  }, { capture: true, signal: OT.signal });

  OT.openMenu = (anchor, { groups = [], items = [], footer = null, minWidth = 176, align = 'left', onSelect, onClose } = {}) => {
    // 再次点击同一个触发按钮则关闭
    if (activeMenu && activeMenu.anchor === anchor) {
      OT.closeMenu();
      return null;
    }
    OT.closeMenu();
    const { host: uiHost, root: uiRoot } = OT.host();

    const menu = OT.el('div', { class: 'ot menu', role: 'listbox' });
    menu.style.minWidth = `${minWidth}px`;
    const list = OT.el('div', { class: 'menu-list' });

    const normalizedGroups = groups.length ? groups : [{ title: '', items }];
    for (const group of normalizedGroups) {
      if (!group.items?.length) continue;
      if (group.title) {
        const header = OT.el('div', { class: 'menu-group' }, [
          group.dot !== undefined ? OT.el('span', { class: `menu-dot${group.dot ? ' on' : ''}` }) : null,
          OT.el('span', { text: group.title }),
        ]);
        list.append(header);
      }
      for (const item of group.items) {
        const btn = OT.el('button', {
          class: `menu-item${item.active ? ' active' : ''}`,
          role: 'option',
          'aria-selected': item.active ? 'true' : 'false',
          title: item.title ?? item.label,
          onclick: () => {
            OT.closeMenu('select');
            onSelect?.(item);
          },
        }, [
          OT.el('span', { class: 'menu-item-label', text: item.label }),
          item.fast ? OT.el('span', { class: 'menu-tag', title: '支持 Fast 模式' }, OT.icon('zap', 11)) : null,
          item.badge ? OT.el('span', { class: 'menu-badge', text: item.badge }) : null,
          item.active ? OT.el('span', { class: 'menu-check' }, OT.icon('check', 13)) : null,
        ]);
        list.append(btn);
      }
    }
    menu.append(list);

    if (footer) {
      const foot = OT.el('div', { class: 'menu-foot' }, [
        OT.el('button', {
          class: 'menu-foot-btn',
          onclick: () => {
            OT.closeMenu();
            footer.onClick?.();
          },
        }, [footer.icon ? OT.icon(footer.icon, 13) : null, footer.label]),
      ]);
      menu.append(foot);
    }

    menu.addEventListener('mousedown', (event) => event.preventDefault());
    uiRoot.append(menu);
    anchor.classList.add('open');

    // 计算位置：优先向下展开，空间不足时向上展开，并限制在可视区内
    const rect = anchor.getBoundingClientRect();
    const vw = OT.viewWidth();
    const vh = OT.viewHeight();
    const box = menu.getBoundingClientRect();
    const menuW = Math.min(Math.max(box.width, minWidth), vw - 16);
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;

    let left = align === 'right' ? rect.right - menuW : rect.left;
    left = Math.max(8, Math.min(left, vw - menuW - 8));
    menu.style.left = `${left}px`;
    menu.style.width = `${menuW}px`;

    if (spaceBelow >= Math.min(box.height, 220) || spaceBelow >= spaceAbove) {
      menu.style.top = `${rect.bottom + 6}px`;
      menu.style.maxHeight = `${Math.max(140, Math.min(340, spaceBelow))}px`;
    } else {
      menu.style.bottom = `${vh - rect.top + 6}px`;
      menu.style.maxHeight = `${Math.max(140, Math.min(340, spaceAbove))}px`;
    }

    // 把当前选中的项滚到视野内
    const currentItem = list.querySelector('.menu-item.active');
    if (currentItem) currentItem.scrollIntoView({ block: 'nearest' });

    const ac = new AbortController();
    const onDocDown = (event) => {
      if (!event.composedPath().includes(uiHost)) OT.closeMenu();
    };
    const onRootDown = (event) => {
      const path = event.composedPath();
      if (!path.includes(menu) && !path.includes(anchor)) OT.closeMenu();
    };
    const onResize = () => OT.closeMenu();

    document.addEventListener('mousedown', onDocDown, { capture: true, signal: ac.signal });
    uiRoot.addEventListener('mousedown', onRootDown, { capture: true, signal: ac.signal });
    window.addEventListener('resize', onResize, { passive: true, signal: ac.signal });

    activeMenu = { anchor, el: menu, onClose, cleanup: () => ac.abort() };
    notifyMenuChange();
    return menu;
  };

  // 按服务分组打开「已启用模型」下拉菜单
  OT.openModelMenu = (anchor, { currentProviderId, currentModel, align = 'right', onSelect }) => {
    const catalog = OT.config?.modelCatalog;
    const groups = (catalog?.groups ?? []).map((g) => ({
      title: g.configured ? g.providerName : `${g.providerName}（未配置 Key）`,
      dot: g.configured,
      items: g.models.map((m) => ({
        value: m.id,
        label: m.id,
        providerId: g.providerId,
        modelInfo: m,
        fast: m.supportsFast,
        active: g.providerId === currentProviderId && m.id === currentModel,
      })),
    }));
    // 当前选中的模型不在已启用列表里时补显示在顶部，避免看不出当前模型
    const hasCurrent = groups.some((g) => g.items.some((i) => i.active));
    if (!hasCurrent && currentProviderId && currentModel) {
      const info = OT.findModelInfo(currentProviderId, currentModel);
      groups.unshift({
        title: '当前使用',
        dot: Boolean(info?.configured),
        items: [{
          value: currentModel,
          label: currentModel,
          providerId: currentProviderId,
          modelInfo: info,
          fast: Boolean(info?.supportsFast),
          active: true,
        }],
      });
    }
    return OT.openMenu(anchor, {
      groups,
      minWidth: 236,
      align,
      footer: {
        label: '管理启用模型',
        icon: 'settings',
        onClick: () => OT.send({ type: 'openOptions' }).catch((e) => OT.toast(e.message)),
      },
      onSelect: (item) => onSelect?.(item.providerId, item.value, item.modelInfo),
    });
  };

  let toastTimer = null;
  OT.toast = (message, duration = 2600) => {
    const { root: uiRoot } = OT.host();
    uiRoot.querySelector('.toast')?.remove();
    const el = OT.el('div', { class: 'ot toast', role: 'status', text: message });
    uiRoot.append(el);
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
  --bg: rgba(255, 255, 255, 0.96);
  --bg-solid: #ffffff;
  --bg-soft: #f4f5fa;
  --bg-sunken: #eaecf4;
  --fg: #181a20;
  --muted: #667085;
  --border: rgba(15, 23, 42, 0.09);
  --border-strong: rgba(15, 23, 42, 0.16);
  --hover: rgba(99, 102, 241, 0.08);
  --accent: #6366f1;
  --accent-2: #8b5cf6;
  --accent-grad: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%);
  --accent-soft: rgba(99, 102, 241, 0.12);
  --accent-fg: #ffffff;
  --fast: #d97706;
  --fast-soft: rgba(245, 158, 11, 0.14);
  --danger: #dc2626;
  --danger-soft: rgba(220, 38, 38, 0.10);
  --ok: #10b981;
  --ok-soft: rgba(16, 185, 129, 0.14);
  --shadow: 0 14px 38px -6px rgba(15, 23, 42, 0.18), 0 3px 10px -2px rgba(15, 23, 42, 0.08);
  --shadow-sm: 0 4px 16px rgba(15, 23, 42, 0.12), 0 1px 3px rgba(15, 23, 42, 0.06);
}
@media (prefers-color-scheme: dark) {
  :host {
    --bg: rgba(25, 27, 34, 0.95);
    --bg-solid: #191b22;
    --bg-soft: #222530;
    --bg-sunken: #15171e;
    --fg: #eceef4;
    --muted: #949cb2;
    --border: rgba(255, 255, 255, 0.10);
    --border-strong: rgba(255, 255, 255, 0.18);
    --hover: rgba(129, 140, 248, 0.14);
    --accent: #818cf8;
    --accent-2: #a78bfa;
    --accent-grad: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%);
    --accent-soft: rgba(129, 140, 248, 0.18);
    --accent-fg: #ffffff;
    --fast: #fbbf24;
    --fast-soft: rgba(251, 191, 36, 0.16);
    --danger: #f87171;
    --danger-soft: rgba(248, 113, 113, 0.16);
    --ok: #34d399;
    --ok-soft: rgba(52, 211, 153, 0.16);
    --shadow: 0 18px 44px -6px rgba(0, 0, 0, 0.62), 0 4px 12px rgba(0, 0, 0, 0.36);
    --shadow-sm: 0 4px 18px rgba(0, 0, 0, 0.45);
  }
}
@media print {
  :host, .ot { display: none !important; }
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
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
svg { flex: none; display: block; }
@keyframes ot-pop { from { opacity: 0; transform: translateY(5px) scale(0.97); } }
@keyframes ot-fade { from { opacity: 0; transform: scale(0.96); } }
@keyframes ot-blink { 50% { opacity: 0; } }
@keyframes ot-pulse { 50% { opacity: 0.38; } }
@keyframes ot-ring { 0% { box-shadow: 0 0 0 0 rgba(99, 102, 241, 0.48); } 70% { box-shadow: 0 0 0 8px rgba(99, 102, 241, 0); } 100% { box-shadow: 0 0 0 0 rgba(99, 102, 241, 0); } }

/* 滚动条 */
.ot ::-webkit-scrollbar { width: 5px; height: 5px; }
.ot ::-webkit-scrollbar-track { background: transparent; }
.ot ::-webkit-scrollbar-thumb { background: var(--border-strong); border-radius: 999px; }

/* 公共小控件 */
.icon-btn {
  width: 28px;
  height: 28px;
  display: inline-grid;
  place-items: center;
  border-radius: 8px;
  color: var(--muted);
  transition: background 0.14s, color 0.14s;
}
.icon-btn:hover { background: var(--hover); color: var(--fg); }
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  padding: 0 11px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--fg);
  white-space: nowrap;
  transition: background 0.14s, color 0.14s, box-shadow 0.14s, filter 0.14s, transform 0.1s;
}
.btn:hover { background: var(--hover); }
.btn:active { transform: scale(0.98); }
.btn.subtle { background: var(--bg-soft); border: 1px solid var(--border); }
.btn.subtle:hover { border-color: var(--border-strong); background: var(--bg-sunken); }
.btn.primary {
  background: var(--accent-grad);
  color: var(--accent-fg);
  font-weight: 600;
  box-shadow: 0 3px 10px rgba(99, 102, 241, 0.28);
}
.btn.primary:hover { filter: brightness(1.06); box-shadow: 0 5px 14px rgba(99, 102, 241, 0.36); }
.btn.done svg { color: var(--ok); }

/* 迷你开关 */
.mini-switch {
  position: relative;
  width: 34px;
  height: 19px;
  border-radius: 999px;
  background: var(--bg-sunken);
  border: 1px solid var(--border-strong);
  transition: background 0.16s, border-color 0.16s;
  flex: none;
}
.mini-switch::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.28);
  transition: transform 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.mini-switch.on { background: var(--accent-grad); border-color: transparent; }
.mini-switch.on::after { transform: translateX(15px); }
.mini-switch.fast.on { background: linear-gradient(135deg, #f59e0b 0%, #ea580c 100%); }

/* 下拉触发器 */
.trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border-radius: 7px;
  background: var(--bg-solid);
  border: 1px solid var(--border);
  font-size: 12px;
  color: var(--fg);
  max-width: 100%;
  min-width: 0;
  transition: border-color 0.14s, background 0.14s, color 0.14s;
}
.trigger:hover, .trigger.open { border-color: var(--accent); background: var(--hover); }
.trigger .t-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.trigger .t-chev { color: var(--muted); transition: transform 0.15s; margin-left: auto; }
.trigger.open .t-chev { transform: rotate(180deg); color: var(--accent); }
.trigger .t-icon { color: var(--accent); }

/* 弹出下拉菜单 */
.menu {
  position: fixed;
  z-index: 20;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  box-shadow: var(--shadow);
  overflow: hidden;
  animation: ot-fade 0.12s cubic-bezier(0.2, 0.8, 0.2, 1);
  user-select: none;
}
.menu-list { overflow-y: auto; padding: 5px; flex: 1; }
.menu-group {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px 3px;
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  letter-spacing: 0.01em;
}
.menu-group:not(:first-child) { margin-top: 3px; border-top: 1px solid var(--border); padding-top: 7px; }
.menu-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--border-strong); flex: none; }
.menu-dot.on { background: var(--ok); }
.menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 8px;
  font-size: 12.5px;
  color: var(--fg);
  transition: background 0.12s, color 0.12s;
}
.menu-item:hover { background: var(--hover); }
.menu-item.active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.menu-item-label { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.menu-tag {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  background: var(--fast-soft);
  color: var(--fast);
}
.menu-badge { font-size: 11px; color: var(--muted); }
.menu-check { color: var(--accent); display: inline-grid; place-items: center; }
.menu-foot { border-top: 1px solid var(--border); padding: 4px 5px; background: var(--bg-soft); }
.menu-foot-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 8px;
  border-radius: 7px;
  font-size: 12px;
  color: var(--muted);
}
.menu-foot-btn:hover { background: var(--hover); color: var(--accent); }

/* 划词工具栏（Sider 风格胶囊栏） */
.toolbar {
  position: fixed;
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  background: var(--bg);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
  animation: ot-pop 0.13s cubic-bezier(0.2, 0.8, 0.2, 1);
  user-select: none;
}
.toolbar-logo {
  width: 24px;
  height: 24px;
  margin: 0 3px 0 2px;
  border-radius: 7px;
  background: var(--accent-grad);
  color: #fff;
  display: grid;
  place-items: center;
  box-shadow: 0 2px 6px rgba(99, 102, 241, 0.32);
  flex: none;
}
.toolbar button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  color: var(--fg);
  transition: background 0.12s, color 0.12s;
}
.toolbar button.icon-only { padding: 0 7px; }
.toolbar button:hover { background: var(--hover); color: var(--accent); }
.toolbar button svg { color: var(--accent); }
.toolbar button.done svg { color: var(--ok); }
.toolbar .sep { width: 1px; height: 16px; margin: 0 3px; background: var(--border); }

/* 划词结果卡片（Sider 风格悬浮窗） */
.card {
  position: fixed;
  z-index: 12;
  width: 452px;
  max-width: calc(100vw - 24px);
  display: flex;
  flex-direction: column;
  background: var(--bg);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 1px solid var(--border);
  border-radius: 15px;
  box-shadow: var(--shadow);
  overflow: hidden;
  animation: ot-pop 0.15s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.card-head {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 8px 8px 8px 10px;
  border-bottom: 1px solid var(--border);
  cursor: grab;
  user-select: none;
  background: var(--bg-solid);
}
.card-head.dragging { cursor: grabbing; }
.card-brand {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  background: var(--accent-grad);
  color: #fff;
  display: grid;
  place-items: center;
  flex: none;
  margin-right: 2px;
}
.tabs { display: flex; flex-wrap: wrap; gap: 2px; flex: 1; min-width: 0; }
.tab {
  padding: 4px 10px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--muted);
  transition: background 0.12s, color 0.12s;
}
.tab:hover { background: var(--hover); color: var(--fg); }
.tab.active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }

/* 划词卡片控制栏：语言 + 模型下拉 + Fast + Effort */
.card-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 12px;
  background: var(--bg-soft);
  border-bottom: 1px solid var(--border);
  user-select: none;
}
.card-controls .model-trigger { max-width: 190px; }
.card-controls .spacer { flex: 1; min-width: 4px; }
.pill-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: 7px;
  background: var(--bg-solid);
  border: 1px solid var(--border);
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  white-space: nowrap;
  transition: background 0.14s, border-color 0.14s, color 0.14s;
}
.pill-toggle:hover { border-color: var(--border-strong); color: var(--fg); }
.pill-toggle.on {
  background: var(--fast-soft);
  border-color: color-mix(in srgb, var(--fast) 45%, transparent);
  color: var(--fast);
  font-weight: 600;
}

.card-source {
  margin: 10px 12px 0;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--bg-soft);
  border-left: 2.5px solid var(--accent);
  font-size: 12px;
  line-height: 1.5;
  color: var(--muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  cursor: pointer;
}
.card-source.expanded { display: block; max-height: 96px; overflow-y: auto; }

.card-body {
  padding: 12px 14px 14px;
  overflow: auto;
  font-size: 14px;
  line-height: 1.75;
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
  cursor: text;
  min-height: 60px;
}
.card-body.md { white-space: normal; }
.card-body.streaming::after {
  content: "▍";
  color: var(--accent);
  animation: ot-blink 1s steps(2) infinite;
}
.card-body.waiting::after { content: "思考中…"; color: var(--muted); font-size: 13px; animation: ot-pulse 1.4s ease-in-out infinite; }
.md p, .md ul, .md ol, .md blockquote, .md pre { margin: 0 0 0.65em; }
.md > :last-child { margin-bottom: 0; }
.md ul, .md ol { padding-left: 1.4em; }
.md li { margin: 0.2em 0; }
.md h3, .md h4, .md h5, .md h6 { margin: 0.45em 0 0.3em; font-size: 14px; }
.md blockquote { padding-left: 10px; border-left: 3px solid var(--accent-soft); color: var(--muted); }
.md code { font-family: ui-monospace, Consolas, monospace; font-size: 12.5px; background: var(--hover); padding: 1px 5px; border-radius: 4px; }
.md pre { background: var(--bg-soft); padding: 9px 11px; border-radius: 8px; overflow: auto; }
.md pre code { background: none; padding: 0; }
.md hr { border: 0; border-top: 1px solid var(--border); }
.card-error {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--danger-soft);
  color: var(--danger);
  white-space: normal;
  font-size: 13px;
}
.card-error .btn { margin-top: 9px; }

.card-foot {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 6px 8px;
  border-top: 1px solid var(--border);
  background: var(--bg-solid);
}
.card-foot .btn { height: 28px; padding: 0 9px; font-size: 12px; }
.status { margin-left: auto; padding-right: 4px; font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 170px; }

/* ---------- 边缘悬浮球（Sider 风格） ---------- */
.dock-ball {
  position: fixed;
  z-index: 15;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
  background: var(--bg);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-sm);
  cursor: pointer;
  user-select: none;
  touch-action: none;
  transition: transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1), box-shadow 0.2s, opacity 0.2s, border-radius 0.16s;
  opacity: 0.92;
}
.dock-ball.right {
  right: 0;
  border-right: 0;
  border-radius: 999px 0 0 999px;
  padding: 4px 6px 4px 5px;
  transform: translateX(6px);
}
.dock-ball.left {
  left: 0;
  border-left: 0;
  border-radius: 0 999px 999px 0;
  padding: 4px 5px 4px 6px;
  transform: translateX(-6px);
}
.dock-ball:hover, .dock-ball.panel-open, .dock-ball.active {
  transform: translateX(0);
  opacity: 1;
  box-shadow: var(--shadow);
}
.dock-ball.dragging {
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  padding: 4px;
  transform: scale(1.06);
  opacity: 1;
  cursor: grabbing;
  transition: none;
}
.dock-orb {
  position: relative;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--accent-grad);
  color: #ffffff;
  display: grid;
  place-items: center;
  box-shadow: 0 3px 10px rgba(99, 102, 241, 0.34);
}
.dock-ball.busy .dock-orb { animation: ot-ring 1.6s ease-out infinite; }
.dock-badge {
  position: absolute;
  bottom: -1px;
  right: -1px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid var(--bg-solid);
  background: var(--ok);
}
.dock-badge.busy { background: var(--accent); animation: ot-pulse 1s ease-in-out infinite; }
.dock-badge.error { background: var(--danger); }

/* 悬浮球悬停面板 */
.dock-panel {
  position: fixed;
  z-index: 16;
  width: 312px;
  max-width: calc(100vw - 64px);
  background: var(--bg);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  border: 1px solid var(--border);
  border-radius: 16px;
  box-shadow: var(--shadow);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  user-select: none;
  animation: ot-fade 0.14s cubic-bezier(0.2, 0.8, 0.2, 1);
}
/* 透明过渡桥：鼠标从悬浮球滑到面板时不触发离开 */
.dock-panel::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  width: 16px;
}
.dock-panel.from-right::before { right: -16px; }
.dock-panel.from-left::before { left: -16px; }

.dock-head {
  display: flex;
  align-items: center;
  gap: 7px;
}
.dock-head-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-weight: 700;
  font-size: 13.5px;
}
.dock-head-logo {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  background: var(--accent-grad);
  color: #fff;
  display: grid;
  place-items: center;
}
.dock-status-pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--bg-soft);
  color: var(--muted);
  white-space: nowrap;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dock-status-pill.ok { background: var(--ok-soft); color: var(--ok); }
.dock-status-pill.busy { background: var(--accent-soft); color: var(--accent); }
.dock-status-pill.error { background: var(--danger-soft); color: var(--danger); }
.dock-head-actions { margin-left: auto; display: flex; align-items: center; gap: 2px; }

.dock-cta { width: 100%; height: 38px; border-radius: 10px; font-size: 13.5px; }
.dock-cta-row { display: flex; gap: 6px; align-items: center; }
.dock-cta-row .btn { flex: 1; height: 34px; border-radius: 9px; }

.dock-seg {
  display: flex;
  padding: 2px;
  border-radius: 9px;
  background: var(--bg-sunken);
  border: 1px solid var(--border);
}
.dock-seg button {
  flex: 1;
  padding: 4px 8px;
  border-radius: 7px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  text-align: center;
  transition: background 0.14s, color 0.14s, box-shadow 0.14s;
}
.dock-seg button.active {
  background: var(--bg-solid);
  color: var(--fg);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.10);
}

.dock-error {
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dock-error .btn { align-self: flex-start; height: 26px; font-size: 12px; }

.dock-box {
  background: var(--bg-soft);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.dock-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dock-row.col { flex-direction: column; align-items: stretch; gap: 6px; }
.dock-row-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  white-space: nowrap;
}
.dock-row-label svg.zap { color: var(--fast); }
.dock-row .trigger { flex: 0 1 182px; justify-content: space-between; height: 28px; }

.effort-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.effort-pill {
  flex: 1 0 auto;
  text-align: center;
  padding: 3px 7px;
  border-radius: 7px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--muted);
  background: var(--bg-solid);
  border: 1px solid var(--border);
  transition: background 0.12s, color 0.12s, border-color 0.12s;
}
.effort-pill:hover { border-color: var(--accent); color: var(--fg); }
.effort-pill.active {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}

.dock-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 2px;
  font-size: 12px;
  color: var(--muted);
}
.dock-foot-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
}
.dock-hide-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--muted);
  padding: 3px 6px;
  border-radius: 6px;
}
.dock-hide-btn:hover { background: var(--hover); color: var(--fg); }

/* 备用网页翻译状态条（关闭悬浮球时显示） */
.pill {
  position: fixed;
  z-index: 14;
  right: 16px;
  bottom: 16px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  background: var(--bg);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid var(--border);
  border-radius: 999px;
  box-shadow: var(--shadow);
  animation: ot-pop 0.14s ease-out;
  user-select: none;
}
.pill .label { display: flex; align-items: center; gap: 7px; padding: 0 8px; font-size: 12.5px; white-space: nowrap; }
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
  z-index: 30;
  left: 50%;
  bottom: 28px;
  transform: translateX(-50%);
  max-width: min(480px, calc(100vw - 32px));
  padding: 9px 15px;
  border-radius: 10px;
  background: var(--fg);
  color: var(--bg-solid);
  font-size: 13px;
  font-weight: 500;
  box-shadow: var(--shadow);
  animation: ot-pop 0.14s ease-out;
}
`;
})();
