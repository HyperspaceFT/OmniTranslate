// 线条图标（24×24，描边用 currentColor）。用 createElementNS 生成，不用 innerHTML：
// 有的网站开了 Trusted Types，内容脚本里给 innerHTML 赋值会被拦下。
// 普通脚本：内容脚本和扩展页面共用，通过 globalThis.OmniIcons 使用
(() => {
  if (globalThis.OmniIcons) return;

  const NS = 'http://www.w3.org/2000/svg';
  const circle = (cx, cy, r) => ['circle', { cx, cy, r }];
  const rect = (x, y, width, height, rx) => ['rect', { x, y, width, height, rx }];

  const ICONS = {
    translate: ['M4 5h9M8.5 3v2M6.2 5c.9 3.2 3 5.6 6.3 7.3M10.8 5c-.9 3.2-3 5.6-6.3 7.3', 'M13 21l4-9 4 9M14.4 18h5.2'],
    polish: ['M10 3l1.9 5.1L17 10l-5.1 1.9L10 17l-1.9-5.1L3 10l5.1-1.9z', 'M18 14l.9 2.1L21 17l-2.1.9L18 20l-.9-2.1L15 17l2.1-.9z'],
    grammar: ['M3 18l4.5-12L12 18M4.6 14h5.8', 'M14 14.5l2.8 2.8L22 11'],
    summarize: ['M4 6h16M4 10h16M4 14h11M4 18h7'],
    explain: [circle(12, 12, 9), 'M9.6 9.3a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.5v.5', 'M12 17h.01'],
    copy: [rect(9, 9, 11, 11, 2), 'M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3'],
    sidepanel: [rect(3, 4, 18, 16, 2.5), 'M15 4v16'],
    close: ['M6 6l12 12M18 6L6 18'],
    retry: ['M4 12a8 8 0 0 1 14-5.3L20 9', 'M20 4v5h-5', 'M20 12a8 8 0 0 1-14 5.3L4 15', 'M4 20v-5h5'],
    check: ['M5 12.5l4.5 4.5L19 7'],
    replace: ['M4 8h12l-3-3M20 16H8l3 3'],
    stop: [rect(6, 6, 12, 12, 2)],
    settings: ['M12 2.8l1.7 2.4 2.9-.6.6 2.9 2.4 1.7-1.3 2.8 1.3 2.8-2.4 1.7-.6 2.9-2.9-.6-1.7 2.4-1.7-2.4-2.9.6-.6-2.9-2.4-1.7 1.3-2.8-1.3-2.8 2.4-1.7.6-2.9 2.9.6z', circle(12, 12, 3)],
    globe: [circle(12, 12, 9), 'M3 12h18M12 3c2.5 2.7 3.7 5.7 3.7 9s-1.2 6.3-3.7 9c-2.5-2.7-3.7-5.7-3.7-9S9.5 5.7 12 3z'],
    swap: ['M7 4L3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7'],
    history: ['M3 12a9 9 0 1 0 3-6.7L3 8', 'M3 3v5h5', 'M12 7v5l3 2'],
    trash: ['M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13'],
    eye: ['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z', circle(12, 12, 3)],
    external: ['M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'],
    send: ['M4 12l16-8-6 16-2.5-6.5z', 'M11.5 13.5L20 4'],
    chevronDown: ['M6 9l6 6 6-6'],
    zap: ['M13 2L4 14h7l-1 8 9-12h-7l1-8z'],
    sparkles: ['M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z', 'M18.5 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z'],
    sliders: ['M4 7h16M4 17h16', circle(9, 7, 2), circle(15, 17, 2)],
    eyeOff: ['M3 3l18 18', 'M10.6 10.6a2.8 2.8 0 0 0 3.8 3.8', 'M9.9 5.2A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-4.1 5', 'M6.5 6.6C3.9 8.4 2 12 2 12s3.6 7 10 7a10.4 10.4 0 0 0 3.7-.7'],
    plus: ['M12 5v14M5 12h14'],
    search: [circle(11, 11, 7), 'M20 20l-3.5-3.5'],
    pin: ['M12 17v5', 'M9 4h6l1 6 3 3H5l3-3 1-6z'],
    dock: [rect(3, 4, 18, 16, 3), circle(17, 12, 2)],
  };

  function create(name, size = 16) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const shape of ICONS[name] ?? []) {
      const [tag, attrs] = typeof shape === 'string' ? ['path', { d: shape }] : shape;
      const el = document.createElementNS(NS, tag);
      for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
      svg.append(el);
    }
    return svg;
  }

  globalThis.OmniIcons = { create };
})();
