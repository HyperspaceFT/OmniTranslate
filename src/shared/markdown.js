// 极简 Markdown 渲染：标题、列表、引用、代码块、段落，行内的粗体、斜体和代码。
// 只生成 DOM 节点、不拼 HTML 字符串：模型输出里的标签不会被执行，也不受网页 Trusted Types 限制。
// 普通脚本（不是 ES Module）：内容脚本和扩展页面都能加载，通过 globalThis.OmniMarkdown 使用
(() => {
  if (globalThis.OmniMarkdown) return;

  const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s\n][^*\n]*\*)/g;

  function inline(text, doc) {
    const frag = doc.createDocumentFragment();
    let last = 0;
    for (const match of text.matchAll(INLINE)) {
      if (match.index > last) frag.append(text.slice(last, match.index));
      const token = match[0];
      let el;
      if (match[1]) {
        el = doc.createElement('code');
        el.textContent = token.slice(1, -1);
      } else if (match[2]) {
        el = doc.createElement('strong');
        el.append(inline(token.slice(2, -2), doc));
      } else {
        el = doc.createElement('em');
        el.append(inline(token.slice(1, -1), doc));
      }
      frag.append(el);
      last = match.index + token.length;
    }
    if (last < text.length) frag.append(text.slice(last));
    return frag;
  }

  function render(markdown, doc = document) {
    const root = doc.createDocumentFragment();
    let para = null;
    let list = null;
    let code = null;
    const closeBlocks = () => {
      para = null;
      list = null;
    };

    for (const line of String(markdown).replace(/\r\n?/g, '\n').split('\n')) {
      if (code) {
        if (/^\s*```/.test(line)) code = null;
        else code.textContent += (code.textContent ? '\n' : '') + line;
        continue;
      }
      if (/^\s*```/.test(line)) {
        closeBlocks();
        const pre = doc.createElement('pre');
        code = doc.createElement('code');
        pre.append(code);
        root.append(pre);
        continue;
      }
      if (!line.trim()) {
        closeBlocks();
        continue;
      }

      let match = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
      if (match) {
        closeBlocks();
        // 结果显示在小卡片里，标题整体降两级
        const heading = doc.createElement(`h${Math.min(match[1].length + 2, 6)}`);
        heading.append(inline(match[2], doc));
        root.append(heading);
        continue;
      }

      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        closeBlocks();
        root.append(doc.createElement('hr'));
        continue;
      }

      const bullet = line.match(/^\s*[-*+•]\s+(.*)$/);
      const ordered = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
      if (bullet || ordered) {
        para = null;
        const tag = bullet ? 'UL' : 'OL';
        if (!list || list.tagName !== tag) {
          list = doc.createElement(tag);
          if (ordered && ordered[1] !== '1') list.setAttribute('start', ordered[1]);
          root.append(list);
        }
        const item = doc.createElement('li');
        item.append(inline(bullet ? bullet[1] : ordered[2], doc));
        list.append(item);
        continue;
      }

      match = line.match(/^\s*>\s?(.*)$/);
      if (match) {
        list = null;
        if (!para || para.tagName !== 'BLOCKQUOTE') {
          para = doc.createElement('blockquote');
          root.append(para);
        } else {
          para.append(doc.createElement('br'));
        }
        para.append(inline(match[1], doc));
        continue;
      }

      list = null;
      if (!para || para.tagName !== 'P') {
        para = doc.createElement('p');
        root.append(para);
      } else {
        para.append(doc.createElement('br'));
      }
      para.append(inline(line.trim(), doc));
    }
    return root;
  }

  globalThis.OmniMarkdown = { render };
})();
