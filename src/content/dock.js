// 边缘悬浮球与悬停翻译面板（参考 Sider AI 侧边悬浮入口）：
// 贴靠在浏览器左 / 右边缘，可上下拖动并自动吸附到左右边缘；
// 鼠标悬浮唤出网页翻译面板（一键翻译全文、切换双语/仅译文、选择翻译模型、Fast 模式、Effort）；
// 直接点击小球即可一键开始翻译全文 / 恢复原文
(() => {
  const OT = globalThis.__omniTranslate;
  if (!OT || OT.dock) return;
  OT.dock = true;

  const BALL_SIZE = 42;
  const EDGE_MARGIN = 20;

  let ball = null;
  let badge = null;
  let panel = null;
  let panelParts = null;
  let panelShape = '';
  let panelOpen = false;
  let panelPinnedByMenu = false;
  let hoveringBall = false;
  let hoveringPanel = false;
  let dragging = false;
  let suppressClick = false;
  let openTimer = null;
  let closeTimer = null;
  let side = 'right';
  let yRatio = 0.62;

  function shouldShow() {
    const s = OT.config?.settings;
    if (!s || s.floatingBallEnabled === false) return false;
    if (document.fullscreenElement) return false;
    return !(s.floatingBallDisabledSites ?? []).includes(location.hostname.toLowerCase());
  }

  function currentPageSig() {
    const sel = OT.config?.pageSelection;
    return [OT.config?.settings?.targetLang ?? '', sel?.providerId ?? '', sel?.model ?? '', sel?.reasoning ?? '', sel?.fast ? '1' : '0'].join('|');
  }

  function clampedTop(ratio) {
    const vh = OT.viewHeight();
    const min = EDGE_MARGIN;
    const max = Math.max(min, vh - BALL_SIZE - EDGE_MARGIN);
    return Math.round(Math.max(min, Math.min(ratio * vh, max)));
  }

  function positionBall() {
    if (!ball) return;
    ball.classList.toggle('right', side === 'right');
    ball.classList.toggle('left', side === 'left');
    ball.style.left = '';
    ball.style.right = '';
    ball.style.top = `${clampedTop(yRatio)}px`;
  }

  function positionPanel() {
    if (!panel || !ball) return;
    const rect = ball.getBoundingClientRect();
    const vw = OT.viewWidth();
    const vh = OT.viewHeight();
    const box = panel.getBoundingClientRect();
    const gap = 10;

    panel.classList.toggle('from-right', side === 'right');
    panel.classList.toggle('from-left', side === 'left');

    if (side === 'right') {
      const right = Math.max(8, vw - rect.left + gap);
      panel.style.right = `${right}px`;
      panel.style.left = '';
    } else {
      const left = Math.max(8, rect.right + gap);
      panel.style.left = `${left}px`;
      panel.style.right = '';
    }

    // 面板中心尽量和悬浮球对齐，同时保证完全落在视口内
    const idealTop = rect.top + rect.height / 2 - box.height / 2;
    const top = Math.max(12, Math.min(idealTop, vh - box.height - 12));
    panel.style.top = `${Math.round(top)}px`;
    panel.style.maxHeight = `${Math.max(200, vh - 24)}px`;
  }

  function updateBallVisual() {
    if (!ball) return;
    const ps = OT.pageState;
    ball.classList.toggle('panel-open', panelOpen);
    ball.classList.toggle('active', Boolean(ps.active));
    ball.classList.toggle('busy', Boolean(ps.active && ps.busy));
    ball.title = ps.active
      ? (ps.error ? `翻译出错：${ps.error}` : ps.busy ? `翻译中 ${ps.done}/${Math.max(ps.total, ps.done)}（点击显示原文）` : `已翻译 ${ps.done} 段（点击显示原文）`)
      : '点击翻译全文 · 悬停打开翻译设置 · 拖动调整位置';
    if (badge) {
      badge.hidden = !ps.active;
      badge.className = `dock-badge${ps.error ? ' error' : ps.busy ? ' busy' : ''}`;
    }
  }

  // ---------- 悬停控制 ----------

  function cancelTimers() {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    openTimer = null;
    closeTimer = null;
  }

  function scheduleOpen(immediate = false) {
    if (dragging || !shouldShow()) return;
    clearTimeout(closeTimer);
    closeTimer = null;
    if (panelOpen) return;
    if (immediate) {
      openPanel();
      return;
    }
    if (!openTimer) {
      openTimer = setTimeout(() => {
        openTimer = null;
        if (hoveringBall && !dragging) openPanel();
      }, 95);
    }
  }

  function scheduleClose() {
    clearTimeout(openTimer);
    openTimer = null;
    if (!panelOpen || panelPinnedByMenu) return;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (!hoveringBall && !hoveringPanel && !panelPinnedByMenu && !OT.hasOpenMenu()) closePanel();
    }, 240);
  }

  function closePanel() {
    cancelTimers();
    OT.closeMenu();
    panel?.remove();
    panel = null;
    panelParts = null;
    panelShape = '';
    panelOpen = false;
    panelPinnedByMenu = false;
    hoveringPanel = false;
    updateBallVisual();
  }

  function openPanel() {
    if (!OT.config || dragging) return;
    const { root } = OT.host();
    if (!panel?.isConnected) {
      panel = OT.el('div', { class: 'ot dock-panel', role: 'dialog', 'aria-label': '网页翻译设置' });
      panel.addEventListener('mousedown', (event) => event.preventDefault());
      panel.addEventListener('mouseenter', () => {
        hoveringPanel = true;
        panelPinnedByMenu = false;
        clearTimeout(closeTimer);
        closeTimer = null;
      });
      panel.addEventListener('mouseleave', () => {
        hoveringPanel = false;
        scheduleClose();
      });
      root.append(panel);
    }
    panelOpen = true;
    renderPanel();
    positionPanel();
    updateBallVisual();
  }

  // ---------- 保存网页翻译设置 ----------

  async function savePageModel(providerId, model, modelInfo) {
    const info = modelInfo ?? OT.findModelInfo(providerId, model);
    const nextReasoning = info?.supportsReasoning ? info.defaultReasoning : '';
    const nextFast = info?.supportsFast ? Boolean(info.defaultFast) : null;
    try {
      await OT.updateSettings({
        pageProvider: providerId,
        pageModel: model,
        pageReasoning: nextReasoning,
        pageFast: nextFast,
      });
    } catch (error) {
      OT.toast(error.message);
    }
  }

  async function savePageOverride(extra) {
    const sel = OT.config?.pageSelection;
    if (!sel) return;
    const patch = {
      pageProvider: sel.providerId,
      pageModel: sel.model,
      pageReasoning: sel.supportsReasoning ? sel.reasoning : '',
      pageFast: sel.supportsFast ? sel.fast : null,
      ...extra,
    };
    try {
      await OT.updateSettings(patch);
    } catch (error) {
      OT.toast(error.message);
    }
  }

  // ---------- 渲染悬停面板 ----------

  function updatePanelLiveStatus() {
    if (!panelParts) return;
    const ps = OT.pageState;
    const statusText = ps.error ? '出错'
      : ps.active
        ? (ps.busy ? `${ps.done}/${Math.max(ps.total, ps.done)}` : ps.total ? `已译 ${ps.done} 段` : '无需翻译')
        : '就绪';
    panelParts.statusPill.className = `dock-status-pill${ps.error ? ' error' : ps.active ? (ps.busy ? ' busy' : ' ok') : ''}`;
    panelParts.statusPill.textContent = statusText;
    panelParts.statusPill.title = ps.error || statusText;
    if (panelParts.retryText) panelParts.retryText.textContent = `重试 ${ps.failed} 段`;
  }

  function renderPanel(force = false) {
    if (!panel || !OT.config) return;
    const ps = OT.pageState;
    const s = OT.config.settings;
    const sel = OT.config.pageSelection;
    const configDirty = Boolean(ps.active && ps.cacheKey && ps.cacheKey !== currentPageSig());
    const hostName = location.hostname.toLowerCase();
    const autoOn = (s.autoTranslateSites ?? []).includes(hostName);

    const shape = [
      ps.active, ps.error ?? '', ps.settingsNeeded, ps.failed > 0, ps.active ? ps.mode : s.pageMode,
      configDirty, s.targetLang, sel?.providerId ?? '', sel?.model ?? '', sel?.displayModel ?? '',
      sel?.fast ? '1' : '0', sel?.reasoning ?? '', sel?.supportsFast ? '1' : '0', sel?.supportsReasoning ? '1' : '0',
      autoOn ? '1' : '0',
    ].join('|');

    // 菜单展开或仅有进度数字变化时，只原地刷新状态文字，避免销毁按钮吞掉点击或打断下拉选择
    if (!force && (OT.hasOpenMenu() || shape === panelShape) && panelParts) {
      updatePanelLiveStatus();
      return;
    }

    const parts = {};

    // 1. 顶栏
    parts.statusPill = OT.el('span', { class: 'dock-status-pill' });

    const head = OT.el('div', { class: 'dock-head' }, [
      OT.el('span', { class: 'dock-head-title' }, [
        OT.el('span', { class: 'dock-head-logo' }, OT.icon('translate', 13)),
        '网页翻译',
      ]),
      parts.statusPill,
      OT.el('div', { class: 'dock-head-actions' }, [
        OT.el('button', {
          class: 'icon-btn',
          title: '打开侧边栏',
          'aria-label': '打开侧边栏',
          onclick: () => OT.send({ type: 'openSidePanel', text: '', task: 'translate' })
            .catch(() => OT.toast('请点击浏览器工具栏的扩展图标打开侧边栏')),
        }, OT.icon('sidepanel', 15)),
        OT.el('button', {
          class: 'icon-btn',
          title: '打开设置',
          'aria-label': '打开设置',
          onclick: () => OT.send({ type: 'openOptions' }).catch((e) => OT.toast(e.message)),
        }, OT.icon('settings', 15)),
      ]),
    ]);

    // 2. 主操作区
    const actionNodes = [];
    if (!ps.active) {
      actionNodes.push(
        OT.el('button', {
          class: 'btn primary dock-cta',
          onclick: () => OT.pageApi?.start().catch((e) => OT.toast(e.message)),
        }, [OT.icon('globe', 16), '翻译全文']),
      );
    } else {
      const rowButtons = [
        OT.el('button', {
          class: 'btn subtle',
          onclick: () => OT.pageApi?.stop(),
        }, '显示原文'),
      ];
      if (configDirty) {
        rowButtons.unshift(
          OT.el('button', {
            class: 'btn primary',
            onclick: () => OT.pageApi?.retranslate().catch((e) => OT.toast(e.message)),
          }, [OT.icon('retry', 14), '用新设置重译']),
        );
      } else if (ps.failed > 0 && !ps.error) {
        parts.retryText = OT.el('span');
        rowButtons.push(
          OT.el('button', {
            class: 'btn subtle',
            onclick: () => OT.pageApi?.retryFailed(),
          }, [OT.icon('retry', 14), parts.retryText]),
        );
      }
      actionNodes.push(OT.el('div', { class: 'dock-cta-row' }, rowButtons));
    }

    // 双语对照 / 仅译文分段切换
    const modeSeg = OT.el('div', { class: 'dock-seg', role: 'group', 'aria-label': '显示方式' }, [
      OT.el('button', {
        class: (ps.active ? ps.mode : s.pageMode) === 'bilingual' ? 'active' : undefined,
        text: '双语对照',
        onclick: () => {
          if (ps.active) OT.pageApi?.setMode('bilingual');
          OT.updateSettings({ pageMode: 'bilingual' }).catch(() => {});
        },
      }),
      OT.el('button', {
        class: (ps.active ? ps.mode : s.pageMode) === 'translation' ? 'active' : undefined,
        text: '仅译文',
        onclick: () => {
          if (ps.active) OT.pageApi?.setMode('translation');
          OT.updateSettings({ pageMode: 'translation' }).catch(() => {});
        },
      }),
    ]);
    actionNodes.push(modeSeg);

    if (ps.error) {
      actionNodes.push(OT.el('div', { class: 'dock-error' }, [
        OT.el('span', { text: ps.error }),
        ps.settingsNeeded ? OT.el('button', {
          class: 'btn primary',
          onclick: () => OT.send({ type: 'openOptions' }).catch((e) => OT.toast(e.message)),
        }, [OT.icon('settings', 13), '去设置']) : null,
      ]));
    }

    // 3. 参数设置区（目标语言、模型、Fast 模式、Effort）
    const boxRows = [];

    // 目标语言
    const langTrigger = OT.el('button', {
      class: 'trigger',
      title: '选择目标语言',
      onclick: (event) => {
        OT.openMenu(event.currentTarget, {
          items: OT.config.languages.map((l) => ({ value: l.code, label: l.label, active: l.code === s.targetLang })),
          minWidth: 156,
          align: 'right',
          onSelect: (item) => OT.updateSettings({ targetLang: item.value }).catch((e) => OT.toast(e.message)),
        });
      },
    }, [
      OT.el('span', { class: 't-label', text: OT.languageLabel(s.targetLang) }),
      OT.el('span', { class: 't-chev' }, OT.icon('chevronDown', 13)),
    ]);
    boxRows.push(OT.el('div', { class: 'dock-row' }, [
      OT.el('span', { class: 'dock-row-label', text: '目标语言' }),
      langTrigger,
    ]));

    // 翻译模型（来自设置中启用的模型列表）
    const modelTrigger = OT.el('button', {
      class: 'trigger',
      title: sel ? `${sel.providerName} · ${sel.displayModel}` : '选择模型',
      onclick: (event) => {
        OT.openModelMenu(event.currentTarget, {
          currentProviderId: sel?.providerId,
          currentModel: sel?.model,
          align: 'right',
          onSelect: (providerId, modelId, info) => savePageModel(providerId, modelId, info),
        });
      },
    }, [
      OT.el('span', { class: 't-icon' }, OT.icon('sparkles', 13)),
      OT.el('span', { class: 't-label', text: sel ? sel.displayModel : '选择模型' }),
      OT.el('span', { class: 't-chev' }, OT.icon('chevronDown', 13)),
    ]);
    boxRows.push(OT.el('div', { class: 'dock-row' }, [
      OT.el('span', { class: 'dock-row-label', text: '翻译模型' }),
      modelTrigger,
    ]));

    // Fast 模式（仅当所选模型支持 Fast 时显示）
    if (sel?.supportsFast) {
      const zapIcon = OT.icon('zap', 13);
      zapIcon.classList.add('zap');
      const fastSwitch = OT.el('button', {
        class: `mini-switch fast${sel.fast ? ' on' : ''}`,
        role: 'switch',
        'aria-checked': sel.fast ? 'true' : 'false',
        title: sel.fastNote || '开启或关闭 Fast 模式',
        onclick: () => {
          const nextFast = !sel.fast;
          const nextModel = nextFast ? (sel.fastVariantOn || sel.model) : (sel.fastVariantOff || sel.model);
          savePageOverride({ pageModel: nextModel, pageFast: nextFast });
        },
      });
      boxRows.push(OT.el('div', { class: 'dock-row', title: sel.fastNote || '' }, [
        OT.el('span', { class: 'dock-row-label' }, [zapIcon, 'Fast 模式']),
        fastSwitch,
      ]));
    }

    // Effort 思考强度（仅当所选模型支持思考强度时显示）
    if (sel?.supportsReasoning && sel.reasoningLevels?.length) {
      const pills = OT.el('div', { class: 'effort-pills', role: 'radiogroup', 'aria-label': '思考强度 Effort' },
        sel.reasoningLevels.map((lv) => OT.el('button', {
          class: `effort-pill${lv.id === sel.reasoning ? ' active' : ''}`,
          role: 'radio',
          'aria-checked': lv.id === sel.reasoning ? 'true' : 'false',
          title: lv.label,
          text: lv.shortLabel || lv.label,
          onclick: () => {
            if (lv.id !== sel.reasoning) savePageOverride({ pageReasoning: lv.id });
          },
        })),
      );
      boxRows.push(OT.el('div', { class: 'dock-row col', title: sel.reasoningNote || '' }, [
        OT.el('span', { class: 'dock-row-label' }, [OT.icon('sliders', 12), '思考强度（Effort）']),
        pills,
      ]));
    }

    const box = OT.el('div', { class: 'dock-box' }, boxRows);

    // 4. 底部操作
    const autoToggle = OT.el('button', {
      class: 'dock-foot-toggle',
      role: 'switch',
      'aria-checked': autoOn ? 'true' : 'false',
      onclick: async () => {
        try {
          await OT.toggleSiteSetting('autoTranslateSites', !autoOn);
          if (!autoOn && !OT.pageState.active) OT.pageApi?.start().catch(() => {});
        } catch (e) {
          OT.toast(e.message);
        }
      },
    }, [
      OT.el('span', { class: `mini-switch${autoOn ? ' on' : ''}` }),
      OT.el('span', { text: '总是翻译此网站' }),
    ]);

    const hideBtn = OT.el('button', {
      class: 'dock-hide-btn',
      title: '在此网站隐藏悬浮球（可在工具栏弹窗或设置中重新开启）',
      onclick: async () => {
        closePanel();
        try {
          await OT.toggleSiteSetting('floatingBallDisabledSites', true);
          OT.toast('已在此网站隐藏悬浮球，可在工具栏弹窗中重新开启');
        } catch (e) {
          OT.toast(e.message);
        }
      },
    }, [OT.icon('eyeOff', 12), '此站隐藏']);

    const foot = OT.el('div', { class: 'dock-foot' }, [autoToggle, hideBtn]);

    panel.replaceChildren(head, ...actionNodes, box, foot);
    panelParts = parts;
    panelShape = shape;
    updatePanelLiveStatus();
    positionPanel();
  }

  // ---------- 悬浮球创建与拖动 ----------

  function mountBall() {
    if (!shouldShow()) {
      unmountBall();
      return;
    }
    const { root } = OT.host();
    if (!ball?.isConnected) {
      badge = OT.el('span', { class: 'dock-badge', hidden: true });
      const orb = OT.el('span', { class: 'dock-orb' }, [OT.icon('translate', 17), badge]);
      ball = OT.el('button', {
        class: `ot dock-ball ${side}`,
        'aria-label': 'OmniTranslate 网页翻译悬浮球',
      }, orb);

      ball.addEventListener('mousedown', (event) => event.preventDefault());
      ball.addEventListener('mouseenter', () => {
        hoveringBall = true;
        panelPinnedByMenu = false;
        scheduleOpen();
      });
      ball.addEventListener('mouseleave', () => {
        hoveringBall = false;
        scheduleClose();
      });
      ball.addEventListener('click', () => {
        if (suppressClick) {
          suppressClick = false;
          return;
        }
        // 单击或键盘回车/空格：立即开始翻译全文 / 显示原文
        OT.pageApi?.toggle().catch((err) => OT.toast(err.message));
      });

      // 拖动调整上下位置 / 吸附左右边缘；移动距离 < 5px 交给 click 触发一键翻译
      ball.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        const rect = ball.getBoundingClientRect();
        const startX = event.clientX;
        const startY = event.clientY;
        const offsetX = startX - rect.left;
        const offsetY = startY - rect.top;
        let moved = false;
        ball.setPointerCapture(event.pointerId);

        const cleanup = () => {
          ball.removeEventListener('pointermove', onMove);
          ball.removeEventListener('pointerup', onUp);
          ball.removeEventListener('pointercancel', onCancel);
        };

        const onMove = (e) => {
          const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
          if (!moved && dist > 5) {
            moved = true;
            dragging = true;
            closePanel();
            ball.classList.add('dragging');
          }
          if (!moved) return;
          const vw = OT.viewWidth();
          const vh = OT.viewHeight();
          const left = Math.max(4, Math.min(e.clientX - offsetX, vw - rect.width - 4));
          const top = Math.max(EDGE_MARGIN, Math.min(e.clientY - offsetY, vh - BALL_SIZE - EDGE_MARGIN));
          ball.style.left = `${Math.round(left)}px`;
          ball.style.right = '';
          ball.style.top = `${Math.round(top)}px`;
        };

        const onUp = (e) => {
          cleanup();
          if (!moved) return;
          dragging = false;
          suppressClick = true;
          // 若本次拖动未触发后续 click 事件，在下一轮宏任务中复位，避免吞掉下一次正常点击
          setTimeout(() => { suppressClick = false; }, 0);
          ball.classList.remove('dragging');
          const vw = OT.viewWidth();
          const vh = OT.viewHeight();
          side = e.clientX < vw / 2 ? 'left' : 'right';
          const top = Math.max(EDGE_MARGIN, Math.min(e.clientY - offsetY, vh - BALL_SIZE - EDGE_MARGIN));
          yRatio = Math.max(0.06, Math.min(0.94, top / vh));
          positionBall();
          OT.updateSettings({ floatingBallSide: side, floatingBallY: Number(yRatio.toFixed(4)) }).catch(() => {});
        };

        const onCancel = () => {
          cleanup();
          if (!moved) return;
          dragging = false;
          ball.classList.remove('dragging');
          positionBall();
        };

        ball.addEventListener('pointermove', onMove);
        ball.addEventListener('pointerup', onUp);
        ball.addEventListener('pointercancel', onCancel);
      });

      root.append(ball);
    }
    positionBall();
    updateBallVisual();
  }

  function unmountBall() {
    closePanel();
    ball?.remove();
    ball = null;
    badge = null;
    hoveringBall = false;
  }

  // ---------- 监听设置、页面状态、菜单和窗口变化 ----------

  function syncFromConfig(config) {
    if (!config) return;
    side = config.settings.floatingBallSide === 'left' ? 'left' : 'right';
    yRatio = typeof config.settings.floatingBallY === 'number' ? config.settings.floatingBallY : 0.62;
    mountBall();
    if (panelOpen) renderPanel();
  }

  OT.onConfig(syncFromConfig);
  OT.onPageState((ps) => {
    updateBallVisual();
    if (panelOpen) renderPanel();
    // 配置出错时自动弹出面板提示「去设置」，用户不会错过错误原因
    if (ps.active && ps.error && ps.settingsNeeded && shouldShow() && !panelOpen) {
      openPanel();
    }
  });
  OT.onMenuChange((open, reason) => {
    if (!open && panelOpen) {
      renderPanel();
      if (reason === 'select') {
        // 选中下拉项后保持面板打开，方便继续点 Fast / Effort 或「翻译全文」；移回面板后再移出或点击外部即关闭
        panelPinnedByMenu = true;
        return;
      }
    }
    if (!open && !hoveringBall && !hoveringPanel) scheduleClose();
  });

  document.addEventListener('mousedown', (event) => {
    if (!panelOpen || !panelPinnedByMenu) return;
    const isOwn = event.composedPath().some((n) => n instanceof Element && n.localName === 'omni-translate-ui');
    if (!isOwn) closePanel();
  }, { capture: true, signal: OT.signal });

  window.addEventListener('resize', () => {
    positionBall();
    if (panelOpen) positionPanel();
  }, { passive: true, signal: OT.signal });

  document.addEventListener('fullscreenchange', () => {
    mountBall();
  }, { signal: OT.signal });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && panelOpen) closePanel();
  }, { capture: true, signal: OT.signal });

  OT.onDispose(unmountBall);
  OT.ready.then(syncFromConfig);
})();
