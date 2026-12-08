'use strict';
const DOM_PRELUDE = require('./prelude');
module.exports = `(() => {
  ${DOM_PRELUDE}
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 5 && r.height > 5 && s.display !== 'none' && s.visibility !== 'hidden' && !el.closest('[inert],[aria-hidden="true"]'); };
  const oneTrust = document.querySelector('#onetrust-pc-sdk');
  if (oneTrust && visible(oneTrust)) {
    const tabs = [...oneTrust.querySelectorAll('.category-menu-switch-handler[role="tab"][aria-controls^="ot-desc-id-"]')]
      .filter(el => visible(el) && !/notwendig|erforderlich|necessary|essential/i.test(el.innerText || ''));
    const target = tabs.some(el => el.getAttribute('aria-selected') === 'true') ? null : tabs[0];
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount: 0, cookieCount: tabs.length, cookieKind: 'Cookie-Kategorien', panelFound: true,
      target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  const usercentricsRoot = document.querySelector('#usercentrics-root');
  const nodes = usercentricsRoot?.children.length ? [usercentricsRoot, ...all(usercentricsRoot)] : all(document);
  const detailFields = nodes.filter(el => el.matches('fieldset') && visible(el) && el.querySelector('legend') &&
    [...el.querySelectorAll('button')].some(button => visible(button) && /^(?:details(?: anzeigen| verbergen)?|show details|hide details|view details)$/i.test((button.innerText || '').trim())));
  if (detailFields.length) {
    const names = detailFields.flatMap(field => [...field.querySelectorAll('ul li')].filter(visible).map(item => {
      const parts = [...item.querySelectorAll('p,dt,dd')].map(part => (part.innerText || '').trim());
      const nameIndex = parts.findIndex(part => /^name:?$/i.test(part));
      return nameIndex >= 0 ? parts[nameIndex + 1] || '' : '';
    })).filter(Boolean);
    const targetField = detailFields.find(field => [...field.querySelectorAll('button')]
      .some(button => visible(button) && /^(?:details(?: anzeigen)?|show details|view details)$/i.test((button.innerText || '').trim())));
    const target = targetField && [...targetField.querySelectorAll('button')]
      .find(button => visible(button) && /^(?:details(?: anzeigen)?|show details|view details)$/i.test((button.innerText || '').trim()));
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount: new Set(names).size, cookieCount: detailFields.length,
      serviceKind: 'Services', cookieKind: 'Cookie-Kategorien', panelFound: true,
      target: rect ? { text: (target.innerText || '').trim(), key: (targetField.querySelector('legend')?.innerText || '').trim(),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  const groupedCmp = nodes.find(el => el.id === 'cmp-settings' && visible(el));
  if (groupedCmp) {
    const items = all(groupedCmp);
    const categories = items.filter(el => el.matches('input[type="checkbox"][id^="cookie-group-"]') && !el.disabled);
    const services = items.filter(el => el.matches('input[type="checkbox"][id^="app-"]') && !el.disabled && visible(el));
    const target = items.find(el => el.matches('button[id^="cookie-group-toggle-"]') && visible(el) && el.getAttribute('aria-expanded') !== 'true');
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount: services.length, cookieCount: categories.length,
      serviceKind: 'Services', cookieKind: 'Cookie-Kategorien', panelFound: true,
      target: rect ? { text: (target.getAttribute('aria-label') || target.innerText || target.id).trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  const consentManager = nodes.find(el => el.matches('.wt-consent-manager') && visible(el));
  if (consentManager) {
    const items = all(consentManager);
    const categories = items.filter(el => el.matches('button.consent-type-button') && visible(el));
    const services = items.filter(el => el.matches('input[name^="wt-consent-party-"]') && visible(el.closest('label') || el))
      .map(el => (el.closest('label')?.innerText || '').trim()).filter(Boolean);
    const target = categories.find(el => !el.classList.contains('active') && !/required|necessary|essential|notwendig/i.test(el.innerText || ''));
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount: new Set(services).size, cookieCount: categories.length,
      serviceKind: 'Services', cookieKind: 'Cookie-Kategorien', panelFound: true,
      target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  const usercentricsTabList = nodes.find(el => el.id === 'uc-tab-list' && visible(el));
  if (usercentricsTabList) {
    const listCount = panelId => {
      const panel = nodes.find(el => el.id === panelId && visible(el));
      return panel ? new Set([...panel.querySelectorAll('[data-testid="uc-expandable-card"] [role="heading"]')]
        .filter(visible).map(el => (el.innerText || '').trim()).filter(Boolean)).size : 0;
    };
    const serviceCount = listCount('uc-panel-services');
    const cookieCount = listCount('uc-panel-categories');
    const tab = controls => nodes.find(el => el.matches('[role="tab"]') && el.getAttribute('aria-controls') === controls && visible(el) && el.getAttribute('aria-selected') !== 'true');
    const target = !serviceCount ? tab('uc-panel-services') : !cookieCount ? tab('uc-panel-categories') : null;
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount, cookieCount, serviceKind: 'Services', cookieKind: 'Cookie-Kategorien', panelFound: true,
      target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  // Usercentrics v3 (aside#usercentrics-cmp-ui): Registerkarten mit #categoriesPanel/#servicesPanel und je einem Schalter pro Eintrag.
  const ucPanelTab = controls => nodes.find(el => el.matches('[role="tab"]') && el.getAttribute('aria-controls') === controls && visible(el));
  if (ucPanelTab('categoriesPanel') && ucPanelTab('servicesPanel')) {
    const entries = (panelId, prefix) => {
      const panel = nodes.find(el => el.id === panelId && visible(el));
      if (!panel) return 0;
      return new Set(all(panel).filter(el => el.matches('[role="switch"],input[type="checkbox"]') && (el.id || '').startsWith(prefix))
        .map(el => el.id)).size;
    };
    const cookieCount = entries('categoriesPanel', 'uc-category-');
    const serviceCount = entries('servicesPanel', 'uc-service-');
    const unselected = controls => { const tab = ucPanelTab(controls); return tab && tab.getAttribute('aria-selected') !== 'true' ? tab : null; };
    const target = !serviceCount ? unselected('servicesPanel') : !cookieCount ? unselected('categoriesPanel') : null;
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount, cookieCount, serviceKind: 'Services', cookieKind: 'Cookie-Kategorien', panelFound: true,
      target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  const usercentricsTabs = nodes.find(el => el.id === 'uc-tabs-header' && visible(el));
  if (usercentricsTabs) {
    const categoryTab = nodes.find(el => el.id === 'categories-tab-button' && visible(el));
    const serviceTab = nodes.find(el => el.id === 'services-tab-button' && visible(el));
    if (categoryTab && serviceTab) {
      const titles = () => new Set(nodes.filter(el => el.matches('.uc-expandable-card') && visible(el))
        .map(el => (el.querySelector('.uc-card-title,.list-item-header-title')?.innerText || '').trim()).filter(Boolean)).size;
      const categoryView = categoryTab.classList.contains('active');
      const serviceView = serviceTab.classList.contains('active');
      const cookieCount = categoryView ? titles() : 0;
      const serviceCount = serviceView ? titles() : 0;
      const target = categoryView ? serviceTab : serviceView ? categoryTab : null;
      target?.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = target?.getBoundingClientRect();
      return { serviceCount, cookieCount, serviceKind: 'Services', cookieKind: 'Cookie-Kategorien', panelFound: true,
        target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
    }
    const listedNames = selector => new Set(nodes.filter(el => el.matches(selector) && visible(el))
      .map(el => (el.querySelector('.uc-card-title,.list-item-header-title')?.innerText || '').trim())
      .filter(Boolean)).size;
    const serviceCount = listedNames('[id^="iab-vendor-"].uc-expandable-card,[id^="non-iab-vendor-"].uc-expandable-card');
    const cookieCount = listedNames('[id^="purpose-"].uc-expandable-card,[id^="special-purpose-"].uc-expandable-card');
    const target = !serviceCount ? nodes.find(el => el.id === 'vendors-tab-button' && visible(el) && el.getAttribute('aria-selected') !== 'true') :
      !cookieCount ? nodes.find(el => el.id === 'purposes-tab-button' && visible(el) && el.getAttribute('aria-selected') !== 'true') : null;
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount, cookieCount, serviceKind: 'Anbieter/Services', cookieKind: 'Cookie-Zwecke', panelFound: true,
      target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  const cookiebot = nodes.find(el => el.id === 'CybotCookiebotDialog' && visible(el));
  if (cookiebot) {
    const categories = all(cookiebot).filter(el => el.matches('.CybotCookiebotDialogDetailBodyContentCookieContainerButton') && visible(el));
    const providers = all(cookiebot).filter(el => el.matches('.CybotCookiebotDialogDetailBodyContentCookieProvider') && visible(el));
    const cookieNames = all(cookiebot).filter(el => el.matches('.CybotCookiebotDialogDetailBodyContentCookieInfoTitle') && visible(el));
    const target = categories.find(el => el.getAttribute('aria-expanded') !== 'true' && /[1-9]/.test(el.innerText || ''));
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount: new Set(providers.map(el => (el.innerText || '').replace(/\\d+\\s*$/, '').trim()).filter(Boolean)).size,
      cookieCount: cookieNames.length || categories.length,
      serviceKind: 'Services', cookieKind: cookieNames.length ? 'Cookie-Namen' : 'Cookie-Kategorien',
      panelFound: categories.length > 0,
      target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x:rect.x, y:rect.y, width:rect.width, height:rect.height } } : null };
  }
  const cookieYes = nodes.find(el => el.matches('.cky-modal-open') && visible(el));
  if (cookieYes) {
    const categories = all(cookieYes).filter(el => el.matches('.cky-accordion-btn') && visible(el));
    const cookies = all(cookieYes).filter(el => el.matches('.cky-cookie-des-table') && visible(el))
      .map(el => [...el.querySelectorAll('li')].find(li => /^cookie$/i.test((li.firstElementChild?.innerText || '').trim()))?.lastElementChild?.innerText?.trim())
      .filter(Boolean);
    const target = categories.find(el => el.getAttribute('aria-expanded') !== 'true');
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = target?.getBoundingClientRect();
    return { serviceCount: categories.length, cookieCount: new Set(cookies).size,
      serviceKind: 'Kategorien/Zwecke', cookieKind: 'Cookie-Namen', panelFound: true,
      target: r ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x:r.x, y:r.y, width:r.width, height:r.height } } : null };
  }
  const borlabs = nodes.find(el => el.matches('.brlbs-cmpnt-dialog-details') && visible(el));
  if (borlabs) {
    const items = all(borlabs), servicesTab = items.find(el => el.matches('.brlbs-cmpnt-tab') && (el.innerText || '').trim() === 'Services');
    const onServicesTab = servicesTab && /brlbs-cmpnt-tab-active/.test(String(servicesTab.className));
    const services = onServicesTab ? items.filter(el => el.matches('article[data-borlabs-service-id]') && visible(el)) : [];
    const cookieNames = items.filter(el => el.matches('dt') && visible(el) && /^name:?$/i.test((el.innerText || '').trim()))
      .map(el => (el.nextElementSibling?.innerText || '').trim()).filter(Boolean);
    const info = services.find(el => el.querySelector('.brlbs-cmpnt-accordion-toggle') && /informationen anzeigen/i.test(el.querySelector('.brlbs-cmpnt-accordion-toggle').innerText || ''))?.querySelector('.brlbs-cmpnt-accordion-toggle');
    const target = !onServicesTab ? servicesTab : !cookieNames.length ? info : null;
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = target?.getBoundingClientRect();
    return { serviceCount: services.length, cookieCount: new Set(cookieNames).size,
      serviceKind: 'Services', cookieKind: 'Cookie-Namen', panelFound: true,
      target: r ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x:r.x, y:r.y, width:r.width, height:r.height } } : null };
  }
  const roots = nodes.filter(el => !el.matches('html,body') && el.matches('dialog[open],[role="dialog"],[id*="cookie" i],[class*="cookie" i],[id*="consent" i],[class*="consent" i],#ccm-control-panel,#ccm-details'))
    .filter(el => visible(el) && (/cookie|consent|datenschutz|privacy|einwilligung/i.test((el.innerText || '').slice(0, 2000)) || el.matches('#ccm-control-panel,#ccm-details')))
    .sort((a,b) => {
      const score = el => (el.matches('dialog[open],[role="dialog"]') ? 20 : 0) + Math.min(30, el.querySelectorAll('input[type="checkbox"],[role="switch"]').length) + el.querySelectorAll('dt,tbody tr,[role="listitem"]').length;
      return score(b) - score(a);
    });
  const root = roots[0];
  if (!root) return { serviceCount: 0, cookieCount: 0, target: null, panelFound: false };
  const items = all(root), shown = items.filter(visible);
  const terms = shown.filter(el => el.matches('dt') && (el.innerText || '').trim().length > 1);
  const rows = shown.filter(el => el.matches('tbody tr,[role="row"]'));
  const cookieRows = rows.filter(el => /cookie|domain|anbieter|provider|expiry|ablauf|typ|type/i.test(el.closest('table,[role="table"]')?.innerText?.slice(0, 400) || '') && (el.innerText || '').trim().length > 2);
  const selectedView = label => shown.some(el => el.matches('button') && (el.innerText || '').trim() === label && (/selected/i.test(String(el.className)) || el.getAttribute('aria-pressed') === 'true'));
  const purposeView = selectedView('Nach Zweck anzeigen'), partnerView = selectedView('Nach Partner anzeigen');
  const labelFor = el => (el.closest('label')?.previousElementSibling?.innerText || (el.labels ? [...el.labels].map(x => x.innerText || '').join(' ') : '') || '').trim().replace(/\\s+/g, ' ');
  const purposeNames = purposeView ? items.filter(el => el.matches('input[type="checkbox"]') && !el.disabled && visible(el.closest('label') || el)).map(labelFor).filter(Boolean) : [];
  const ccmPurposes = shown.filter(el => el.matches('#ccm-details a[href^="#ccm-purpose-details-"]') && (el.innerText || '').trim().length > 1);
  const cookieCount = terms.length || cookieRows.length || (purposeNames.length >= 2 ? new Set(purposeNames).size : 0) || (ccmPurposes.length >= 2 ? ccmPurposes.length : 0);
  const cookieKind = terms.length || cookieRows.length ? 'Cookie-Namen' : purposeNames.length >= 2 || ccmPurposes.length >= 2 ? 'Cookie-Zwecke' : '';
  const providerLinks = shown.filter(el => el.matches('dd a,tbody a,[role="row"] a,#ccm-details a[href^="#ccm-cookie-details-"]') && (el.innerText || '').trim().length > 1);
  const providerCells = shown.filter(el => el.matches('td,[role="cell"]') && /anbieter|provider|dienst|service/i.test(el.previousElementSibling?.innerText || ''));
  const partnerNames = partnerView ? items.filter(el => el.matches('input[type="checkbox"]') && visible(el.closest('label') || el)).map(labelFor).filter(Boolean) : [];
  const serviceCount = Math.max(new Set([...providerLinks, ...providerCells].map(el => (el.innerText || '').trim()).filter(Boolean)).size, new Set(partnerNames).size);
  const serviceKind = partnerNames.length ? 'Partner' : serviceCount ? 'Anbieter/Services' : '';
  const target = shown.filter(el => el.matches('button,[role="tab"],summary,[role="button"]'))
    .filter(el => /^(cookies|cookie[- ]?liste|verwendete cookies(?: anzeigen)?|cookie details|cookie details anzeigen|nach partner anzeigen|details zu .+)$/i.test((el.getAttribute('aria-label') || el.title || el.innerText || '').trim()))
    .find(el => el.getAttribute('aria-selected') !== 'true' && el.getAttribute('aria-expanded') !== 'true' && !/selected/i.test(String(el.className)));
  target?.scrollIntoView({ block: 'center', inline: 'nearest' });
  const r = target?.getBoundingClientRect();
  return { serviceCount, cookieCount, serviceKind, cookieKind, panelFound: true,
    target: r ? { text: (target.innerText || target.getAttribute('aria-label') || '').trim().slice(0, 80), rect: { x:r.x, y:r.y, width:r.width, height:r.height } } : null };
})()`;
