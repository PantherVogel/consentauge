'use strict';
const DOM_PRELUDE = require('./prelude');
module.exports = `(() => {
  ${DOM_PRELUDE}
  const pattern = /cookie.{0,25}(einstellung|settings|preferences|auswahl)|manage\\s+(?:your\\s+|my\\s+)?cookies?|consent.{0,25}(settings|widerruf)|privacy.{0,20}(settings|preferences)|einwilligung.{0,25}(widerrufen|ändern|einstellung)|datenschutz.{0,15}einstellung|privatsph(?:ä|ae)re.{0,15}einstellung/i;
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 8 && r.height > 8 && s.display !== 'none' && s.visibility !== 'hidden' && !el.closest('[inert],[aria-hidden="true"]'); };
  const candidates = all(document).filter(el => el.matches('a,button,[role="button"],.ot-sdk-show-settings')).map(el => ({ el, text: (el.getAttribute('aria-label') || el.textContent || el.title || '').trim().replace(/\\s+/g, ' ').slice(0, 140) })).filter(x => pattern.test(x.text) || x.el.matches('a[href*="CCM.openWidget" i],.ot-sdk-show-settings,#uc-privacy-button,[data-testid="uc-privacy-button"]') ||
    /^cookies?$/i.test(x.text) && !!x.el.closest('footer,[role="contentinfo"],#footer,.footer')).filter(x => visible(x.el))
    .sort((a, b) => Number(!!b.el.closest('footer,[role="contentinfo"],#footer,.footer')) - Number(!!a.el.closest('footer,[role="contentinfo"],#footer,.footer'))).slice(0, 30);
  if (!candidates.length) return null;
  let fallback = null;
  for (const target of candidates) {
    target.el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const r = target.el.getBoundingClientRect();
    const hit = deepHit(r.x + r.width/2, r.y + r.height/2);
    const clickable = target.el === hit || target.el.contains(hit);
    let obstructionClose = null;
    if (!clickable && hit) for (let cover = hit; cover && cover !== document.body; cover = cover.parentElement) {
      const style = getComputedStyle(cover);
      if (!['fixed', 'sticky'].includes(style.position) && !/sticky|overlay|modal/i.test(String(cover.className))) continue;
      const close = [...cover.querySelectorAll('button,[role="button"]')].find(el => visible(el) &&
        /close|schlie[ßs]en|dismiss|^(?:×|✕|x)$/i.test(((el.getAttribute('aria-label') || el.title || el.innerText || '') + ' ' + el.id).trim()));
      if (!close) continue;
      const closeRect = close.getBoundingClientRect();
      obstructionClose = { x: closeRect.x, y: closeRect.y, width: closeRect.width, height: closeRect.height };
      break;
    }
    const found = { text: target.text, clickable, rect: { x:r.x, y:r.y, width:r.width, height:r.height }, obstructionClose };
    if (found.clickable) return found;
    fallback ||= found;
  }
  return fallback;
})()`;
