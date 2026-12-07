'use strict';

module.exports = `
  function all(root, depth = 0) {
    const items = [...root.querySelectorAll('*')];
    if (depth < 2) for (const el of items) {
      const shadow = el.shadowRoot || el.__consentaugeShadowRoot;
      if (shadow) items.push(...all(shadow, depth + 1));
    }
    return items;
  }
  function deepHit(x, y) {
    let hit = document.elementFromPoint(x, y);
    while ((hit?.shadowRoot || hit?.__consentaugeShadowRoot)?.elementFromPoint(x, y))
      hit = (hit.shadowRoot || hit.__consentaugeShadowRoot).elementFromPoint(x, y);
    return hit;
  }
`;
