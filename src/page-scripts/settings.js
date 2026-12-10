'use strict';
const DOM_PRELUDE = require('./prelude');
module.exports = `(() => {
  ${DOM_PRELUDE}
  const selected = el => el.checked === true || el.getAttribute('aria-checked') === 'true' ||
    el.getAttribute('aria-pressed') === 'true' || el.getAttribute('data-state') === 'checked';
  const optional = label => !/notwendig|essential|strictly necessary|erforderlich|technisch notwendig/i.test(label || '');
  const oneTrust = document.querySelector('#onetrust-pc-sdk');
  if (oneTrust) {
    const panelRect = oneTrust.getBoundingClientRect();
    const panelStyle = getComputedStyle(oneTrust);
    if (panelRect.width > 5 && panelRect.height > 5 && panelStyle.display !== 'none' && panelStyle.visibility !== 'hidden') {
      const toggles = [...oneTrust.querySelectorAll('input.category-switch-handler')].filter(el => {
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
        const label = oneTrust.querySelector('label[for="' + el.id + '"]');
        const rect = label?.getBoundingClientRect();
        const group = el.getAttribute('data-optanongroupid');
        const tab = group && oneTrust.querySelector('[role="tab"][aria-controls="ot-desc-id-' + group + '"]');
        const tabRect = tab?.getBoundingClientRect();
        return (rect?.width > 5 && rect?.height > 5 && getComputedStyle(label).visibility !== 'hidden') ||
          (tabRect?.width > 5 && tabRect?.height > 5 && getComputedStyle(tab).visibility !== 'hidden');
      });
      const exposed = toggles.some(el => {
        const label = oneTrust.querySelector('label[for="' + el.id + '"]');
        const rect = label?.getBoundingClientRect();
        return rect?.width > 5 && rect?.height > 5;
      });
      if (exposed) return {
        text: (oneTrust.innerText || '').slice(0, 20000),
        controls: toggles.map(el => oneTrust.querySelector('label[for="' + el.id + '"]')?.innerText?.trim() || el.id),
        categoryCount: toggles.length, serviceCount: 0,
        preselected: toggles.filter(el => selected(el) && optional(oneTrust.querySelector('label[for="' + el.id + '"]')?.innerText || el.id))
          .map(el => oneTrust.querySelector('label[for="' + el.id + '"]')?.innerText?.trim() || el.id)
      };
    }
  }
  const cookieFirst = [...document.querySelectorAll('.cookiefirst-root')].find(el => {
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    return rect.width > 5 && rect.height > 5 && style.display !== 'none' && style.visibility !== 'hidden';
  });
  if (cookieFirst) {
    const categorySwitches = [...cookieFirst.querySelectorAll('[data-testid="categorySwitch"][role="checkbox"]')].filter(el => {
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      return !el.disabled && el.getAttribute('aria-disabled') !== 'true' &&
        rect.width > 5 && rect.height > 5 && style.display !== 'none' && style.visibility !== 'hidden';
    });
    if (categorySwitches.length) return {
      text: (cookieFirst.innerText || '').slice(0, 20000),
      controls: categorySwitches.map(el => (el.getAttribute('aria-label') || '').trim()).filter(Boolean),
      categoryCount: categorySwitches.length, serviceCount: 0,
      preselected: categorySwitches.filter(el => selected(el) && optional(el.getAttribute('aria-label')))
        .map(el => el.getAttribute('aria-label') || 'Kategorie')
    };
  }
  const usercentricsRoot = document.querySelector('#usercentrics-root');
  const nodes = usercentricsRoot?.children.length ? [usercentricsRoot, ...all(usercentricsRoot)] : all(document);
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 5 && r.height > 5 && s.display !== 'none' && s.visibility !== 'hidden' && !el.closest('[inert],[aria-hidden="true"]'); };
  const ucV3Tabs = nodes.filter(el => el.matches('[role="tab"][aria-controls="categoriesPanel"],[role="tab"][aria-controls="servicesPanel"]') && visible(el));
  if (ucV3Tabs.length === 2) {
    const panel = nodes.find(el => ['categoriesPanel', 'servicesPanel'].includes(el.id) && visible(el));
    if (panel) {
      const prefix = panel.id === 'categoriesPanel' ? 'uc-category-' : 'uc-service-';
      const switches = all(panel).filter(el => el.matches('[role="switch"],input[type="checkbox"]') && el.id.startsWith(prefix) &&
        !el.disabled && el.getAttribute('aria-disabled') !== 'true' && visible(el));
      if (switches.length) {
        const label = el => (el.getAttribute('aria-label') || el.closest('label')?.innerText || el.parentElement?.innerText || el.id).trim();
        return { text: (panel.innerText || '').slice(0, 20000), controls: switches.map(label),
          categoryCount: panel.id === 'categoriesPanel' ? switches.length : 0,
          serviceCount: panel.id === 'servicesPanel' ? switches.length : 0,
          preselected: switches.filter(el => selected(el) && optional(label(el))).map(label) };
      }
    }
  }
  const detailFields = nodes.filter(el => el.matches('fieldset') && visible(el) && el.querySelector('legend') &&
    [...el.querySelectorAll('button')].some(button => visible(button) && /^(?:details(?: anzeigen| verbergen)?|show details|hide details|view details)$/i.test((button.innerText || '').trim())));
  if (detailFields.length) {
    const categories = detailFields.filter(field => [...field.querySelectorAll('input[type="checkbox"],[role="switch"]')]
      .some(input => !input.disabled && input.getAttribute('aria-disabled') !== 'true' && visible(input.closest('label') || input)));
    if (categories.length) return { text: detailFields.map(field => (field.innerText || '').trim()).join(' | ').slice(0, 20000),
      controls: categories.map(field => (field.querySelector('legend')?.innerText || '').trim()),
      categoryCount: categories.length, serviceCount: 0,
      preselected: categories.filter(field => [...field.querySelectorAll('input[type="checkbox"],[role="switch"]')].some(selected) &&
        optional(field.querySelector('legend')?.innerText)).map(field => (field.querySelector('legend')?.innerText || '').trim()) };
  }
  const groupedCmp = nodes.find(el => el.id === 'cmp-settings' && visible(el));
  if (groupedCmp) {
    const categories = all(groupedCmp).filter(el => el.matches('input[type="checkbox"][id^="cookie-group-"]') && !el.disabled);
    const services = all(groupedCmp).filter(el => el.matches('input[type="checkbox"][id^="app-"]') && !el.disabled && visible(el));
    return { text: (groupedCmp.innerText || '').slice(0, 20000),
      controls: [...categories, ...services].map(el => el.getAttribute('aria-label') || el.id),
      categoryCount: categories.length, serviceCount: services.length,
      preselected: [...categories, ...services].filter(el => selected(el) && optional(el.getAttribute('aria-label') || el.id))
        .map(el => el.getAttribute('aria-label') || el.id) };
  }
  const panels = nodes.filter(el => !el.matches('html,body') && el.matches('[role="dialog"],dialog,[id*="consent" i],[id*="cookie" i],[class*="consent" i],[class*="cookie" i],[id*="uc-" i],#ccm-control-panel,#cmp-settings,.brlbs-cmpnt-dialog')).filter(visible).sort((a,b) => {
    const toggles = el => el.querySelectorAll('input[type="checkbox"], [role="switch"], [aria-checked]').length;
    return toggles(b) - toggles(a) || (a.innerText || '').length - (b.innerText || '').length;
  });
  const panel = panels[0];
  const panelNodes = panel ? all(panel) : nodes;
  const selectedView = label => panelNodes.some(el => el.matches('button') && (el.innerText || '').trim() === label && (/selected/i.test(String(el.className)) || el.getAttribute('aria-pressed') === 'true'));
  const purposeView = selectedView('Nach Zweck anzeigen'), partnerView = selectedView('Nach Partner anzeigen');
  const controls = panelNodes.filter(el => el.matches('input[type="checkbox"], [role="switch"], button[aria-pressed], [aria-checked]')).filter(el => (visible(el) || (el.matches('input[type="checkbox"]') && ([...(el.labels || [])].some(visible) || (el.closest('.ccm-control-panel--purpose') && visible(el.closest('.ccm-control-panel--purpose'))) || (el.closest('label') && visible(el.closest('label')))))) && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getAttribute('aria-readonly') !== 'true').map(el => {
    const labelledBy = (el.getAttribute('aria-labelledby') || '').split(/\\s+/).map(id => el.getRootNode().getElementById?.(id)?.innerText || '').join(' ');
    const associatedLabels = el.labels ? [...el.labels].map(label => label.innerText || '').join(' ') : '';
    const text = [el.getAttribute('aria-label'), labelledBy, associatedLabels, el.closest('label')?.innerText, el.parentElement?.innerText, el.parentElement?.parentElement?.innerText].map(x => (x || '').trim().replace(/\\s+/g, ' ')).find(Boolean)?.slice(0, 220) || '';
    return { text, selected: selected(el), category: !!el.closest('.cf3-cat,.ccm-control-panel--purpose,#cn-selects,[id*="categor" i],[class*="categor" i]') || /categoryconsent/i.test(el.getAttribute('data-action-type') || '') };
  }).filter(x => x.text);
  const text = (panels.find(x => (x.innerText || '').length < 20000 && (x.innerText || '').length > 30)?.innerText || document.body.innerText || '').slice(0, 20000);
  const optionalControls = controls.filter(x => optional(x.text));
  const categories = optionalControls.filter(x => purposeView || x.category || /marketing|werbung|advertising|statistik|statistic|analyse|analytics|funktional|functional|performance|präferenz|preferences|externe medien/i.test(x.text));
  const services = optionalControls.filter(x => partnerView || /google|facebook|meta|hotjar|tiktok|youtube|microsoft|amazon|linkedin|matomo|pinterest|snapchat/i.test(x.text));
  return { text, controls: controls.slice(0, 60).map(x => x.text), categoryCount: categories.length, serviceCount: services.length,
    preselected: [...new Set([...categories, ...services].filter(x => x.selected).map(x => x.text))].slice(0, 20) };
})()`;
