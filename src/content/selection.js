// 划词工具栏和结果卡片：选中文字后弹出工具栏（翻译 / 润色 / 纠错 / 总结 / 解释 / 复制 / 侧边栏），
// 点了之后在选区旁边打开卡片，流式显示结果，可以复制、替换原文（选区在输入框里时）或重试
(() => {
  const OT = globalThis.__omniTranslate;
  if (!OT || OT.selection) return;
  OT.selection = true;

  const ACTIONS = {
    translate: { label: '翻译', icon: 'translate' },
    polish: { label: '润色', icon: 'polish' },
    grammar: { label: '纠错', icon: 'grammar' },
    summarize: { label: '总结', icon: 'summarize' },
    explain: { label: '解释', icon: 'explain' },
    copy: { label: '复制', icon: 'copy' },
    sidepanel: { label: '在侧边栏中打开', icon: 'sidepanel', iconOnly: true },
  };
  const TASK_IDS = ['translate', 'polish', 'grammar', 'summarize', 'explain'];
  const MAX_TEXT = 20000;
  const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel', '']);

  let toolbar = null;
  let card = null;
  let pointer = null;

  // 可见区域的大小，不含滚动条（innerWidth 含滚动条，贴右边放的工具栏会被滚动条压住）
  const viewWidth = () => document.documentElement.clientWidth || window.innerWidth;
  const viewHeight = () => document.documentElement.clientHeight || window.innerHeight;

  // ---------- 读取选区 ----------

  function deepActiveElement() {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
  }

  function isTextField(el) {
    if (!el) return false;
    if (el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && TEXT_INPUT_TYPES.has((el.getAttribute('type') ?? '').toLowerCase());
  }

  // 返回 { text, rect, editable }；editable 记下怎么把结果写回去
  function readSelection() {
    const active = deepActiveElement();
    if (isTextField(active)) {
      const { selectionStart: start, selectionEnd: end } = active;
      if (start === null || start === end) return null;
      const text = active.value.slice(start, end);
      if (!text.trim()) return null;
      return { text, rect: active.getBoundingClientRect(), editable: { kind: 'field', el: active, start, end, snapshot: text } };
    }
    if (active?.tagName === 'INPUT') return null; // 密码框等

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const text = selection.toString();
    if (!text.trim()) return null;
    const range = selection.getRangeAt(0);
    if (OT.isOwnNode(range.commonAncestorContainer)) return null;
    const rects = [...range.getClientRects()].filter((r) => r.width || r.height);
    const rect = rects.length ? unionRect(rects) : range.getBoundingClientRect();
    const node = range.commonAncestorContainer;
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const editableRoot = element?.isContentEditable ? element.closest('[contenteditable]') ?? element : null;
    return {
      text,
      rect,
      // snapshot 记下当时 range 里的文字，替换前用同样的方式核对（selection.toString() 的换行规则和 range 不同）
      editable: editableRoot ? { kind: 'rich', el: editableRoot, range: range.cloneRange(), snapshot: range.toString() } : null,
    };
  }

  function unionRect(rects) {
    const left = Math.min(...rects.map((r) => r.left));
    const top = Math.min(...rects.map((r) => r.top));
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  function siteDisabled() {
    const s = OT.config?.settings;
    return !s || !s.toolbarEnabled || s.disabledSites.includes(location.hostname);
  }

  // ---------- 工具栏 ----------

  function hideToolbar() {
    toolbar?.remove();
    toolbar = null;
  }

  function showToolbar(info) {
    hideToolbar();
    const actions = (OT.config.settings.toolbarActions ?? []).filter((a) => ACTIONS[a]);
    if (!actions.length) return;
    const { root } = OT.host();
    const el = OT.el('div', { class: 'ot toolbar', role: 'toolbar', 'aria-label': 'OmniTranslate' });
    let needSep = false;
    for (const id of actions) {
      const action = ACTIONS[id];
      // 复制和侧边栏跟在任务按钮后面，中间加一条分隔线
      if (!TASK_IDS.includes(id) && needSep) {
        el.append(OT.el('span', { class: 'sep' }));
        needSep = false;
      }
      if (TASK_IDS.includes(id)) needSep = true;
      const button = OT.el('button', {
        class: action.iconOnly ? 'icon-only' : undefined,
        title: action.label,
        'aria-label': action.label,
        onclick: (event) => onToolbarAction(id, info, event.currentTarget),
      }, [OT.icon(action.icon, 15), action.iconOnly ? null : action.label]);
      el.append(button);
    }
    // 按下时阻止默认行为，点按钮不会让网页的选区或输入框失去焦点
    el.addEventListener('mousedown', (event) => event.preventDefault());
    root.append(el);
    toolbar = el;

    const box = el.getBoundingClientRect();
    const anchorX = pointer?.x ?? info.rect.right;
    let left = anchorX - box.width / 2;
    let top = info.rect.top - box.height - 8;
    if (top < 8) top = Math.min(info.rect.bottom + 8, viewHeight() - box.height - 8);
    left = Math.max(8, Math.min(left, viewWidth() - box.width - 8));
    el.style.left = `${left}px`;
    el.style.top = `${Math.max(8, top)}px`;
  }

  async function onToolbarAction(id, info, button) {
    if (id === 'copy') {
      const ok = await OT.copyText(info.text);
      button.classList.add('done');
      button.replaceChildren(OT.icon(ok ? 'check' : 'close', 15), ok ? '已复制' : '复制失败');
      setTimeout(hideToolbar, 700);
      return;
    }
    hideToolbar();
    if (id === 'sidepanel') {
      OT.send({ type: 'openSidePanel', text: info.text, task: 'translate' })
        .catch(() => OT.toast('Chrome 没有允许从网页里打开侧边栏：文字已经放进去了，点浏览器工具栏上的扩展图标 → 打开侧边栏即可'));
      return;
    }
    openCard(id, info);
  }

  // ---------- 结果卡片 ----------

  function closeCard() {
    if (!card) return;
    card.handle?.cancel();
    card.el.remove();
    card = null;
  }

  function placeCard(rect) {
    const el = card.el;
    const width = Math.min(420, viewWidth() - 24);
    const left = Math.max(12, Math.min((pointer?.x ?? rect.left) - 40, viewWidth() - width - 12));
    const below = viewHeight() - rect.bottom - 20;
    const above = rect.top - 20;
    el.style.left = `${left}px`;
    if (below >= 260 || below >= above) {
      el.style.top = `${Math.min(rect.bottom + 10, viewHeight() - 180)}px`;
      el.style.bottom = '';
      el.style.maxHeight = `${Math.max(180, below)}px`;
    } else {
      el.style.top = '';
      el.style.bottom = `${viewHeight() - rect.top + 10}px`;
      el.style.maxHeight = `${Math.max(180, above)}px`;
    }
  }

  function buildCard() {
    const el = OT.el('div', { class: 'ot card', role: 'dialog', 'aria-label': 'OmniTranslate' });
    const tabs = OT.el('div', { class: 'tabs', role: 'tablist' });
    for (const id of TASK_IDS) {
      tabs.append(OT.el('button', {
        class: 'tab',
        role: 'tab',
        'data-task': id,
        text: ACTIONS[id].label,
        onclick: () => run(id),
      }));
    }
    const head = OT.el('div', { class: 'card-head' }, [
      tabs,
      OT.el('button', { class: 'icon-btn', title: '设置', 'aria-label': '设置', onclick: () => OT.send({ type: 'openOptions' }).catch((e) => OT.toast(e.message)) }, OT.icon('settings', 15)),
      OT.el('button', { class: 'icon-btn', title: '关闭（Esc）', 'aria-label': '关闭', onclick: closeCard }, OT.icon('close', 15)),
    ]);

    const langSelect = OT.el('select', { 'aria-label': '目标语言', onchange: (event) => {
      card.targetLang = event.target.value;
      OT.send({ type: 'saveSettings', patch: { targetLang: card.targetLang } }).catch(() => {});
      run(card.task);
    } });
    for (const lang of OT.config.languages) langSelect.append(OT.el('option', { value: lang.code, text: lang.label }));
    const langWrap = OT.el('label', { class: 'lang' }, ['译为 ', langSelect]);
    const model = OT.el('span', { class: 'model' });
    const meta = OT.el('div', { class: 'card-meta' }, [langWrap, model]);

    const source = OT.el('div', { class: 'card-source' });
    const body = OT.el('div', { class: 'card-body', 'aria-live': 'polite' });

    const copyBtn = OT.el('button', { class: 'btn', onclick: async () => {
      if (!card.output) return;
      const ok = await OT.copyText(card.output);
      flash(copyBtn, ok ? '已复制' : '复制失败', 'copy', '复制');
    } }, [OT.icon('copy', 15), '复制']);
    const replaceBtn = OT.el('button', { class: 'btn', title: '用结果替换选中的文字', onclick: () => {
      if (card.output && replaceSelection(card.info.editable, card.output)) closeCard();
      else OT.toast('原来选中的文字已经变了，没法替换，请复制后手动粘贴');
    } }, [OT.icon('replace', 15), '替换原文']);
    const retryBtn = OT.el('button', { class: 'btn', onclick: () => (card.running ? stop() : run(card.task)) });
    const status = OT.el('span', { class: 'status' });
    const foot = OT.el('div', { class: 'card-foot' }, [copyBtn, replaceBtn, retryBtn, status]);

    el.append(head, meta, source, body, foot);
    el.addEventListener('mousedown', (event) => {
      // 点卡片里的按钮不让网页选区丢失；正文要能选中复制，所以正文和下拉框除外
      if (!event.composedPath().some((n) => n === body || n === langSelect)) event.preventDefault();
    });
    enableDrag(head, el);
    OT.host().root.append(el);
    return { el, tabs, langWrap, langSelect, model, source, body, copyBtn, replaceBtn, retryBtn, status };
  }

  function flash(button, text, icon, restore) {
    button.classList.add('done');
    button.replaceChildren(OT.icon('check', 15), text);
    setTimeout(() => {
      button.classList.remove('done');
      button.replaceChildren(OT.icon(icon, 15), restore);
    }, 1200);
  }

  // 拖动标题栏移动卡片；拖过之后点页面其它地方不再自动关闭
  function enableDrag(handle, el) {
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.composedPath().some((n) => n instanceof HTMLButtonElement)) return;
      const box = el.getBoundingClientRect();
      const dx = event.clientX - box.left;
      const dy = event.clientY - box.top;
      handle.setPointerCapture(event.pointerId);
      handle.classList.add('dragging');
      const move = (e) => {
        el.style.left = `${Math.max(0, Math.min(e.clientX - dx, viewWidth() - 60))}px`;
        el.style.top = `${Math.max(0, Math.min(e.clientY - dy, viewHeight() - 40))}px`;
        el.style.bottom = '';
        el.style.maxHeight = `${Math.max(180, viewHeight() - Math.max(0, e.clientY - dy) - 12)}px`;
        if (card) card.pinned = true;
      };
      const up = () => {
        handle.classList.remove('dragging');
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }

  function openCard(task, info) {
    if (!OT.config) {
      OT.toast('设置还没加载好，请稍后再试');
      return;
    }
    if (!card) card = { ...buildCard(), pinned: false };
    // 太长的选区只处理前 MAX_TEXT 个字；这时不能「替换原文」，否则后面的内容会丢
    card.info = {
      ...info,
      text: info.text.slice(0, MAX_TEXT),
      truncated: info.text.length > MAX_TEXT,
    };
    card.targetLang = OT.config.settings.targetLang;
    card.langSelect.value = card.targetLang;
    if (!card.pinned) placeCard(info.rect);
    const preview = card.info.text.replace(/\s+/g, ' ').trim();
    card.source.textContent = preview;
    card.source.title = preview.slice(0, 500);
    run(task);
  }

  function setRunning(running) {
    // 流式输出时每段都会调这里；按钮只在状态变了时重建，不然正在点的「停止」会被换掉、点不中
    if (card.running !== running || !card.retryBtn.firstChild) {
      card.retryBtn.replaceChildren(OT.icon(running ? 'stop' : 'retry', 15), running ? '停止' : '重试');
    }
    card.running = running;
    card.body.classList.toggle('streaming', running && Boolean(card.output));
    card.body.classList.toggle('waiting', running && !card.output);
  }

  function stop() {
    card.handle?.cancel();
    card.handle = null;
    setRunning(false);
    card.status.textContent = '已停止';
  }

  function renderOutput(text) {
    const body = card.body;
    const nearBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 24;
    card.output = text;
    if (card.format === 'markdown') {
      body.classList.add('md');
      body.replaceChildren(globalThis.OmniMarkdown.render(text));
    } else {
      body.classList.remove('md');
      body.textContent = text;
    }
    if (nearBottom) body.scrollTop = body.scrollHeight;
  }

  function run(task) {
    if (!card) return;
    card.handle?.cancel();
    card.task = task;
    card.output = '';
    card.format = OT.config.tasks[task]?.format ?? 'text';
    for (const tab of card.tabs.children) tab.classList.toggle('active', tab.dataset.task === task);
    card.langWrap.hidden = !OT.config.tasks[task]?.usesLanguage;
    const provider = OT.providerFor(task);
    card.model.textContent = provider ? `${provider.name} · ${provider.model}` : '';
    card.replaceBtn.hidden = !card.info.editable || card.info.truncated;
    card.copyBtn.hidden = false;
    card.body.replaceChildren();
    card.body.classList.remove('md');
    card.status.textContent = '';
    setRunning(true);

    // 每次执行换一个 token：切换任务或关掉卡片后，旧任务的回调都不再生效。
    // 用 token 而不是 handle 比较，回调就不依赖 handle 已经赋好值（不管消息什么时候到）
    const token = {};
    card.token = token;
    const isCurrent = () => card?.token === token;
    const handle = OT.runTask({ task, text: card.info.text, targetLang: card.targetLang }, {
      onMeta: (meta) => {
        if (!isCurrent()) return;
        card.format = meta.format;
        card.model.textContent = `${meta.providerName} · ${meta.model}`;
        card.model.title = card.model.textContent;
      },
      onUpdate: (text) => {
        if (!isCurrent()) return;
        renderOutput(text);
        setRunning(true);
      },
    });
    card.handle = handle;
    handle.promise.then((result) => {
      if (!isCurrent()) return;
      renderOutput(result.text);
      card.handle = null;
      setRunning(false);
    }, (error) => {
      if (!isCurrent() || error.code === 'ABORT') return;
      card.handle = null;
      setRunning(false);
      showError(error);
    });
  }

  function showError(error) {
    card.output = '';
    card.body.classList.remove('md');
    const box = OT.el('div', { class: 'card-error', text: error.message });
    if (['NO_KEY', 'AUTH', 'CONFIG', 'NOT_FOUND', 'QUOTA'].includes(error.code)) {
      box.append(OT.el('br'), OT.el('button', {
        class: 'btn primary',
        onclick: () => OT.send({ type: 'openOptions' }).catch((e) => OT.toast(e.message)),
      }, [OT.icon('settings', 15), '打开设置']));
    }
    card.body.replaceChildren(box);
    card.copyBtn.hidden = true;
    card.replaceBtn.hidden = true;
  }

  // 把结果写回输入框 / 可编辑区域。用 execCommand('insertText')：能撤销，React 等框架也能收到 input 事件。
  // 写之前核对原来选中的文字还在原处：生成期间用户改过内容的话，记下的位置已经对不上了
  function replaceSelection(editable, text) {
    if (!editable?.el?.isConnected) return false;
    if (editable.kind === 'field') {
      const { el, start, end } = editable;
      if (el.value.slice(start, end) !== editable.snapshot) return false;
      el.focus();
      el.setSelectionRange(start, end);
      if (!document.execCommand('insertText', false, text)) {
        el.setRangeText(text, start, end, 'end');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return true;
    }
    if (editable.range.toString() !== editable.snapshot) return false;
    const selection = window.getSelection();
    editable.el.focus();
    selection.removeAllRanges();
    selection.addRange(editable.range);
    return document.execCommand('insertText', false, text);
  }

  // ---------- 事件 ----------

  function fromOwnUi(event) {
    return event.composedPath().some((node) => node instanceof Element && node.localName === 'omni-translate-ui');
  }

  function checkSelection() {
    // 扩展重新加载后这里成了孤儿：清理掉自己，让新注入的脚本接手
    if (!OT.contextValid()) {
      OT.dispose();
      return;
    }
    const info = readSelection();
    if (!info) {
      hideToolbar();
      return;
    }
    if (siteDisabled()) return;
    showToolbar(info);
  }

  document.addEventListener('mousedown', (event) => {
    if (fromOwnUi(event)) return;
    hideToolbar();
    if (card && !card.pinned) closeCard();
  }, { capture: true, signal: OT.signal });

  document.addEventListener('mouseup', (event) => {
    if (event.button !== 0 || fromOwnUi(event)) return;
    pointer = { x: event.clientX, y: event.clientY };
    // 等浏览器更新完选区（双击选词、点击取消选择）再读
    setTimeout(checkSelection, 0);
  }, { capture: true, signal: OT.signal });

  document.addEventListener('keyup', (event) => {
    if (fromOwnUi(event)) return;
    const selecting = event.key === 'Shift' || (event.shiftKey && event.key.startsWith('Arrow'))
      || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a');
    if (!selecting) return;
    pointer = null;
    setTimeout(checkSelection, 0);
  }, { capture: true, signal: OT.signal });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || (!toolbar && !card)) return;
    hideToolbar();
    closeCard();
  }, { capture: true, signal: OT.signal });

  document.addEventListener('selectionchange', () => {
    if (!toolbar) return;
    const active = deepActiveElement();
    if (isTextField(active)) {
      if (active.selectionStart === active.selectionEnd) hideToolbar();
    } else if (window.getSelection()?.isCollapsed) {
      hideToolbar();
    }
  }, { signal: OT.signal });

  OT.onDispose(() => {
    hideToolbar();
    closeCard();
  });

  window.addEventListener('scroll', hideToolbar, { capture: true, passive: true, signal: OT.signal });
  window.addEventListener('resize', hideToolbar, { passive: true, signal: OT.signal });

  // 右键菜单「翻译所选文字」：优先用当前选区（保留换行、能替换），读不到就用菜单传来的文字
  OT.handlers.runAction = async ({ action, text }) => {
    await OT.ready;
    const info = readSelection() ?? {
      text: text ?? '',
      rect: { left: viewWidth() / 2 - 200, right: viewWidth() / 2 + 200, top: viewHeight() / 3, bottom: viewHeight() / 3, width: 400, height: 0 },
      editable: null,
    };
    if (!info.text.trim()) return { error: '没有选中文字' };
    pointer = null;
    hideToolbar();
    openCard(TASK_IDS.includes(action) ? action : 'translate', info);
    return { ok: true };
  };
})();
