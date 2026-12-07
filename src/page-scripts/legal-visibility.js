'use strict';
module.exports = `(() => {
  const root = document.querySelector('main,[role="main"],article') || document.body;
  const text = [...root.querySelectorAll('h1,h2,h3,p,li')].filter(el => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return (el.innerText || '').trim().length > 20 && r.width > 50 && r.height > 8 && r.bottom > 80 && r.top < innerHeight - 30 && s.visibility !== 'hidden';
  }).slice(0, 14);
  let blocked = 0, sampled = 0;
  for (const el of text) {
    const r = el.getBoundingClientRect();
    const x = Math.max(2, Math.min(innerWidth - 2, r.x + Math.min(r.width / 2, 300)));
    const y = Math.max(80, Math.min(innerHeight - 30, r.y + Math.min(r.height / 2, 20)));
    if (y < r.top || y > r.bottom) continue;
    sampled++;
    let hit = document.elementFromPoint(x, y);
    while ((hit?.shadowRoot || hit?.__consentaugeShadowRoot)?.elementFromPoint(x, y)) hit = (hit.shadowRoot || hit.__consentaugeShadowRoot).elementFromPoint(x, y);
    if (hit === el || el.contains(hit)) continue;
    for (let node = hit; node; node = node.parentNode || node.getRootNode()?.host) {
      if (node.nodeType !== 1) continue;
      if (/usercentrics|cookiebot|onetrust|didomi|borlabs|consent|cookie|cmp|overlay/i.test(String(node.id || '') + ' ' + String(node.className || ''))) { blocked++; break; }
    }
  }
  return { sampled, blocked };
})()`;
