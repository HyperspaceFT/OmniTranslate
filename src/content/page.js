// 网页翻译：把页面拆成一段段文字，按需（滚动到附近时）分批发给模型，译文插在原文后面。
// 「双语对照」原文和译文都显示；「仅译文」把只含一段文字的块隐藏原文，混排的块仍显示双语。
// 页面后来加载的内容（无限滚动、单页应用切换）会自动接着翻；「显示原文」删除所有译文、恢复原状
(() => {
  const OT = globalThis.__omniTranslate;
  if (!OT || OT.page) return;
  OT.page = true;

  const XHTML = 'http://www.w3.org/1999/xhtml';
  // 整棵子树都不翻译、也不算进周围段落的元素
  const NEVER_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'BUTTON',
    'PRE', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO', 'IMG', 'PICTURE',
    'HEAD', 'TITLE', 'META', 'LINK', 'OMNI-TR', 'OMNI-TRANSLATE-UI',
  ]);
  // 行内代码：算在句子里（让模型看到完整的句子并原样保留），但一段里只有代码时不翻
  const CODE_TAGS = new Set(['CODE', 'KBD', 'SAMP', 'VAR', 'TT']);
  // 这些块里的译文另起一行显示
  const PARAGRAPH_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'DD', 'FIGCAPTION', 'CAPTION', 'SUMMARY']);
  // 重试也没用的错误：停止整页翻译，改好设置后自动重新开始
  const FATAL_CODES = new Set(['NO_KEY', 'AUTH', 'CONFIG', 'NOT_FOUND', 'QUOTA', 'STALE']);
  const SETTINGS_CODES = new Set(['NO_KEY', 'AUTH', 'CONFIG', 'NOT_FOUND', 'QUOTA']);
  const BATCH_CHARS = 2000;
  const BATCH_SEGMENTS = 25;
  const CONCURRENCY = 3;
  const MAX_SEGMENT = 5000;

  const state = {
    active: false,
    gen: 0,
    mode: 'bilingual',
    bilingualStyle: 'dimmed',
    targetLang: null,
    cacheKey: '',
    byContainer: new Map(), // 块元素 → 段列表
    processed: new WeakSet(),
    queue: [],
    inflight: new Set(),
    cache: new Map(), // 原文 → 译文（同一页面里重复出现的文字只翻一次）
    total: 0,
    done: 0,
    failed: 0,
    fatal: null,
    io: null,
    mo: null,
    pendingRoots: new Set(),
    pendingTargets: new Set(),
    mutationTimer: null,
    pumpTimer: null,
    pill: null,
    pillParts: null,
    pillShape: '',
    pillCollapsed: false,
  };

  function cacheSignature(config) {
    const sel = config?.pageSelection;
    return [config?.settings?.targetLang ?? '', sel?.providerId ?? '', sel?.model ?? '', sel?.reasoning ?? '', sel?.fast ? '1' : '0'].join('|');
  }

  function isFloatingBallShown() {
    const s = OT.config?.settings;
    if (!s || s.floatingBallEnabled === false) return false;
    return !(s.floatingBallDisabledSites ?? []).includes(location.hostname.toLowerCase());
  }

  // ---------- 拆分段落 ----------

  // XHTML 文档里 tagName 是小写，统一按大写比较
  const tagOf = (el) => el.localName.toUpperCase();

  let displayCache = new Map();
  function displayOf(el) {
    let value = displayCache.get(el);
    if (value === undefined) {
      value = getComputedStyle(el).display;
      displayCache.set(el, value);
    }
    return value;
  }

  function isBlock(el) {
    const display = displayOf(el);
    return !(display === 'inline' || display === 'contents' || display.startsWith('ruby'));
  }

  function isNever(el) {
    // 不是 HTML 的元素（SVG、MathML 等）里的文字是图标标题、样式之类，不翻
    return el.namespaceURI !== XHTML
      || NEVER_TAGS.has(tagOf(el))
      || el.isContentEditable
      || el.getAttribute('translate') === 'no'
      || el.classList.contains('notranslate');
  }

  function insideNever(el) {
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (isNever(node)) return true;
    }
    return false;
  }

  function nearestBlock(el) {
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (isBlock(node)) return node;
    }
    return document.body;
  }

  // 把块的直接子节点按「连续的行内内容」分组：遇到子块就断开。
  // mixed 表示块里除了这段文字还有别的东西（子块、图片等不翻译的元素、多段文字），「仅译文」时不能整块隐藏
  function runsOf(container) {
    const runs = [];
    let run = [];
    let mixed = false;
    const flush = () => {
      if (run.length) runs.push(run);
      run = [];
    };
    for (const child of container.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        run.push(child);
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const tag = tagOf(child);
        if (tag === 'OMNI-TR') continue;
        if (tag === 'BR') {
          run.push(child);
        } else if (isNever(child)) {
          mixed = true;
          if (isBlock(child)) flush();
        } else if (isBlock(child)) {
          mixed = true;
          flush();
        } else {
          run.push(child);
        }
      }
    }
    flush();
    return { runs, mixed: mixed || runs.length > 1 };
  }

  const CJK_END = /[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u;

  // 一组节点里属于这段的文字：跳过子块、不翻译的元素，<br> 算换行。
  // hidden 表示跳过了嵌套的子块或不翻译的元素（它们在「仅译文」时不能一起隐藏）
  function textOf(nodes) {
    let out = '';
    let codeOnly = true;
    let hidden = false;
    const visit = (node, inCode) => {
      if (node.nodeType === Node.TEXT_NODE) {
        out += node.nodeValue.replace(/\s+/g, ' ');
        if (!inCode && /\S/.test(node.nodeValue)) codeOnly = false;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = tagOf(node);
      if (tag === 'BR') {
        out += '\n';
        return;
      }
      if (tag === 'OMNI-TR') return;
      if (isNever(node) || isBlock(node)) {
        hidden = true;
        return;
      }
      // 紧挨着的两个元素（例如导航里 <a>Home</a><a>About</a>）靠 CSS 间距分开，文字之间补一个空格；
      // 中日韩文字不用空格分词，不补
      if (node.previousSibling?.nodeType === Node.ELEMENT_NODE && out && !CJK_END.test(out)) out += ' ';
      const code = inCode || CODE_TAGS.has(tag);
      for (const child of node.childNodes) visit(child, code);
    };
    for (const node of nodes) visit(node, false);
    const text = out.split('\n').map((line) => line.replace(/ {2,}/g, ' ').trim()).filter(Boolean).join('\n');
    return { text, codeOnly, hidden };
  }

  // 简体和繁体只差在一部分常用字上，数一数各自独有的字
  const SIMPLIFIED_ONLY = /[这们说时会来对国为个发经动过还后进问现实学样长东门见车头书关开让认给应该种没当无从两网页设计务与]/gu;
  const TRADITIONAL_ONLY = /[這們說時會來對國為個發經動過還後進問現實學樣長東門見車頭書關開讓認給應該種沒當無從兩網頁設計務與]/gu;

  function alreadyInTarget(text, target) {
    const count = (re) => (text.match(re) ?? []).length;
    const letters = count(/\p{L}/gu);
    if (!letters) return true;
    const han = count(/\p{Script=Han}/gu);
    const kana = count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
    const hangul = count(/\p{Script=Hangul}/gu);
    if (target.startsWith('zh')) {
      if (han / letters <= 0.5 || kana || hangul) return false;
      const simplified = count(SIMPLIFIED_ONLY);
      const traditional = count(TRADITIONAL_ONLY);
      return target === 'zh-TW' ? traditional >= simplified : simplified >= traditional;
    }
    if (target === 'ja') return kana > 0 && (kana + han) / letters > 0.5;
    if (target === 'ko') return hangul / letters > 0.5;
    if (target === 'ru' || target === 'uk') return count(/\p{Script=Cyrillic}/gu) / letters > 0.8;
    if (target === 'en') {
      // 只认得出明显的英文：纯 ASCII 字母，且有常见虚词或很短
      if (count(/[a-z]/gi) !== letters) return false;
      return /\b(the|and|of|to|is|are|in|for|with|on|this|that|you|it|be|was|from|by|or)\b/i.test(text)
        || text.split(/\s+/).length <= 2;
    }
    return false;
  }

  function worthTranslating({ text, codeOnly }) {
    if (codeOnly || text.length < 2 || text.length > MAX_SEGMENT) return false;
    if (!/\p{L}/u.test(text)) return false;
    if (/^(https?:\/\/|www\.)\S+$/i.test(text) || /^\S+@\S+\.\S+$/.test(text)) return false;
    return !alreadyInTarget(text, state.targetLang);
  }

  function collectContainer(container, force = false) {
    if (!container?.isConnected || insideNever(container)) return;
    if (state.processed.has(container) && !force) return;
    const { runs, mixed } = runsOf(container);
    const found = runs
      .map((nodes) => ({ nodes, ...textOf(nodes) }))
      .filter((run) => worthTranslating(run));

    const old = state.byContainer.get(container) ?? [];
    // 重新扫描时文字没变、译文也还在，就什么都不动（避免页面频繁更新时来回闪）
    if (force && old.length === found.length && old.every((seg, i) => seg.text === found[i].text && (seg.status !== 'done' || seg.el?.isConnected))) {
      old.forEach((seg, i) => { seg.nodes = found[i].nodes; });
      return;
    }
    clearContainer(container);
    state.processed.add(container);
    if (!found.length) return;

    const segs = found.map(({ nodes, text, hidden }) => ({
      container,
      nodes,
      text,
      mixed: mixed || hidden,
      status: 'pending',
      el: null,
      retried: false,
    }));
    state.byContainer.set(container, segs);
    state.total += segs.length;
    state.io.observe(container);
  }

  function clearContainer(container) {
    const old = state.byContainer.get(container);
    if (!old) return;
    for (const seg of old) {
      seg.status = 'dropped';
      seg.el?.remove();
    }
    state.total -= old.length;
    state.done -= old.filter((s) => s.done).length;
    state.failed -= old.filter((s) => s.failedCounted).length;
    state.byContainer.delete(container);
    removeOnly(container);
    state.io?.unobserve(container);
  }

  function scan(root) {
    if (!root?.isConnected) return;
    const start = root.nodeType === Node.ELEMENT_NODE ? root : root.parentElement;
    if (!start || OT.isOwnNode(start) || insideNever(start) || !document.body?.contains(start)) return;
    const containers = new Set();
    if (root.nodeType === Node.TEXT_NODE) {
      containers.add(nearestBlock(root.parentElement));
    } else {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (node.nodeType === Node.ELEMENT_NODE) return isNever(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
          return /\S/.test(node.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
      });
      for (let node = walker.nextNode(); node; node = walker.nextNode()) containers.add(nearestBlock(node.parentElement));
    }
    for (const container of containers) collectContainer(container);
  }

  // ---------- 调度和请求 ----------

  function onIntersect(entries, observer) {
    if (!state.active) return;
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      for (const seg of state.byContainer.get(entry.target) ?? []) {
        if (seg.status === 'pending') enqueue(seg);
      }
    }
  }

  function enqueue(seg) {
    const cached = state.cache.get(seg.text);
    if (cached) {
      apply(seg, cached);
      return;
    }
    // 已经因为配置问题停下来了：新滚进视野的段直接标失败，不要一直转圈
    if (state.fatal) {
      fail(seg, state.fatal.message);
      return;
    }
    seg.status = 'queued';
    showLoading(seg);
    state.queue.push(seg);
    schedulePump();
  }

  function schedulePump() {
    // 稍等一下再发，让同时进入视野的段落凑成一批
    if (!state.pumpTimer) state.pumpTimer = setTimeout(pump, 80);
  }

  function pump() {
    state.pumpTimer = null;
    while (state.active && !state.fatal && state.inflight.size < CONCURRENCY && state.queue.length) {
      const batch = [];
      let chars = 0;
      while (state.queue.length && batch.length < BATCH_SEGMENTS) {
        const seg = state.queue[0];
        if (seg.status !== 'queued') {
          state.queue.shift();
          continue;
        }
        if (!seg.container.isConnected) {
          // 块暂时被移出了页面（虚拟列表等）：放回待翻译，重新挂上后进入视野时再翻
          state.queue.shift();
          seg.status = 'pending';
          seg.el?.remove();
          state.io.observe(seg.container);
          continue;
        }
        if (batch.length && chars + seg.text.length > BATCH_CHARS) break;
        state.queue.shift();
        batch.push(seg);
        chars += seg.text.length;
      }
      if (batch.length) translateBatch(batch);
    }
    updatePill();
  }

  function translateBatch(batch) {
    const gen = state.gen;
    const texts = [...new Set(batch.map((seg) => seg.text))];
    for (const seg of batch) seg.status = 'loading';
    const handle = OT.runTask({ task: 'page', segments: texts, title: document.title, targetLang: state.targetLang });
    state.inflight.add(handle);
    updatePill();

    handle.promise.then((result) => {
      if (gen !== state.gen) return;
      texts.forEach((text, i) => {
        const translation = result.segments?.[i];
        if (translation) state.cache.set(text, translation);
      });
      for (const seg of batch) {
        if (seg.status !== 'loading') continue;
        const translation = state.cache.get(seg.text);
        if (translation) {
          apply(seg, translation);
        } else if (!seg.retried) {
          // 模型漏了这一段（常见于一批太长被截断），单独再试一次
          seg.retried = true;
          seg.status = 'queued';
          state.queue.push(seg);
        } else {
          fail(seg, '模型没有返回这一段的译文');
        }
      }
    }, (error) => {
      if (gen !== state.gen || error.code === 'ABORT') return;
      if (FATAL_CODES.has(error.code)) {
        // 配置问题重试也没用：停下来，把排队的段都标成失败
        state.fatal = error;
        for (const seg of state.queue) if (seg.status === 'queued') fail(seg, error.message);
        state.queue = [];
      }
      for (const seg of batch) if (seg.status === 'loading') fail(seg, error.message);
    }).finally(() => {
      state.inflight.delete(handle);
      if (gen !== state.gen) return;
      schedulePump();
      updatePill();
    });
  }

  // ---------- 显示译文 ----------

  function ensureEl(seg) {
    if (seg.el?.isConnected) return seg.el;
    const el = document.createElement('omni-tr');
    el.setAttribute('lang', state.targetLang);
    el.setAttribute('translate', 'no');
    el.dataset.style = state.bilingualStyle;
    const block = seg.text.length >= 40 || (PARAGRAPH_TAGS.has(tagOf(seg.container)) && seg.text.length >= 8);
    el.className = block ? 'omni-block' : 'omni-inline';
    const last = seg.nodes.findLast((node) => node.parentNode === seg.container);
    if (last) seg.container.insertBefore(el, last.nextSibling);
    else seg.container.append(el);
    seg.el = el;
    return el;
  }

  function showLoading(seg) {
    const el = ensureEl(seg);
    el.classList.remove('omni-error');
    el.classList.add('omni-loading');
    el.removeAttribute('title');
    el.textContent = '';
  }

  function apply(seg, translation) {
    if (seg.status === 'dropped') return;
    seg.status = 'done';
    if (!seg.done) {
      seg.done = true;
      state.done += 1;
    }
    if (seg.failedCounted) {
      seg.failedCounted = false;
      state.failed -= 1;
    }
    const el = ensureEl(seg);
    el.classList.remove('omni-loading', 'omni-error');
    el.removeAttribute('title');
    el.onclick = null;
    el.style.whiteSpace = translation.includes('\n') ? 'pre-line' : '';
    el.textContent = translation;
    applyMode(seg);
    updatePill();
  }

  function fail(seg, message) {
    if (seg.status === 'dropped') return;
    seg.status = 'error';
    if (!seg.failedCounted) {
      seg.failedCounted = true;
      state.failed += 1;
    }
    const el = ensureEl(seg);
    el.classList.remove('omni-loading');
    el.classList.add('omni-error');
    el.textContent = '翻译失败，点击重试';
    el.title = message;
    el.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      retry(seg);
    };
    updatePill();
  }

  function retry(seg) {
    if (seg.status !== 'error') return;
    state.fatal = null;
    seg.retried = false;
    seg.status = 'queued';
    showLoading(seg);
    state.queue.push(seg);
    schedulePump();
  }

  // 「仅译文」只用在整块就这一段文字的块上：隐藏原文（font-size: 0 藏直接的文字，子元素 display: none），
  // 译文用块原来的字号和行高显示。font-size: 0 会让以 em / ch 为单位的边距、宽度和列表符号也变成 0，
  // 所以先把算好的值存进 CSS 变量，page.css 里再用回去
  const ONLY_VARS = [
    ['--omni-fs', 'fontSize'], ['--omni-lh', 'lineHeight'],
    ['--omni-mt', 'marginTop'], ['--omni-mb', 'marginBottom'],
    ['--omni-pt', 'paddingTop'], ['--omni-pr', 'paddingRight'], ['--omni-pb', 'paddingBottom'], ['--omni-pl', 'paddingLeft'],
    ['--omni-maxw', 'maxWidth'], ['--omni-minw', 'minWidth'], ['--omni-minh', 'minHeight'], ['--omni-ti', 'textIndent'],
  ];

  function removeOnly(container) {
    if (!container.classList.contains('omni-only')) return;
    container.classList.remove('omni-only');
    for (const [name] of ONLY_VARS) container.style.removeProperty(name);
  }

  function applyMode(seg) {
    const container = seg.container;
    if (state.mode === 'translation' && !seg.mixed && seg.status === 'done' && seg.el) {
      if (container.classList.contains('omni-only')) return;
      const style = getComputedStyle(container);
      for (const [name, prop] of ONLY_VARS) container.style.setProperty(name, style[prop]);
      container.classList.add('omni-only');
    } else {
      removeOnly(container);
    }
  }

  function setMode(mode) {
    state.mode = mode === 'translation' ? 'translation' : 'bilingual';
    for (const segs of state.byContainer.values()) segs.forEach(applyMode);
    updatePill();
  }

  function setBilingualStyle(style) {
    state.bilingualStyle = style || 'dimmed';
    for (const segs of state.byContainer.values()) {
      for (const seg of segs) {
        if (seg.el) seg.el.dataset.style = state.bilingualStyle;
      }
    }
  }

  function retryFailed() {
    for (const segs of state.byContainer.values()) segs.filter((s) => s.status === 'error').forEach(retry);
  }

  // ---------- 动态内容 ----------

  function onMutations(records) {
    // 扩展重新加载后这里成了孤儿：自己清理掉，别再改页面
    if (!OT.contextValid()) {
      OT.dispose();
      return;
    }
    for (const record of records) {
      if (OT.isOwnNode(record.target)) continue;
      if (record.type === 'characterData') {
        state.pendingTargets.add(record.target.parentElement);
        continue;
      }
      const changed = [...record.addedNodes, ...record.removedNodes].filter((n) => !OT.isOwnNode(n));
      if (!changed.length) continue;
      state.pendingTargets.add(record.target);
      for (const node of record.addedNodes) if (!OT.isOwnNode(node)) state.pendingRoots.add(node);
    }
    if ((state.pendingRoots.size || state.pendingTargets.size) && !state.mutationTimer) {
      state.mutationTimer = setTimeout(flushMutations, 500);
    }
  }

  function flushMutations() {
    state.mutationTimer = null;
    if (!state.active) return;
    displayCache = new Map();
    const targets = [...state.pendingTargets];
    const roots = [...state.pendingRoots];
    state.pendingTargets.clear();
    state.pendingRoots.clear();
    // 被页面移除的块：不再计数，也别一直占着内存（无限滚动、虚拟列表）
    for (const container of [...state.byContainer.keys()]) {
      if (!container.isConnected) clearContainer(container);
    }
    // 已经翻过的块里文字变了：重新拆分（文字没变的话 collectContainer 什么都不做）
    for (const target of targets) {
      if (!target?.isConnected) continue;
      const container = nearestBlock(target);
      if (state.processed.has(container)) collectContainer(container, true);
    }
    for (const root of roots) scan(root);
    displayCache = new Map();
    updatePill();
  }

  // ---------- 开始 / 结束 ----------

  async function start() {
    await OT.ready;
    // 启动前刷新一次配置，避免 Popup / 设置页刚改动完（300ms 广播防抖内）立刻点翻译时读到旧配置
    await OT.loadConfig();
    if (!OT.config) throw new Error('设置还没加载好，请稍后再试');
    if (!document.body) throw new Error('这个页面没有可翻译的内容');
    stop();
    const settings = OT.config.settings;
    state.active = true;
    state.gen += 1;
    state.mode = settings.pageMode;
    state.bilingualStyle = settings.bilingualStyle || 'dimmed';
    // 缓存按语言 + 模型 + Fast + Effort 区分，任一变化都作废旧缓存
    const sig = cacheSignature(OT.config);
    if (state.cacheKey !== sig) state.cache.clear();
    state.cacheKey = sig;
    state.targetLang = settings.targetLang;
    state.fatal = null;
    state.pillCollapsed = false;

    const provider = OT.providerFor('page');
    if (!provider?.configured) {
      state.fatal = { message: `还没有填写 ${provider?.name ?? '模型服务'} 的 API Key`, code: 'NO_KEY' };
      updatePill();
      return;
    }

    state.io = new IntersectionObserver(onIntersect, { rootMargin: '600px 0px' });
    state.mo = new MutationObserver(onMutations);
    displayCache = new Map();
    scan(document.body);
    displayCache = new Map();
    // 观察整个文档而不是 body：有的网站（Turbo、PJAX）切换页面时会整个换掉 <body>
    state.mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    updatePill();
  }

  function stop() {
    state.gen += 1;
    state.active = false;
    for (const handle of state.inflight) handle.cancel();
    state.inflight.clear();
    state.io?.disconnect();
    state.mo?.disconnect();
    state.io = null;
    state.mo = null;
    clearTimeout(state.pumpTimer);
    clearTimeout(state.mutationTimer);
    state.pumpTimer = null;
    state.mutationTimer = null;
    state.pendingRoots.clear();
    state.pendingTargets.clear();
    for (const container of state.byContainer.keys()) removeOnly(container);
    document.querySelectorAll('omni-tr').forEach((el) => el.remove());
    document.querySelectorAll('.omni-only').forEach(removeOnly);
    state.byContainer.clear();
    state.processed = new WeakSet();
    state.queue = [];
    state.total = 0;
    state.done = 0;
    state.failed = 0;
    state.fatal = null;
    updatePill();
  }

  async function toggle() {
    if (state.active) {
      stop();
      return pageState();
    }
    await start();
    return pageState();
  }

  async function retranslate() {
    state.cache.clear();
    await start();
    return pageState();
  }

  function pageState() {
    return {
      active: state.active,
      mode: state.mode,
      total: state.total,
      done: state.done,
      failed: state.failed,
      busy: state.inflight.size > 0 || state.queue.length > 0,
      error: state.fatal?.message ?? null,
      fatalCode: state.fatal?.code ?? null,
      settingsNeeded: Boolean(state.fatal && SETTINGS_CODES.has(state.fatal.code)),
      cacheKey: state.cacheKey,
    };
  }

  // ---------- 状态条 ----------

  // 按钮的组成变了才重建，平时只改文字：翻译时每完成一段都会刷新，重建按钮会吞掉正在进行的点击
  function buildPill(shape) {
    const pill = state.pill;
    const parts = {};
    pill.classList.toggle('collapsed', state.pillCollapsed);
    if (state.pillCollapsed) {
      parts.bubble = OT.el('button', {
        class: 'bubble',
        title: '展开网页翻译状态',
        'aria-label': '展开网页翻译状态',
        onclick: () => {
          state.pillCollapsed = false;
          updatePill();
        },
      }, OT.icon('translate', 18));
      pill.replaceChildren(parts.bubble);
      state.pillParts = parts;
      state.pillShape = shape;
      return;
    }

    parts.dot = OT.el('span', { class: 'dot' });
    parts.text = OT.el('span');
    parts.label = OT.el('span', { class: 'label' }, [parts.dot, parts.text]);
    const children = [parts.label];
    if (state.fatal && SETTINGS_CODES.has(state.fatal.code)) {
      children.push(OT.el('button', { class: 'btn primary', onclick: () => OT.send({ type: 'openOptions' }).catch((e) => OT.toast(e.message)) }, '打开设置'));
    }
    if (!state.fatal && state.failed > 0) {
      parts.failedText = OT.el('span');
      children.push(OT.el('button', {
        class: 'btn',
        title: '重试失败的段落',
        onclick: () => {
          for (const segs of state.byContainer.values()) segs.filter((s) => s.status === 'error').forEach(retry);
        },
      }, [OT.icon('retry', 14), parts.failedText]));
    }
    children.push(
      OT.el('button', {
        class: 'btn',
        title: state.mode === 'bilingual' ? '只显示译文' : '原文和译文都显示',
        onclick: () => {
          const mode = state.mode === 'bilingual' ? 'translation' : 'bilingual';
          setMode(mode);
          OT.updateSettings({ pageMode: mode }).catch(() => {});
        },
      }, state.mode === 'bilingual' ? '仅译文' : '双语对照'),
      OT.el('button', { class: 'btn', onclick: stop }, '显示原文'),
      OT.el('button', {
        class: 'icon-btn',
        title: '收起',
        'aria-label': '收起',
        onclick: () => {
          state.pillCollapsed = true;
          updatePill();
        },
      }, OT.icon('close', 14)),
    );
    pill.replaceChildren(...children);
    state.pillParts = parts;
    state.pillShape = shape;
  }

  function updatePill() {
    OT.emitPageState(pageState());
    // 开启边缘悬浮球时由悬浮球承载进度与控制，避免右下角出现重复浮窗
    if (!state.active || isFloatingBallShown()) {
      state.pill?.remove();
      state.pill = null;
      state.pillShape = '';
      return;
    }
    const { root } = OT.host();
    if (!state.pill?.isConnected) {
      state.pill = OT.el('div', { class: 'ot pill', role: 'status' });
      state.pill.addEventListener('mousedown', (event) => event.preventDefault());
      root.append(state.pill);
      state.pillShape = '';
    }
    const shape = [state.pillCollapsed, state.fatal?.code ?? '', state.failed > 0, state.mode].join('|');
    if (shape !== state.pillShape) buildPill(shape);

    const busy = state.inflight.size > 0 || state.queue.length > 0;
    const parts = state.pillParts;
    if (state.pillCollapsed) {
      parts.bubble.classList.toggle('busy', busy);
      return;
    }
    parts.dot.className = `dot${state.fatal ? ' error' : busy ? ' busy' : ''}`;
    parts.text.textContent = state.fatal ? state.fatal.message
      : busy ? `翻译中 ${state.done}/${Math.max(state.total, state.done)}`
        : state.total ? `已翻译 ${state.done} 段` : '没有找到需要翻译的文字';
    parts.label.title = state.fatal?.message ?? '';
    if (parts.failedText) parts.failedText.textContent = `${state.failed} 段失败`;
  }

  // ---------- 消息和设置 ----------

  OT.onDispose(stop);
  OT.pageApi = { start, stop, toggle, retranslate, retryFailed, setMode, getState: pageState };

  OT.handlers.togglePage = () => toggle();
  OT.handlers.getPageState = () => pageState();

  // 设置变了：换了目标语言就按新语言重翻；改了显示方式或双语样式就切换；
  // 之前因为 Key、模型、接口地址等配置问题停下来的，设置一改就重新开始
  OT.onConfig((config) => {
    const settings = config.settings;
    if (settings.bilingualStyle && settings.bilingualStyle !== state.bilingualStyle) {
      setBilingualStyle(settings.bilingualStyle);
    }
    if (!state.active) return;
    if (settings.targetLang !== state.targetLang) {
      start().catch(() => {});
      return;
    }
    // 模型 / Fast / Effort 变化时清掉旧缓存，保证继续滚动翻译的新段落不会命中旧模型的缓存；
    // 不覆盖 state.cacheKey，让悬浮球面板仍可检测到配置变化并提示「用新设置重译」
    if (cacheSignature(config) !== state.cacheKey) state.cache.clear();
    if (settings.pageMode !== state.mode) setMode(settings.pageMode);
    if (state.fatal && SETTINGS_CODES.has(state.fatal.code) && OT.providerFor('page')?.configured) {
      start().catch(() => {});
      return;
    }
    updatePill();
  });

  // 「总是翻译此网站」
  OT.ready.then((config) => {
    if (config?.settings.autoTranslateSites.includes(location.hostname.toLowerCase()) && !state.active) start().catch(() => {});
  });
})();
