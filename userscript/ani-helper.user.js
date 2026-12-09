// ==UserScript==
// @name         四万分之一 · 免费开包助手（预览版）
// @namespace    https://github.com/TriumphHu/ani-cards-auto
// @version      0.2.3
// @description  自动领取免费卡包和宝箱，支持名字包和基础包免费连开；可单独确认批量兑换未拥有卡。
// @match        https://ani.linxy.dev/*
// @run-at       document-idle
// @grant        none
// @noframes
// @homepageURL  https://github.com/TriumphHu/ani-cards-auto
// @supportURL   https://github.com/TriumphHu/ani-cards-auto/issues
// @updateURL    https://raw.githubusercontent.com/TriumphHu/ani-cards-auto/main/userscript/ani-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/TriumphHu/ani-cards-auto/main/userscript/ani-helper.user.js
// ==/UserScript==

(() => {
  'use strict';
  if (location.hostname !== 'ani.linxy.dev') return;
  if (window.aniAuto) {
    window.aniAuto.show();
    return;
  }

  const $ = selector => document.querySelector(selector);
  const visible = el => {
    if (!el?.isConnected) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (node.hidden || style.display === 'none' || style.visibility === 'hidden' ||
          Number(style.opacity) === 0) return false;
    }
    return el.getClientRects().length > 0;
  };
  const ready = el => visible(el) && !el.disabled;
  const number = el => Number((el?.textContent.match(/[\d,]+/)?.[0] || '0').replace(/,/g, ''));
  const total = () => number($('#homeCount'));
  const named = key => /^(past|namesake):/.test(key);
  const eligible = (key, count) => count > 0 && (!named(key) || state.name) && (key !== 'base:1' || count >= 10);
  // The main pack is a Canvas without a DOM key. Read only its saved identity;
  // all actions still use the game's buttons, and this script never writes saves.
  const currentKey = () => {
    let save;
    try { save = JSON.parse(localStorage.getItem('anime-archive-1')); } catch {}
    if (typeof save?.currentPack !== 'string' || !/^[a-zA-Z]+:\d+(?::\d+)?$/.test(save.currentPack)) {
      throw new Error('无法识别当前卡包，已停止。请等待游戏加载完成后重试。');
    }
    return save.currentPack;
  };
  const initialized = () => !document.documentElement.classList.contains('anime-loading') &&
    !!document.body.dataset.screen && !!$('#homeView') && !!$('#tray') && !!$('#gridView');
  const upgradePending = () => visible($('#levelDialog'));
  const homeIdle = () => visible($('#homeView')) && ready($('#pouch')) &&
    !upgradePending() && !visible($('#dialog')) &&
    $('#pouch').getAttribute('aria-busy') !== 'true' &&
    $('#levelChest')?.getAttribute('aria-busy') !== 'true' &&
    !$('#stage')?.matches('.opening, .swapping') &&
    !$('#packWrap')?.matches('.gripped, .torn') &&
    !document.body.classList.contains('chest-collecting');
  const state = { running: false, busy: false, opened: 0, claimed: 0, chests: 0, upgrades: 0, name: '',
    mode: 'open', exchanged: 0, spent: 0 };
  const namePrompt = () => visible($('#dialog')) && ready($('#dialogBody #pastInput')) &&
    ready($('#dialogBody button[data-past]')) && named(currentKey());
  let baseline = 0;
  let controller;
  let finished = Promise.resolve();
  let lastMarketCheck = 0;
  let emptyMarketBadge = 0;
  let exchangePlan = null;
  const exchangeTiers = { 4: 'UR', 3: 'SSR', 2: 'SR', 1: 'R', 0: 'N' };

  const style = document.createElement('style');
  style.id = 'ani-auto-style';
  style.textContent = `
    #ani-auto-panel { position:fixed;top:12px;right:12px;z-index:2147483647;
      box-sizing:border-box;width:280px;max-width:calc(100vw - 24px);max-height:calc(100dvh - 24px);
      overflow:auto;padding:14px;border:1px solid #ffffff30;border-radius:14px;
      background:#241c36;color:#f7f2ff;box-shadow:0 4px 24px #0005;font:14px/1.6 sans-serif;text-align:left; }
    #ani-auto-panel summary { cursor:pointer;font-weight:700; }
    #ani-auto-panel [data-mini-title] { display:none; }
    #ani-auto-panel small { display:block;margin-top:8px;color:#d5c8e7; }
    #ani-auto-panel [data-status] { margin-top:10px;overflow-wrap:anywhere; }
    #ani-auto-panel [data-counts] { margin:6px 0;font-size:12px;color:#d5c8e7; }
    #ani-auto-panel .ani-actions { display:flex;gap:8px; }
    #ani-auto-panel button { flex:1;min-height:44px;border:0;border-radius:8px;background:#eadcff;
      color:#241c36;font:inherit;cursor:pointer; }
    #ani-auto-panel button:disabled { opacity:.45;cursor:default; }
    #ani-auto-panel label { display:block;margin:8px 0; }
    #ani-auto-panel input { box-sizing:border-box;width:100%;min-height:44px;margin-top:4px;
      padding:6px 8px;border:1px solid #ffffff30;border-radius:8px;background:#fff;color:#241c36;font:inherit; }
    #ani-auto-panel .ani-exchange { margin-top:12px;padding-top:8px;border-top:1px solid #ffffff30; }
    #ani-auto-panel select { min-height:44px;margin-left:8px;padding:4px;font:inherit; }
    #ani-auto-panel [data-exchange-preview], #ani-auto-panel [data-exchange-confirm] { width:100%;margin-top:8px; }
    #ani-auto-panel [data-exchange-status] { margin-top:6px;font-size:12px;overflow-wrap:anywhere; }
    @media (max-width: 600px) {
      #ani-auto-panel[data-dragged] { top:var(--ani-panel-top);left:var(--ani-panel-left);right:auto; }
      #ani-auto-panel summary { min-height:44px;line-height:44px;touch-action:none;user-select:none;cursor:grab; }
      #ani-auto-panel:not([open]) { width:72px;padding:0;border-radius:24px;overflow:hidden; }
      #ani-auto-panel:not([open]) summary { display:block;text-align:center;list-style:none; }
      #ani-auto-panel:not([open]) summary::-webkit-details-marker { display:none; }
      #ani-auto-panel:not([open]) [data-full-title] { display:none; }
      #ani-auto-panel:not([open]) [data-mini-title] { display:inline; }
      #ani-auto-panel input, #ani-auto-panel select { font-size:16px; }
    }
  `;
  (document.head || document.documentElement).append(style);
  const panel = document.createElement('details');
  panel.id = 'ani-auto-panel';
  panel.open = !window.matchMedia('(max-width: 600px)').matches;
  panel.setAttribute('aria-label', '免费开包助手');
  panel.innerHTML = '<summary><span data-mini-title>助手</span><span data-full-title>免费开包助手 <small style="display:inline">v0.2.3 预览</small></span></summary>' +
    '<div data-status role="status" aria-live="polite">准备就绪，点击开始</div><div data-counts></div>' +
    '<label>卡包名字（可选）<input type="text" data-name maxlength="20" autocomplete="off" placeholder="同名包需包含汉字"></label>' +
    '<div class="ani-actions"><button type="button" data-start>开始</button>' +
    '<button type="button" data-stop disabled>停止</button></div>' +
    '<small>手机可拖动标题调整位置。填写名字后自动开同名之缘包和前世回忆包，留空则保留。基础包不足 10 包保留，满 10 包按原生数量免费连开。手动操作页面时自动暂停。</small>' +
    '<div class="ani-exchange"><b>批量指定兑换 · 消耗星尘</b>' +
    '<label>仅兑换未拥有的<select data-exchange-tier aria-label="兑换稀有度"><option value="4">UR</option><option value="3">SSR</option><option value="2">SR</option><option value="1">R</option><option value="0">N</option></select></label>' +
    '<button type="button" data-exchange-preview>预览兑换数量和总价</button>' +
    '<div data-exchange-status role="status" aria-live="polite">自动开包不使用星尘。兑换需单独预览并确认。</div>' +
    '<button type="button" data-exchange-confirm disabled>请先预览</button></div>';
  document.body.append(panel);
  const handle = panel.querySelector('summary');
  const mobilePanel = window.matchMedia('(max-width: 600px)');
  let drag = null;
  let touchTap = false;
  let suppressClick = false;
  const clampPanel = (left, top) => {
    if (!mobilePanel.matches || !panel.hasAttribute('data-dragged')) return;
    const rect = panel.getBoundingClientRect();
    panel.style.setProperty('--ani-panel-left',
      `${Math.max(0, Math.min(left ?? rect.left, window.innerWidth - rect.width))}px`);
    panel.style.setProperty('--ani-panel-top',
      `${Math.max(0, Math.min(top ?? rect.top, window.innerHeight - rect.height))}px`);
  };
  handle.addEventListener('pointerdown', event => {
    if (!mobilePanel.matches || !event.isPrimary || event.button !== 0) return;
    const rect = panel.getBoundingClientRect();
    touchTap = false;
    suppressClick = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY,
      left: rect.left, top: rect.top, moved: false };
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', event => {
    if (!mobilePanel.matches || !drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) <= 6) return;
    drag.moved = true;
    event.preventDefault();
    panel.setAttribute('data-dragged', '');
    clampPanel(drag.left + dx, drag.top + dy);
  });
  const finishDrag = event => {
    if (!drag || drag.id !== event.pointerId) return;
    touchTap = event.type === 'pointerup' && event.pointerType === 'touch' && !drag.moved;
    suppressClick = drag.moved;
    drag = null;
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
  };
  handle.addEventListener('pointerup', finishDrag);
  handle.addEventListener('pointercancel', finishDrag);
  handle.addEventListener('lostpointercapture', finishDrag);
  handle.addEventListener('touchend', event => {
    if (!mobilePanel.matches) return;
    // Cancel the compatibility click before resizing can expose the game beneath it.
    event.preventDefault();
    if (touchTap) panel.open = !panel.open;
    touchTap = false;
  }, { passive: false });
  handle.addEventListener('click', event => {
    if (!mobilePanel.matches || !suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  panel.addEventListener('toggle', () => clampPanel());
  window.addEventListener('resize', () => clampPanel());
  const status = message => {
    state.opened = Math.max(0, total() - baseline);
    panel.querySelector('[data-status]').textContent = message;
    panel.querySelector('[data-counts]').textContent =
      state.mode === 'exchange'
        ? `本次兑换 ${state.exchanged} 张 · 花费 ${state.spent.toLocaleString()} 星尘`
        : `本次开 ${state.opened} 包 · 免费领取 ${state.claimed} 项 · 宝箱 ${state.chests} 次 · 升级 ${state.upgrades} 次`;
    panel.querySelector('[data-start]').disabled = state.busy;
    panel.querySelector('[data-stop]').disabled = !state.running;
    panel.querySelector('[data-name]').disabled = state.busy;
    panel.querySelector('[data-exchange-tier]').disabled = state.busy;
    panel.querySelector('[data-exchange-preview]').disabled = state.busy;
    panel.querySelector('[data-exchange-confirm]').disabled = state.busy || !exchangePlan;
  };
  const pause = ms => new Promise(resolve => {
    if (!state.running) return resolve();
    const signal = controller.signal;
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
  const stop = (message = '已停止') => {
    state.running = false;
    exchangePlan = null;
    controller?.abort();
    if (state.mode !== 'open') panel.querySelector('[data-exchange-status]').textContent = message;
    status(message);
    return finished;
  };
  const wait = async (test, label, { interruptOnUpgrade = true, progress, allowPicker = false, handleUpgrade = false } = {}) => {
    let end = Date.now() + 20_000;
    let lastProgress = progress?.();
    while (state.running && Date.now() < end) {
      if (handleUpgrade && upgradePending()) { await step(); end = Date.now() + 20_000; continue; }
      if (test()) return true;
      if (interruptOnUpgrade && upgradePending()) return false;
      if (visible($('#dialog')) && !(allowPicker && cardPicker())) throw new Error('遇到需要手动处理的弹窗，已停止。');
      const nextProgress = progress?.();
      if (progress && nextProgress !== lastProgress) {
        lastProgress = nextProgress;
        end = Date.now() + 20_000;
      }
      await pause(100);
    }
    if (state.running) throw new Error(`${label}超时，已停止，请查看页面。`);
    return false;
  };
  const allowedButtons = '#homeButton, #marketButton, #levelChest, #levelDialogOk, #baseTen, #pouch, ' +
    '#againButton, #resultBack, #tenSkip, #tenBack, #tray button[data-pack], ' +
    '#marketFree button[data-free], #baseOffer button[data-base], #marketGrid button[data-claim], ' +
    '#dialog #dialogBody button[data-past]';
  const click = el => {
    if (!state.running) return false;
    if (upgradePending() && el?.id !== 'levelDialogOk') return false;
    const exchangeControl = state.mode !== 'open' && el?.matches('#marketShop button[data-open="cards"], #dialog [data-pick-tier], #dialog #pickMore');
    const purchase = state.mode === 'exchange' && el?.matches('#dialog #pickList.pick-cards .pick-card button[data-buy][data-cost]');
    if (!ready(el) || !(el.matches(allowedButtons) || exchangeControl || purchase)) throw new Error('目标控件不可用，已停止。');
    el.click();
    return true;
  };
  const claimLabel = el => [...el.childNodes].filter(node => node.nodeType === Node.TEXT_NODE)
    .map(node => node.textContent).join('').trim();
  const cardPicker = () => visible($('#dialog')) && $('#dialog').classList.contains('picker') &&
    $('#dialogTitle')?.textContent.trim() === '指定兑换' && !!$('#dialogBody #pickList.pick-cards') &&
    ready($('#dialogBody #pickSearch'));
  const exchangeStatus = message => {
    panel.querySelector('[data-exchange-status]').textContent = message;
    status(message);
  };
  const exchangeWait = async (test, label) => {
    if (!await wait(test, label, { allowPicker: true, handleUpgrade: true })) throw new Error('已停止');
  };
  const closePicker = async action => {
    const dialog = $('#dialog');
    let closed = false;
    const onClose = () => { closed = true; };
    dialog.addEventListener('close', onClose);
    try {
      action();
      // The game's queued close handler clears picker state; let it finish before reopening.
      await exchangeWait(() => closed && !visible(dialog), '关闭兑换弹窗');
    } finally { dialog.removeEventListener('close', onClose); }
  };
  const balance = () => {
    const el = cardPicker() ? $('#dialogBody [data-stardust]') :
      $('#marketShop [data-stardust]') || $('#homeCount [data-stardust]');
    const text = el?.textContent.trim();
    const value = Number(text?.replace(/,/g, ''));
    if (!text || !/^[\d,]+$/.test(text) || !Number.isSafeInteger(value) || value < 0) {
      throw new Error('无法读取星尘余额，已停止。');
    }
    return value;
  };
  const exchangeRows = tier => {
    const rows = [...document.querySelectorAll('#dialogBody #pickList.pick-cards .pick-card button[data-buy][data-cost]')];
    const ids = new Set();
    for (const button of rows) {
      const cost = Number(button.dataset.cost), id = button.dataset.buy;
      if (!button.closest('.pick-card').classList.contains(exchangeTiers[tier]) || !/^\d+$/.test(id) ||
          !Number.isSafeInteger(cost) || cost <= 0 || ids.has(id)) throw new Error('兑换列表与所选档位不符，已停止。');
      ids.add(id);
    }
    return rows;
  };
  async function openCardPicker(tier) {
    if (visible($('#dialog')) && !cardPicker()) throw new Error('遇到需要手动处理的弹窗，已停止。');
    // A picker opened from the binder can be limited to one work. Reopen from the market.
    if (cardPicker()) await closePicker(() => $('#dialog').close());
    if (visible($('#resultView')) || visible($('#gridView'))) throw new Error('请先返回主页或市场，再预览兑换。');
    if (!visible($('#marketView'))) {
      await exchangeWait(() => ready($('#marketButton')), '等待市场按钮');
      click($('#marketButton'));
      await exchangeWait(() => visible($('#marketView')), '打开市场');
    }
    await exchangeWait(() => ready($('#marketShop button[data-open="cards"]')), '等待指定兑换按钮');
    click($('#marketShop button[data-open="cards"]'));
    await exchangeWait(cardPicker, '打开指定兑换');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.exchangeStop = '';
    button.textContent = '停止批量操作';
    button.style.cssText = 'min-height:44px;margin-bottom:8px';
    button.addEventListener('click', () => stop());
    $('#dialogBody').prepend(button);
    const filter = $(`#dialogBody button[data-pick-tier="${tier}"]`);
    click(filter);
    await exchangeWait(() => cardPicker() && filter.getAttribute('aria-pressed') === 'true', '筛选兑换档位');
  }
  async function showMore(tier) {
    const before = exchangeRows(tier).length;
    if (!ready($('#pickMore'))) throw new Error('兑换名单已变化，请重新预览。');
    click($('#pickMore'));
    await pause(0);
    await exchangeWait(() => exchangeRows(tier).length > before, '加载兑换列表');
  }
  async function previewExchange() {
    const tier = panel.querySelector('[data-exchange-tier]').value;
    if (!Object.hasOwn(exchangeTiers, tier)) throw new Error('请选择 UR、SSR、SR、R 或 N。');
    exchangeStatus(`正在预览未拥有的 ${exchangeTiers[tier]}，不消耗星尘`);
    await openCardPicker(tier);
    const missing = number($('#pickCount')), funds = balance();
    let rows = exchangeRows(tier);
    if (missing > 0 && !rows.length) throw new Error('无法读取未拥有卡列表，已停止。');
    const unitCost = rows.length ? Number(rows[0].dataset.cost) : 0;
    const count = unitCost ? Math.min(missing, Math.floor(funds / unitCost)) : 0;
    while (rows.length < count) { await showMore(tier); rows = exchangeRows(tier); }
    if (!state.running) return;
    if (rows.length > missing || balance() !== funds || rows.some(button => Number(button.dataset.cost) !== unitCost)) {
      throw new Error('兑换价格、名单或余额已变化，请重新预览。');
    }
    const cards = rows.slice(0, count).map(button => ({ id: button.dataset.buy, cost: unitCost }));
    // Close the native modal so the assistant's confirmation button is reachable.
    await closePicker(() => $('#dialog').close());
    if (!count) {
      exchangeStatus(missing ? `余额 ${funds.toLocaleString()} 星尘，不足兑换一张 ${exchangeTiers[tier]}。` : `${exchangeTiers[tier]} 已全部拥有，无需兑换。`);
      return;
    }
    const cost = count * unitCost;
    if (!Number.isSafeInteger(cost)) throw new Error('无法确认兑换总价，已停止。');
    exchangePlan = { tier, funds, cards, cost };
    panel.querySelector('[data-exchange-confirm]').textContent = `确认兑换 ${count} 张 · ${cost.toLocaleString()} 星尘`;
    exchangeStatus(`${exchangeTiers[tier]} 未拥有 ${missing} 张；本次按页面顺序兑换 ${count} 张，共 ${cost.toLocaleString()} 星尘。余额 ${funds.toLocaleString()} 星尘。点击下方确认后才扣除。`);
  }
  async function exchangeCards(plan) {
    for (const card of plan.cards) {
      exchangeStatus(`正在兑换 ${exchangeTiers[plan.tier]} ${state.exchanged + 1}/${plan.cards.length}`);
      await openCardPicker(plan.tier);
      const before = plan.funds - state.spent;
      if (balance() !== before) throw new Error('星尘余额已变化，请重新预览。');
      let button;
      while (!(button = exchangeRows(plan.tier).find(el => el.dataset.buy === card.id))) await showMore(plan.tier);
      if (Number(button.dataset.cost) !== card.cost || !ready(button) || button.classList.contains('armed')) {
        throw new Error('兑换价格或卡片状态已变化，请重新预览。');
      }
      click(button);
      await exchangeWait(() => button.isConnected && button.classList.contains('armed') && button.textContent.trim() === '确认兑换', '等待兑换确认');
      await pause(200);
      if (!state.running) return;
      await exchangeWait(() => !upgradePending(), '等待升级提示');
      if (!cardPicker() || balance() !== before || !button.isConnected || !button.classList.contains('armed') ||
          Number(button.dataset.cost) !== card.cost) throw new Error('兑换价格、名单或余额已变化，请重新预览。');
      await closePicker(() => click(button));
      await exchangeWait(() => visible($('#resultView')), '等待兑换结果');
      if (balance() !== before - card.cost) throw new Error('兑换结算与预览不符，已停止。');
      state.exchanged++;
      state.spent += card.cost;
      status(`已兑换 ${state.exchanged}/${plan.cards.length} 张`);
      await exchangeWait(() => ready($('#resultBack')) && /返回商店/.test($('#resultBack').textContent), '等待返回商店');
      click($('#resultBack'));
      await exchangeWait(() => visible($('#marketView')), '返回商店');
    }
    exchangeStatus(`兑换完成：${exchangeTiers[plan.tier]} ${state.exchanged} 张，共花费 ${state.spent.toLocaleString()} 星尘。`);
  }

  async function step() {
    if (upgradePending()) {
      status('关闭升级提示');
      if (!await wait(() => ready($('#levelDialogOk')), '等待升级按钮', { interruptOnUpgrade: false })) return;
      click($('#levelDialogOk'));
      if (await wait(() => !upgradePending(), '关闭升级提示', { interruptOnUpgrade: false })) state.upgrades++;
      return;
    }
    if (visible($('#dialog'))) {
      if (!namePrompt()) throw new Error('遇到需要手动处理的弹窗，已停止。');
      if (!state.name) throw new Error('未填写卡包名字，已停止，请填写后重试。');
      status('填写卡包名字');
      const input = $('#dialogBody #pastInput');
      input.value = state.name;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      click($('#dialogBody button[data-past]'));
      const message = $('#pastMessage')?.textContent.trim();
      if (visible($('#dialog')) && message) throw new Error(`${message}，已停止，请修改卡包名字后重试。`);
      // Confirmation only closes the name prompt; the next home step tears the pack.
      await wait(() => !visible($('#dialog')), '确认卡包名字');
      return;
    }
    if (visible($('#binderView')) || visible($('#trophyView'))) {
      stop('已暂停，可自由查看图鉴和奖杯');
      return;
    }
    if (visible($('#gridView'))) {
      if (!$('#gridView').classList.contains('ten-done')) {
        status('跳过连开演出');
        if (!await wait(() => ready($('#tenSkip')), '等待跳过按钮')) return;
        click($('#tenSkip'));
        await pause(250);
        if (upgradePending()) return;
        if (state.running && visible($('#gridView')) && !$('#gridView').classList.contains('ten-done') && ready($('#tenSkip'))) {
          click($('#tenSkip'));
        }
        await wait(() => !visible($('#gridView')) || $('#gridView').classList.contains('ten-done'), '结束连开演出');
      } else {
        status('返回开包');
        if (!await wait(() => ready($('#tenBack')), '等待返回按钮')) return;
        click($('#tenBack'));
        await wait(() => !visible($('#gridView')), '返回主页');
      }
      return;
    }
    if (visible($('#resultView'))) {
      const label = $('#againLabel')?.textContent.trim();
      if (!visible($('#againButton')) && ready($('#resultBack'))) {
        status('返回开包');
        click($('#resultBack'));
        await wait(() => !visible($('#resultView')), '返回上一页');
        return;
      }
      if (!['下一张', '下一包'].includes(label)) throw new Error('未识别的卡片结果页，已停止。');
      if (!await wait(() => ready($('#againButton')) && !$('#againButton').closest('.cta-row')?.classList.contains('waiting') &&
        !$('#cardStage')?.classList.contains('advancing'), '等待卡片展示')) return;
      const before = $('#resultView').textContent;
      status(label);
      click($('#againButton'));
      await wait(() => !visible($('#resultView')) || $('#resultView').textContent !== before, label);
      return;
    }
    if (visible($('#marketView'))) {
      const claim = [...document.querySelectorAll('#marketFree button[data-free], #baseOffer button[data-base], #marketGrid button[data-claim]')]
        .find(el => ready(el) && /^(免费领取|领取)$/.test(claimLabel(el)));
      if (claim) {
        status('领取免费卡包');
        click(claim);
        if (await wait(() => !claim.isConnected || claim.disabled || !/^(免费领取|领取)$/.test(claimLabel(claim)), '领取免费卡包')) state.claimed++;
      } else {
        lastMarketCheck = Date.now();
        emptyMarketBadge = number($('#marketButton'));
        click($('#homeButton'));
        await wait(() => visible($('#homeView')), '返回主页');
      }
      return;
    }
    if (visible($('#homeView'))) {
      if (document.body.classList.contains('chest-collecting')) status('等待宝箱卡包入库');
      if (!await wait(homeIdle, '等待开包动画', {
        progress: () => `${$('#pileCount')?.textContent}|${$('#tray')?.textContent}`
      })) return;
      const badge = number($('#marketButton'));
      if (ready($('#marketButton')) && (Date.now() - lastMarketCheck >= 60_000 ||
        (badge > 0 && badge !== emptyMarketBadge && Date.now() - lastMarketCheck > 3000))) {
        status('检查免费卡包');
        click($('#marketButton'));
        await wait(() => visible($('#marketView')), '打开市场');
        return;
      }
      const chests = number($('#levelChest'));
      if (chests > 0 && ready($('#levelChest'))) {
        status('领取等级宝箱');
        click($('#levelChest'));
        if (await wait(() => number($('#levelChest')) < chests, '领取宝箱')) state.chests++;
        return;
      }
      const key = currentKey();
      const count = number($('#pileCount'));
      if (eligible(key, count)) {
        const batch = named(key) ? null : $('#baseTen');
        if (key === 'base:1' && !await wait(() => ready(batch), '等待免费连开按钮')) return;
        status(ready(batch) ? '使用免费连开' : '打开库存卡包');
        click(ready(batch) ? batch : $('#pouch'));
        await wait(() => visible($('#resultView')) || visible($('#gridView')) || namePrompt(), '开包结果');
        return;
      }
      const pack = [...document.querySelectorAll('#tray button[data-pack]')]
        .find(el => ready(el) && eligible(el.dataset.pack, number(el.querySelector('.tray-count') || el)));
      if (pack) {
        const nextKey = pack.dataset.pack;
        status(`选择${pack.getAttribute('aria-label') || '卡包'}`);
        pack.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
        click(pack);
        await wait(() => currentKey() === nextKey && homeIdle(), '切换卡包');
        return;
      }
      status(key === 'base:1'
        ? `基础包 ${count}/10，保留库存，等待免费卡包`
        : `可开库存已处理，基础包零头${state.name ? '' : '和名字包'}保留，等待免费卡包`);
      await pause(1000);
      return;
    }
    await wait(() => ['#homeView', '#marketView', '#resultView', '#gridView', '#levelDialog', '#binderView', '#trophyView']
      .some(selector => visible($(selector))), '等待页面切换');
  }

  async function run(task) {
    try {
      if (!await wait(initialized, '等待游戏加载')) return;
      baseline = total();
      await task();
    } catch (error) {
      if (state.running) {
        if (state.mode === 'open') status(error.message);
        else exchangeStatus(error.message);
      }
    } finally {
      state.running = false;
      state.busy = false;
      controller.abort();
      status(panel.querySelector('[data-status]').textContent);
    }
  }
  const begin = (mode, task) => {
    if (state.busy) return finished;
    controller = new AbortController();
    baseline = total();
    Object.assign(state, { running: true, busy: true, opened: 0, claimed: 0, chests: 0, upgrades: 0,
      name: panel.querySelector('[data-name]').value.trim(), mode, exchanged: 0, spent: 0 });
    lastMarketCheck = 0;
    emptyMarketBadge = 0;
    status('运行中');
    finished = run(task);
    return finished;
  };
  const clearPlan = () => {
    exchangePlan = null;
    panel.querySelector('[data-exchange-confirm]').textContent = '请先预览';
  };
  const start = () => {
    if (state.busy) return finished;
    clearPlan();
    return begin('open', async () => {
      if (visible($('#binderView')) || visible($('#trophyView'))) {
        click($('#homeButton'));
        if (!await wait(() => visible($('#homeView')), '返回主页')) return;
      }
      while (state.running) { await step(); await pause(200); }
    });
  };
  panel.querySelector('[data-start]').addEventListener('click', start);
  panel.querySelector('[data-stop]').addEventListener('click', () => stop());
  panel.querySelector('[data-exchange-tier]').addEventListener('change', () => {
    clearPlan();
    exchangeStatus('档位已改变，请重新预览。');
  });
  panel.querySelector('[data-exchange-preview]').addEventListener('click', () => {
    if (state.busy) return;
    clearPlan();
    begin('preview', previewExchange);
  });
  panel.querySelector('[data-exchange-confirm]').addEventListener('click', () => {
    if (state.busy || !exchangePlan) return;
    const plan = exchangePlan;
    clearPlan();
    begin('exchange', () => exchangeCards(plan));
  });
  const pauseForManualAction = event => {
    if (state.running && event.isTrusted && !panel.contains(event.target)) stop('已暂停，你正在手动操作页面');
  };
  document.addEventListener('pointerdown', pauseForManualAction, true);
  document.addEventListener('click', pauseForManualAction, true);
  window.aniAuto = { start, stop, state, show: () => { panel.open = true; } };
  baseline = total();
  status('准备就绪，点击开始');
})();
