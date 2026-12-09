// 划词工具栏和结果卡片：选中文字后弹出工具栏（翻译 / 润色 / 纠错 / 总结 / 解释 / 复制 / 侧边栏），
// 点了之后在选区旁边打开卡片，可在下拉菜单中切换启用模型、Fast 模式与思考强度（Effort），流式显示结果并支持复制、替换原文或重试；
// 工具栏末尾的齿轮打开一个小设置面板：默认模型、Fast 模式、思考强度，以及工具栏上显示哪些功能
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
    sidepanel: { label: '在侧边栏中打开', shortLabel: '侧边栏', icon: 'sidepanel', iconOnly: true },
  };
  const TASK_IDS = ['translate', 'polish', 'grammar', 'summarize', 'explain'];
  const MAX_TEXT = 20000;
  // 结果卡片最高这么高，再长就在正文里滚动：不然译文一长，卡片会一路撑到屏幕边上
  const CARD_MAX_HEIGHT = 560;
  // 选区上方或下方的空位不到这么高就不往那边放，放了正文也只剩一两行
  const CARD_MIN_ROOM = 240;
  const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel', '']);

  let toolbar = null;
  let toolbarInfo = null;
  let toolPanel = null;
  let toolPanelStale = false;
  let card = null;
  let pointer = null;

  const viewWidth = () => OT.viewWidth();
  const viewHeight = () => OT.viewHeight();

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
    return !s || !s.toolbarEnabled || s.disabledSites.includes(location.hostname.toLowerCase());
  }

  // ---------- 工具栏 ----------

  function hideToolbar() {
    closeToolPanel();
    toolbar?.remove();
    toolbar = null;
    toolbarInfo = null;
  }

  function shownActions() {
    return (OT.config.settings.toolbarActions ?? []).filter((a) => ACTIONS[a]);
  }

  // 填工具栏上的按钮；在设置面板里改了「显示哪些功能」之后也用它原地重建
  function fillToolbar() {
    const info = toolbarInfo;
    const nodes = [OT.el('span', { class: 'toolbar-logo', title: 'OmniTranslate', 'aria-hidden': 'true' }, '译')];
    let needSep = false;
    for (const id of shownActions()) {
      const action = ACTIONS[id];
      // 复制和侧边栏跟在任务按钮后面，中间加一条分隔线
      if (!TASK_IDS.includes(id) && needSep) {
        nodes.push(OT.el('span', { class: 'sep' }));
        needSep = false;
      }
      if (TASK_IDS.includes(id)) needSep = true;
      const button = OT.el('button', {
        class: action.iconOnly ? 'icon-only' : undefined,
        title: action.label,
        'aria-label': action.label,
        onclick: (event) => onToolbarAction(id, info, event.currentTarget),
      }, [OT.icon(action.icon, 14), action.iconOnly ? null : action.label]);
      nodes.push(button);
    }
    // 齿轮固定在最后，不在可选功能里：它要是也能关掉，就没法再打开设置面板了
    nodes.push(OT.el('span', { class: 'sep' }), OT.el('button', {
      class: `icon-only tool-gear${toolPanel ? ' open' : ''}`,
      title: '划词设置',
      'aria-label': '划词设置',
      'aria-haspopup': 'dialog',
      'aria-expanded': toolPanel ? 'true' : 'false',
      onclick: toggleToolPanel,
    }, OT.icon('settings', 14)));
    toolbar.replaceChildren(...nodes);
  }

  function showToolbar(info) {
    hideToolbar();
    if (!shownActions().length) return;
    const { root } = OT.host();
    const el = OT.el('div', { class: 'ot toolbar', role: 'toolbar', 'aria-label': 'OmniTranslate' });
    // 按下时阻止默认行为，点按钮不会让网页的选区或输入框失去焦点
    el.addEventListener('mousedown', (event) => event.preventDefault());
    root.append(el);
    toolbar = el;
    toolbarInfo = info;
    fillToolbar();

    const box = el.getBoundingClientRect();
    const anchorX = pointer?.x ?? info.rect.right;
    let left = anchorX - box.width / 2;
    let top = info.rect.top - box.height - 10;
    if (top < 8) top = Math.min(info.rect.bottom + 10, viewHeight() - box.height - 8);
    left = Math.max(8, Math.min(left, viewWidth() - box.width - 8));
    el.style.left = `${left}px`;
    el.style.top = `${Math.max(8, top)}px`;
  }

  async function onToolbarAction(id, info, button) {
    if (id === 'copy') {
      const ok = await OT.copyText(info.text);
      button.classList.add('done');
      button.replaceChildren(OT.icon(ok ? 'check' : 'close', 14), ok ? '已复制' : '复制失败');
      setTimeout(hideToolbar, 700);
      return;
    }
    hideToolbar();
    if (id === 'sidepanel') {
      OT.send({ type: 'openSidePanel', text: info.text, task: 'translate' })
        .catch(() => OT.toast('Chrome 没有允许从网页里打开侧边栏：文字已经放进去了，点一下浏览器右上角扩展图标即可打开'));
      return;
    }
    openCard(id, info);
  }

  // ---------- 工具栏设置面板 ----------
  // 改的是划词卡片和侧边栏共用的默认模型（active*）以及工具栏按钮列表，改完立即保存

  function openOptions() {
    OT.send({ type: 'openOptions' }).catch((e) => OT.toast(e.message));
  }

  function saveToolSettings(patch) {
    OT.updateSettings(patch).catch((e) => OT.toast(e.message));
  }

  function setGearOpen(open) {
    const gear = toolbar?.querySelector('.tool-gear');
    gear?.classList.toggle('open', open);
    gear?.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function closeToolPanel() {
    if (!toolPanel) return;
    OT.closeMenu();
    toolPanel.remove();
    toolPanel = null;
    toolPanelStale = false;
    setGearOpen(false);
  }

  function toggleToolPanel() {
    if (toolPanel) {
      closeToolPanel();
      return;
    }
    toolPanel = OT.el('div', { class: 'ot tool-panel', role: 'dialog', 'aria-label': '划词设置' });
    toolPanel.addEventListener('mousedown', (event) => event.preventDefault());
    OT.host().root.append(toolPanel);
    setGearOpen(true);
    renderToolPanel();
  }

  // 工具栏的位置和尺寸。取样式里的 left / top 和 offset 尺寸，不用 getBoundingClientRect：
  // 入场动画带位移和缩放，动画没放完时量到的矩形是偏的
  function toolbarBox() {
    const left = parseFloat(toolbar.style.left) || 0;
    const top = parseFloat(toolbar.style.top) || 0;
    const width = toolbar.offsetWidth;
    return { left, top, right: left + width, bottom: top + toolbar.offsetHeight, width };
  }

  function placeToolPanel() {
    const el = toolPanel;
    el.style.maxHeight = '';
    const bar = toolbarBox();
    const box = { width: el.offsetWidth, height: el.offsetHeight };
    const left = Math.max(8, Math.min(bar.right - box.width, viewWidth() - box.width - 8));
    el.style.left = `${left}px`;
    const above = bar.top - 14;
    const below = viewHeight() - bar.bottom - 14;
    // 工具栏在选区上方时面板优先往上开，不盖住选中的文字；哪边都放不下就用空间大的一边
    const preferAbove = bar.top < toolbarInfo.rect.top;
    const goAbove = preferAbove ? (above >= box.height || above > below) : (below < box.height && above > below);
    if (goAbove) {
      el.style.top = '';
      el.style.bottom = `${viewHeight() - bar.top + 6}px`;
    } else {
      el.style.bottom = '';
      el.style.top = `${bar.bottom + 6}px`;
    }
    el.style.maxHeight = `${Math.max(120, goAbove ? above : below)}px`;
  }

  function renderToolPanel() {
    if (!toolPanel || !toolbar) return;
    toolPanelStale = false;
    const sel = OT.config.activeSelection;

    const head = OT.el('div', { class: 'tool-panel-head' }, [
      OT.el('span', { class: 'tool-panel-title', text: '划词设置' }),
      OT.el('button', { class: 'tool-panel-link', title: '打开完整的设置页', onclick: openOptions }, [OT.icon('external', 12), '全部设置']),
    ]);

    // 模型（来自设置中启用的模型列表）
    const rows = [OT.el('div', { class: 'dock-row' }, [
      OT.el('span', { class: 'dock-row-label', text: '模型' }),
      OT.el('button', {
        class: 'trigger',
        title: sel ? `${sel.providerName} · ${sel.displayModel}` : '选择模型',
        onclick: (event) => {
          OT.openModelMenu(event.currentTarget, {
            currentProviderId: sel?.providerId,
            currentModel: sel?.model,
            align: 'right',
            onSelect: (providerId, modelId, info) => {
              const desc = info ?? OT.findModelInfo(providerId, modelId);
              saveToolSettings({
                activeProvider: providerId,
                activeModel: modelId,
                activeReasoning: desc?.supportsReasoning ? desc.defaultReasoning : '',
                activeFast: desc?.supportsFast ? Boolean(desc.defaultFast) : null,
              });
            },
          });
        },
      }, [
        OT.el('span', { class: 't-label', text: sel ? sel.displayModel : '选择模型' }),
        OT.el('span', { class: 't-chev' }, OT.icon('chevronDown', 13)),
      ]),
    ])];

    // 换 Fast 或思考强度时把当前模型一起写回去，不然后台会按服务的默认模型重新解析
    const saveOverride = (extra) => saveToolSettings({
      activeProvider: sel.providerId,
      activeModel: sel.model,
      activeReasoning: sel.supportsReasoning ? sel.reasoning : '',
      activeFast: sel.supportsFast ? sel.fast : null,
      ...extra,
    });

    // Fast 模式（仅当所选模型支持 Fast 时显示）
    if (sel?.supportsFast) {
      const zapIcon = OT.icon('zap', 13);
      zapIcon.classList.add('zap');
      rows.push(OT.el('div', { class: 'dock-row', title: sel.fastNote || '' }, [
        OT.el('span', { class: 'dock-row-label' }, [zapIcon, 'Fast 模式']),
        OT.el('button', {
          class: `mini-switch fast${sel.fast ? ' on' : ''}`,
          role: 'switch',
          'aria-checked': sel.fast ? 'true' : 'false',
          'aria-label': 'Fast 模式',
          title: sel.fastNote || '开启或关闭 Fast 模式',
          onclick: () => {
            const nextFast = !sel.fast;
            saveOverride({
              activeModel: nextFast ? (sel.fastVariantOn || sel.model) : (sel.fastVariantOff || sel.model),
              activeFast: nextFast,
            });
          },
        }),
      ]));
    }

    // Effort 思考强度（仅当所选模型支持思考强度时显示）
    if (sel?.supportsReasoning && sel.reasoningLevels?.length) {
      rows.push(OT.el('div', { class: 'dock-row col', title: sel.reasoningNote || '' }, [
        OT.el('span', { class: 'dock-row-label' }, [OT.icon('sliders', 12), '思考预算']),
        OT.el('div', { class: 'effort-pills', role: 'radiogroup', 'aria-label': '思考预算' },
          sel.reasoningLevels.map((lv) => OT.el('button', {
            class: `effort-pill${lv.id === sel.reasoning ? ' active' : ''}`,
            role: 'radio',
            'aria-checked': lv.id === sel.reasoning ? 'true' : 'false',
            title: lv.label,
            text: lv.shortLabel || lv.label,
            onclick: () => {
              if (lv.id !== sel.reasoning) saveOverride({ activeReasoning: lv.id });
            },
          }))),
      ]));
    }

    // 工具栏上显示哪些功能
    const shown = shownActions();
    const checks = Object.entries(ACTIONS).map(([id, action]) => {
      const on = shown.includes(id);
      return OT.el('button', {
        class: 'tool-check',
        role: 'checkbox',
        'aria-checked': on ? 'true' : 'false',
        title: action.label,
        onclick: () => {
          const next = Object.keys(ACTIONS).filter((a) => (a === id ? !on : shown.includes(a)));
          // 一个都不留的话工具栏就不再出现，这个面板也打不开了
          if (!next.length) {
            OT.toast('至少要留一个功能；想整个关掉划词工具栏，请到「全部设置」里关');
            return;
          }
          saveToolSettings({ toolbarActions: next });
        },
      }, [OT.el('span', { class: 'tool-check-box' }, OT.icon('check', 10)), action.shortLabel ?? action.label]);
    });

    toolPanel.replaceChildren(
      head,
      OT.el('div', { class: 'dock-box' }, rows),
      OT.el('div', { class: 'dock-box' }, [
        OT.el('span', { class: 'dock-row-label', text: '工具栏上显示' }),
        OT.el('div', { class: 'tool-checks', role: 'group', 'aria-label': '工具栏上显示' }, checks),
      ]),
    );
    placeToolPanel();
  }

  // ---------- 结果卡片 ----------

  function closeCard() {
    if (!card) return;
    OT.closeMenu();
    card.handle?.cancel();
    card.el.remove();
    card = null;
  }

  const cardMaxHeight = () => Math.max(160, Math.min(CARD_MAX_HEIGHT, viewHeight() - 24));

  function placeCard(rect) {
    const el = card.el;
    const width = Math.min(452, viewWidth() - 24);
    const left = Math.max(12, Math.min((pointer?.x ?? rect.left) - 40, viewWidth() - width - 12));
    const cap = cardMaxHeight();
    // 卡片离选区 10px、离屏幕边 12px，剩下的才是能用的高度
    const below = viewHeight() - rect.bottom - 22;
    const above = rect.top - 22;
    el.style.left = `${left}px`;
    if (below >= Math.min(cap, 280) || (below >= above && below >= CARD_MIN_ROOM)) {
      el.style.top = `${rect.bottom + 10}px`;
      el.style.bottom = '';
      el.style.maxHeight = `${Math.min(cap, below)}px`;
    } else if (above >= CARD_MIN_ROOM) {
      el.style.top = '';
      el.style.bottom = `${viewHeight() - rect.top + 10}px`;
      el.style.maxHeight = `${Math.min(cap, above)}px`;
    } else {
      // 选区很长、上下都没有空位：贴着屏幕下沿放，盖住一部分选区，整张卡片仍在屏幕里、标题栏能拖
      el.style.top = '';
      el.style.bottom = '12px';
      el.style.maxHeight = `${cap}px`;
    }
  }

  function cloneSelection(sel) {
    return sel ? {
      providerId: sel.providerId,
      providerName: sel.providerName,
      model: sel.model,
      displayModel: sel.displayModel,
      reasoning: sel.reasoning,
      fast: Boolean(sel.fast),
      supportsFast: Boolean(sel.supportsFast),
      fastVariantOn: sel.fastVariantOn ?? sel.model,
      fastVariantOff: sel.fastVariantOff ?? sel.model,
      fastNote: sel.fastNote ?? '',
      supportsReasoning: Boolean(sel.supportsReasoning),
      reasoningLevels: sel.reasoningLevels ?? [],
      reasoningNote: sel.reasoningNote ?? '',
    } : null;
  }

  function displayModelFor(sel) {
    if (!sel) return '';
    return sel.supportsFast ? (sel.fast ? (sel.fastVariantOn || sel.model) : (sel.fastVariantOff || sel.model)) : sel.model;
  }

  function syncCardControls() {
    if (!card) return;
    const sel = card.selection;
    card.langTrigger.hidden = !OT.config?.tasks[card.task]?.usesLanguage;
    card.langLabel.textContent = OT.languageLabel(card.targetLang);

    const shownModel = displayModelFor(sel);
    card.modelLabel.textContent = shownModel || '选择模型';
    card.modelTrigger.title = sel ? `${sel.providerName} · ${shownModel}` : '选择翻译模型';

    const hasFast = Boolean(sel?.supportsFast);
    card.fastBtn.hidden = !hasFast;
    card.fastBtn.classList.toggle('on', hasFast && Boolean(sel.fast));
    card.fastBtn.setAttribute('aria-pressed', hasFast && sel.fast ? 'true' : 'false');
    card.fastBtn.title = sel?.fastNote || '切换 Fast 模式';

    const levels = sel?.supportsReasoning ? (sel.reasoningLevels ?? []) : [];
    card.effortTrigger.hidden = !levels.length;
    if (levels.length) {
      const cur = levels.find((l) => l.id === sel.reasoning) ?? levels[0];
      card.effortLabel.textContent = `思考 · ${cur.shortLabel || cur.label}`;
      card.effortTrigger.title = sel.reasoningNote ? `思考预算：${cur.label}（${sel.reasoningNote}）` : `思考预算：${cur.label}`;
    }
  }

  function persistActiveSelection() {
    const sel = card?.selection;
    if (!sel) return;
    OT.updateSettings({
      activeProvider: sel.providerId,
      activeModel: sel.model,
      activeReasoning: sel.supportsReasoning ? sel.reasoning : '',
      activeFast: sel.supportsFast ? sel.fast : null,
    }).catch(() => {});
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
      OT.el('span', { class: 'card-brand', 'aria-hidden': 'true' }, '译'),
      tabs,
      OT.el('button', { class: 'icon-btn', title: '设置', 'aria-label': '设置', onclick: () => OT.send({ type: 'openOptions' }).catch((e) => OT.toast(e.message)) }, OT.icon('settings', 15)),
      OT.el('button', { class: 'icon-btn', title: '关闭（Esc）', 'aria-label': '关闭', onclick: closeCard }, OT.icon('close', 15)),
    ]);

    // 控制栏：目标语言 + 已启用模型下拉 + Fast 模式切换 + Effort 下拉
    const langLabel = OT.el('span', { class: 't-label' });
    const langTrigger = OT.el('button', {
      class: 'trigger',
      title: '切换目标语言',
      onclick: (event) => {
        OT.openMenu(event.currentTarget, {
          items: OT.config.languages.map((l) => ({ value: l.code, label: l.label, active: l.code === card.targetLang })),
          minWidth: 150,
          align: 'left',
          onSelect: (item) => {
            card.targetLang = item.value;
            syncCardControls();
            OT.updateSettings({ targetLang: card.targetLang }).catch(() => {});
            run(card.task);
          },
        });
      },
    }, [langLabel, OT.el('span', { class: 't-chev' }, OT.icon('chevronDown', 12))]);

    const modelLabel = OT.el('span', { class: 't-label' });
    const modelTrigger = OT.el('button', {
      class: 'trigger model-trigger',
      onclick: (event) => {
        OT.openModelMenu(event.currentTarget, {
          currentProviderId: card.selection?.providerId,
          currentModel: card.selection?.model,
          align: 'right',
          onSelect: (providerId, modelId, info) => {
            const desc = info ?? OT.findModelInfo(providerId, modelId);
            card.selection = {
              providerId,
              providerName: desc?.providerName ?? providerId,
              model: modelId,
              displayModel: modelId,
              reasoning: desc?.supportsReasoning ? desc.defaultReasoning : 'auto',
              fast: desc?.supportsFast ? Boolean(desc.defaultFast) : false,
              supportsFast: Boolean(desc?.supportsFast),
              fastVariantOn: desc?.fastVariantOn ?? modelId,
              fastVariantOff: desc?.fastVariantOff ?? modelId,
              fastNote: desc?.fastNote ?? '',
              supportsReasoning: Boolean(desc?.supportsReasoning),
              reasoningLevels: desc?.reasoningLevels ?? [],
              reasoningNote: desc?.reasoningNote ?? '',
            };
            syncCardControls();
            persistActiveSelection();
            run(card.task);
          },
        });
      },
    }, [
      modelLabel,
      OT.el('span', { class: 't-chev' }, OT.icon('chevronDown', 12)),
    ]);

    const fastBtn = OT.el('button', {
      class: 'pill-toggle',
      hidden: true,
      onclick: () => {
        if (!card.selection?.supportsFast) return;
        const nextFast = !card.selection.fast;
        card.selection.fast = nextFast;
        card.selection.model = nextFast
          ? (card.selection.fastVariantOn || card.selection.model)
          : (card.selection.fastVariantOff || card.selection.model);
        card.selection.displayModel = card.selection.model;
        syncCardControls();
        persistActiveSelection();
        run(card.task);
      },
    }, [OT.icon('zap', 12), 'Fast']);

    const effortLabel = OT.el('span', { class: 't-label' });
    const effortTrigger = OT.el('button', {
      class: 'trigger effort-trigger',
      hidden: true,
      onclick: (event) => {
        const levels = card.selection?.reasoningLevels ?? [];
        if (!levels.length) return;
        OT.openMenu(event.currentTarget, {
          items: levels.map((lv) => ({ value: lv.id, label: lv.label, active: lv.id === card.selection.reasoning })),
          minWidth: 168,
          align: 'right',
          onSelect: (item) => {
            card.selection.reasoning = item.value;
            syncCardControls();
            persistActiveSelection();
            run(card.task);
          },
        });
      },
    }, [
      OT.el('span', { class: 't-icon' }, OT.icon('sliders', 12)),
      effortLabel,
      OT.el('span', { class: 't-chev' }, OT.icon('chevronDown', 12)),
    ]);

    const controls = OT.el('div', { class: 'card-controls' }, [
      langTrigger,
      OT.el('span', { class: 'spacer' }),
      modelTrigger,
      fastBtn,
      effortTrigger,
    ]);

    const source = OT.el('div', {
      class: 'card-source',
      title: '点击展开或收起原文',
      onclick: () => source.classList.toggle('expanded'),
    });
    const body = OT.el('div', { class: 'card-body', 'aria-live': 'polite' });

    const copyBtn = OT.el('button', { class: 'btn', onclick: async () => {
      if (!card.output) return;
      const ok = await OT.copyText(card.output);
      flash(copyBtn, ok ? '已复制' : '复制失败', 'copy', '复制');
    } }, [OT.icon('copy', 14), '复制']);
    const replaceBtn = OT.el('button', { class: 'btn', title: '用结果替换选中的文字', onclick: () => {
      if (card.output && replaceSelection(card.info.editable, card.output)) closeCard();
      else OT.toast('原来选中的文字已经变了，没法替换，请复制后手动粘贴');
    } }, [OT.icon('replace', 14), '替换原文']);
    const sideBtn = OT.el('button', { class: 'btn', title: '在侧边栏中继续处理', onclick: () => {
      OT.send({ type: 'openSidePanel', text: card.info.text, task: card.task })
        .catch(() => OT.toast('文字已发送到侧边栏，点一下浏览器右上角扩展图标即可打开'));
    } }, [OT.icon('sidepanel', 14), '侧边栏']);
    const retryBtn = OT.el('button', { class: 'btn', onclick: () => (card.running ? stop() : run(card.task)) });
    const status = OT.el('span', { class: 'status' });
    const foot = OT.el('div', { class: 'card-foot' }, [copyBtn, replaceBtn, sideBtn, retryBtn, status]);

    el.append(head, controls, source, body, foot);
    el.addEventListener('mousedown', (event) => {
      // 点卡片里的按钮不让网页选区丢失；正文要能选中复制，所以正文除外
      if (!event.composedPath().includes(body)) event.preventDefault();
    });
    enableDrag(head, el);
    OT.host().root.append(el);
    return {
      el, tabs, langTrigger, langLabel, modelTrigger, modelLabel, fastBtn, effortTrigger, effortLabel,
      source, body, copyBtn, replaceBtn, retryBtn, status,
    };
  }

  function flash(button, text, icon, restore) {
    button.classList.add('done');
    button.replaceChildren(OT.icon('check', 14), text);
    setTimeout(() => {
      button.classList.remove('done');
      button.replaceChildren(OT.icon(icon, 14), restore);
    }, 1200);
  }

  // 拖动标题栏移动卡片；拖过之后点页面其它地方不再自动关闭
  function enableDrag(handle, el) {
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.composedPath().some((n) => n instanceof HTMLButtonElement)) return;
      OT.closeMenu();
      const box = el.getBoundingClientRect();
      const dx = event.clientX - box.left;
      const dy = event.clientY - box.top;
      handle.setPointerCapture(event.pointerId);
      handle.classList.add('dragging');
      const move = (e) => {
        el.style.left = `${Math.max(0, Math.min(e.clientX - dx, viewWidth() - 60))}px`;
        el.style.top = `${Math.max(0, Math.min(e.clientY - dy, viewHeight() - 40))}px`;
        el.style.bottom = '';
        // 高度上限不跟着位置变，不然往下拖时下沿会钉在屏幕底、只有上半截在动
        el.style.maxHeight = `${cardMaxHeight()}px`;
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
    card.selection = cloneSelection(OT.config.activeSelection);
    if (!card.pinned) placeCard(info.rect);
    const preview = card.info.text.replace(/\s+/g, ' ').trim();
    card.source.classList.remove('expanded');
    card.source.textContent = preview;
    card.source.title = '点击展开或收起原文';
    run(task);
  }

  function setRunning(running) {
    // 流式输出时每段都会调这里；按钮只在状态变了时重建，不然正在点的「停止」会被换掉、点不中
    if (card.running !== running || !card.retryBtn.firstChild) {
      card.retryBtn.replaceChildren(OT.icon(running ? 'stop' : 'retry', 14), running ? '停止' : '重试');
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
    syncCardControls();
    card.replaceBtn.hidden = !card.info.editable || card.info.truncated;
    card.copyBtn.hidden = false;
    card.body.replaceChildren();
    card.body.classList.remove('md');
    card.status.textContent = '';
    setRunning(true);

    const sel = card.selection;
    const request = {
      task,
      text: card.info.text,
      targetLang: card.targetLang,
      ...(sel ? {
        providerId: sel.providerId,
        model: sel.model,
        reasoning: sel.supportsReasoning ? sel.reasoning : undefined,
        fast: sel.supportsFast ? sel.fast : undefined,
      } : {}),
    };

    // 每次执行换一个 token：切换任务或关掉卡片后，旧任务的回调都不再生效。
    const token = {};
    card.token = token;
    const isCurrent = () => card?.token === token;
    const handle = OT.runTask(request, {
      onMeta: (meta) => {
        if (!isCurrent()) return;
        card.format = meta.format;
        const badge = `${meta.providerName} · ${meta.model}${meta.fast ? ' · Fast' : ''}`;
        card.status.textContent = badge;
        card.status.title = badge;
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
      }, [OT.icon('settings', 14), '打开设置']));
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
    // 设置面板开着时，Esc 先只关面板
    if (toolPanel) {
      closeToolPanel();
      return;
    }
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

  // 设置变了（多半是刚在设置面板里改的）：工具栏还开着就原地刷新按钮和面板
  OT.onConfig(() => {
    if (!toolbar) return;
    if (siteDisabled() || !shownActions().length) {
      hideToolbar();
      return;
    }
    const before = toolbarBox();
    fillToolbar();
    // 按钮增减后宽度会变：设置面板开着时让右边缘（齿轮和面板）留在原处，不然面板会从鼠标底下挪走；
    // 同时别让工具栏伸出可视区
    const box = toolbarBox();
    const left = toolPanel ? before.right - box.width : box.left;
    toolbar.style.left = `${Math.max(8, Math.min(left, viewWidth() - box.width - 8))}px`;
    if (!toolPanel) return;
    // 下拉菜单开着时先不重建面板（会把菜单挂靠的按钮换掉），等菜单关了再补
    if (OT.hasOpenMenu()) toolPanelStale = true;
    else renderToolPanel();
  });
  OT.onMenuChange((open) => {
    if (!open && toolPanel && toolPanelStale) renderToolPanel();
  });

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
