const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const script = path.resolve(__dirname, '../userscript/ani-helper.user.js');
const panel = '#ani-auto-panel';

async function fixture(browser, options = {}, contextOptions = {}) {
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(value => { window.fixtureOptions = value; }, options);
  const html = await fs.readFile(path.join(__dirname, 'fixtures/ani.html'), 'utf8');
  await page.route('https://ani.linxy.dev/**', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('https://ani.linxy.dev/');
  if (contextOptions.isMobile) await page.evaluate(() => {
    const viewport = document.createElement('meta');
    viewport.name = 'viewport';
    viewport.content = 'width=device-width, initial-scale=1';
    document.head.append(viewport);
    document.body.style.minHeight = '2400px';
  });
  await page.addScriptTag({ path: script });
  return { context, page, errors };
}

async function start(page) {
  if (await page.locator(`${panel} summary`).count() && !await page.locator(panel).evaluate(element => element.open)) {
    await page.locator(`${panel} summary`).click();
  }
  await page.locator(`${panel} [data-start]`).click();
}

async function stop(page) {
  await page.locator(`${panel} [data-stop]`).click();
  await page.waitForFunction(() => !window.aniAuto.state.running && !window.aniAuto.state.busy);
}

async function idle(page) {
  await page.waitForFunction(() => window.fixture.events.includes('home') && document.body.dataset.screen === 'home');
  await page.waitForTimeout(750);
}

async function events(page) { return page.evaluate(() => window.fixture.events); }

test('anime userscript supports mobile panel dragging', { timeout: 30_000 }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const mobile = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const inside = page => page.waitForFunction(() => {
    const rect = document.querySelector('#ani-auto-panel').getBoundingClientRect();
    return rect.left >= -0.5 && rect.top >= -0.5 && rect.right <= innerWidth + 0.5 && rect.bottom <= innerHeight + 0.5;
  }, undefined, { timeout: 3000 });
  const compact = async page => {
    const rect = await page.locator(panel).boundingBox();
    assert.ok(rect.width <= 100 && rect.height <= 50, `collapsed mobile panel must fit 100 × 50: ${JSON.stringify(rect)}`);
    assert.equal((await page.locator(`${panel} summary`).innerText()).trim(), '助手', 'collapsed title must show only the short label');
  };
  const dragTo = async (page, client, x, y) => {
    const rect = await page.locator(`${panel} summary`).boundingBox();
    const start = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...start, id: 1 }] });
    for (let step = 1; step <= 5; step++) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ id: 1, x: start.x + (x - start.x) * step / 5, y: start.y + (y - start.y) * step / 5 }]
      });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };

  await t.test('real touch moves the title without toggling and keeps controls reachable after expansion and resize', async () => {
    const { context, page, errors } = await fixture(browser, {}, mobile);
    try {
      const client = await context.newCDPSession(page);
      const summary = page.locator(`${panel} summary`);
      assert.equal(await page.locator(panel).evaluate(element => element.open), false);
      await compact(page);
      const before = await page.locator(panel).boundingBox();
      await dragTo(page, client, 40, 450);
      const after = await page.locator(panel).boundingBox();
      assert.ok(Math.abs(after.x - before.x) > 20 || Math.abs(after.y - before.y) > 20, 'a real touch drag must move the panel');
      assert.equal(await page.locator(panel).evaluate(element => element.open), false, 'dragging must not expand the panel');
      await compact(page);
      assert.equal(await page.evaluate(() => scrollY), 0, 'dragging the handle must not scroll the page');
      for (const [x, y] of [[1, 1], [389, 843]]) {
        await dragTo(page, client, x, y);
        await inside(page);
      }
      await summary.tap();
      assert.equal(await page.locator(panel).evaluate(element => element.open), true, 'a tap must expand after dragging');
      assert.equal(Math.round((await page.locator(panel).boundingBox()).width), 280, 'expansion must restore the full panel width');
      await inside(page);
      await page.setViewportSize({ width: 320, height: 568 });
      await inside(page);
      await page.locator(`${panel} [data-name]`).fill('手机测试');
      for (const selector of ['[data-name]', '[data-start]', '[data-stop]']) {
        const control = page.locator(`${panel} ${selector}`);
        await control.scrollIntoViewIfNeeded();
        const rect = await control.boundingBox();
        assert.ok(rect && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 320.5 && rect.y + rect.height <= 568.5, `${selector} must remain reachable`);
      }
      await summary.scrollIntoViewIfNeeded();
      await summary.tap();
      assert.equal(await page.locator(panel).evaluate(element => element.open), false, 'a tap must still collapse');
      await compact(page);
      await inside(page);
      assert.deepEqual(await events(page), []);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await t.test('dragging an open running panel does not pause or click game controls', async () => {
    const { context, page, errors } = await fixture(browser, { inventory: { 'base:1': 0 } }, mobile);
    try {
      await start(page);
      await idle(page);
      const client = await context.newCDPSession(page);
      const log = await events(page);
      const before = await page.locator(panel).boundingBox();
      await dragTo(page, client, 30, 500);
      const after = await page.locator(panel).boundingBox();
      assert.ok(Math.abs(after.x - before.x) > 20 || Math.abs(after.y - before.y) > 20, 'the running panel must move');
      assert.equal(await page.locator(panel).evaluate(element => element.open), true, 'dragging must not collapse the panel');
      assert.equal(await page.evaluate(() => window.aniAuto.state.running), true);
      assert.deepEqual(await events(page), log, 'dragging must not trigger the game');
      await inside(page);
      await stop(page);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await t.test('desktop title clicks still collapse and expand the panel', async () => {
    const { context, page } = await fixture(browser);
    try {
      assert.equal(await page.locator(panel).evaluate(element => element.open), true);
      assert.equal(Math.round((await page.locator(panel).boundingBox()).width), 280, 'desktop expanded width must stay unchanged');
      await page.locator(`${panel} summary`).click();
      assert.equal(await page.locator(panel).evaluate(element => element.open), false);
      assert.equal(Math.round((await page.locator(panel).boundingBox()).width), 280, 'desktop collapsed width must stay unchanged');
      assert.match(await page.locator(`${panel} summary`).innerText(), /免费开包助手/);
      await page.locator(`${panel} summary`).click();
      assert.equal(await page.locator(panel).evaluate(element => element.open), true);
      assert.deepEqual(await events(page), []);
    } finally { await context.close(); }
  });
});

test('real mobile title taps preserve automatic work and outside taps still pause', { timeout: 15_000 }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const { context, page, errors } = await fixture(browser, { chests: 1, chestInterval: 1500 }, {
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true
  });
  try {
    const summary = page.locator(`${panel} summary`);
    await summary.tap();
    await page.locator(`${panel} [data-start]`).tap();
    await page.waitForFunction(() => window.fixture.events.includes('chest'));
    await page.evaluate(() => {
      window.titleTouchTrace = [];
      for (const type of ['pointerdown', 'pointerup', 'click']) document.addEventListener(type, event => {
        window.titleTouchTrace.push({
          type, target: event.target.tagName + '#' + event.target.id, trusted: event.isTrusted,
          inside: document.querySelector('#ani-auto-panel').contains(event.target), running: window.aniAuto.state.running
        });
      }, true);
    });
    await summary.tap();
    assert.equal(await page.locator(panel).evaluate(element => element.open), false);
    assert.equal(await page.evaluate(() => window.aniAuto.state.running), true,
      JSON.stringify(await page.evaluate(() => ({ trace: window.titleTouchTrace,
        status: document.querySelector('#ani-auto-panel [data-status]').textContent }))));
    assert.ok(await page.evaluate(() => window.titleTouchTrace.every(event => event.inside)),
      'title touches must not pass through to the game');
    await page.waitForFunction(() => window.fixture.events.includes('single:rare:1:1') &&
      document.body.dataset.screen === 'home');
    assert.equal(await page.evaluate(() => window.aniAuto.state.running), true, 'automatic opening must continue after the delayed chest delivery');
    const log = await events(page);
    await summary.tap();
    assert.equal(await page.locator(panel).evaluate(element => element.open), true);
    assert.equal(await page.evaluate(() => window.aniAuto.state.running), true, 'expanding the running panel must not pause');
    const client = await context.newCDPSession(page);
    const rect = await summary.boundingBox();
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ id: 1, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }]
    });
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1, x: 130, y: 450 }] });
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.equal(await page.locator(panel).evaluate(element => element.open), true);
    assert.equal(await page.evaluate(() => window.aniAuto.state.running), true, 'dragging the running panel must not pause');
    assert.deepEqual(await events(page), log, 'title touches must not click the underlying game');
    await page.touchscreen.tap(385, 830);
    await page.waitForFunction(() => !window.aniAuto.state.running && !window.aniAuto.state.busy);
    assert.match(await page.locator(`${panel} [data-status]`).textContent(), /正在手动操作页面/);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('anime userscript opens existing inventory through native controls', { timeout: 120_000 }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  for (const count of [0, 9]) {
    await t.test(`preserves ${count} base packs without single pulls`, async () => {
      const { context, page, errors } = await fixture(browser, { inventory: { 'base:1': count }, current: 'base:1' });
      try {
        await start(page); await idle(page); await stop(page);
        assert.equal(await page.evaluate(() => window.fixture.inventory['base:1']), count);
        assert.ok(!(await events(page)).some(value => /^(single|batch):/.test(value)));
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });
  }

  await t.test('opens ten of twelve base packs and preserves the remainder', async () => {
    const { context, page, errors } = await fixture(browser, { inventory: { 'base:1': 12 } });
    try {
      await start(page);
      await page.waitForFunction(() => window.fixture.events.includes('gridBack'));
      await idle(page); await stop(page);
      const log = await events(page);
      assert.deepEqual(log.filter(value => /^(single|batch):/.test(value)), ['batch:base:1:10']);
      assert.equal(await page.evaluate(() => window.fixture.inventory['base:1']), 2);
      assert.ok(log.includes('skip'));
      assert.ok(!log.some(value => value.startsWith('forbidden:')));
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await t.test('uses the native larger batch instead of assuming a fixed ten pulls', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'base:1': 32 }, sameCap: 30 });
    try {
      await start(page); await page.waitForFunction(() => window.fixture.events.includes('gridBack'));
      await idle(page); await stop(page);
      assert.deepEqual((await events(page)).filter(value => value.startsWith('batch:')), ['batch:base:1:30']);
      assert.equal(await page.evaluate(() => window.fixture.inventory['base:1']), 2);
    } finally { await context.close(); }
  });

  await t.test('opens an ordinary pack when the current base pack has fewer than ten left', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'base:1': 9, 'rare:3': 2 }, current: 'base:1' });
    try {
      await start(page);
      await page.waitForFunction(() => window.fixture.inventory['rare:3'] === 0 && document.body.dataset.screen === 'home');
      await idle(page); await stop(page);
      const log = await events(page);
      assert.equal(await page.evaluate(() => window.fixture.inventory['base:1']), 9);
      assert.deepEqual(log.filter(value => value.startsWith('single:')), ['single:rare:3:1', 'single:rare:3:1']);
      assert.equal(log.filter(value => value === 'again').length, 6);
      assert.ok(!log.some(value => value.startsWith('single:base:')));
    } finally { await context.close(); }
  });

  await t.test('preserves current and tray name packs while opening ordinary inventory', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'namesake:1': 2, 'past:1': 1, 'rare:1': 1 }, current: 'namesake:1' });
    try {
      await page.locator(`${panel} [data-name]`).fill('   ');
      await start(page);
      await page.waitForFunction(() => window.fixture.inventory['rare:1'] === 0 && document.body.dataset.screen === 'home');
      await idle(page); await stop(page);
      const result = await page.evaluate(() => ({ inventory: window.fixture.inventory, log: window.fixture.events }));
      assert.equal(result.inventory['namesake:1'], 2);
      assert.equal(result.inventory['past:1'], 1);
      assert.ok(!result.log.some(value => value.startsWith('name-prompt:')));
      assert.ok(!result.log.includes('select:past:1'));
    } finally { await context.close(); }
  });

  await t.test('opens current and tray name packs with a trimmed name through the two native steps', async () => {
    const { context, page, errors } = await fixture(browser, { inventory: { 'namesake:1': 2, 'past:1': 1, 'base:1': 9 }, current: 'namesake:1' });
    try {
      assert.equal(await page.locator(`${panel} [data-name]`).count(), 1);
      await page.locator(`${panel} [data-name]`).fill('  张三  ');
      await start(page);
      assert.equal(await page.locator(`${panel} [data-name]`).isDisabled(), true);
      await page.waitForFunction(() => window.fixture.inventory['namesake:1'] === 0 && window.fixture.inventory['past:1'] === 0 && document.body.dataset.screen === 'home');
      await stop(page);
      const log = await events(page);
      assert.deepEqual(log.filter(value => value.startsWith('name-submit:')), ['name-submit:namesake:1:张三', 'name-submit:namesake:1:张三', 'name-submit:past:1:张三']);
      assert.deepEqual(log.filter(value => /^(single|batch):/.test(value)), ['single:namesake:1:1', 'single:namesake:1:1', 'single:past:1:1']);
      assert.equal(await page.evaluate(() => window.fixture.inventory['base:1']), 9);
      assert.equal(await page.locator(`${panel} [data-name]`).isDisabled(), false);
      assert.ok(!log.some(value => value.startsWith('forbidden:')));
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await t.test('accepts a non-Han name for a past-life pack', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'past:1': 1 } });
    try {
      await page.locator(`${panel} [data-name]`).fill('Alice');
      await start(page);
      await page.waitForFunction(() => window.fixture.inventory['past:1'] === 0 && document.body.dataset.screen === 'home');
      await stop(page);
      assert.ok((await events(page)).includes('name-submit:past:1:Alice'));
    } finally { await context.close(); }
  });

  await t.test('stops on an invalid namesake name without consuming inventory or repeatedly submitting', async () => {
    const { context, page, errors } = await fixture(browser, { inventory: { 'namesake:1': 2 } });
    try {
      await page.locator(`${panel} [data-name]`).fill('Alice');
      await start(page);
      await page.waitForFunction(() => !window.aniAuto.state.running && !window.aniAuto.state.busy);
      const log = await events(page);
      assert.equal(await page.evaluate(() => window.fixture.inventory['namesake:1']), 2);
      assert.ok(!log.some(value => /^(single|batch):/.test(value)));
      assert.ok(log.filter(value => value.startsWith('name-submit:')).length <= 1);
      assert.match(await page.locator(`${panel} [data-status]`).textContent(), /汉字|名字/);
      await page.waitForTimeout(400);
      assert.deepEqual(await events(page), log);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await t.test('continues an already open native name dialog after starting', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'past:1': 1 } });
    try {
      await page.locator(`${panel} [data-name]`).fill('李四');
      await page.locator('#pouch').click();
      assert.equal(await page.locator('#dialog').evaluate(element => element.open), true);
      await page.evaluate(() => { window.aniAuto.start(); });
      await page.waitForFunction(() => window.fixture.inventory['past:1'] === 0 && document.body.dataset.screen === 'home');
      await stop(page);
      const log = await events(page);
      assert.equal(log.filter(value => value === 'name-prompt:past:1').length, 1);
      assert.ok(log.includes('name-submit:past:1:李四'));
    } finally { await context.close(); }
  });

  for (const manual of [false, true]) {
    await t.test(`${manual ? 'pauses on manual input in' : 'stops during'} a native name dialog before submitting`, async () => {
      const { context, page } = await fixture(browser, { inventory: { 'namesake:1': 2 } });
      try {
        await page.locator(`${panel} [data-name]`).fill('张三');
        await start(page);
        await page.waitForFunction(() => window.fixture.events.includes('name-prompt:namesake:1'));
        if (manual) await page.locator('#pastInput').click();
        else await page.evaluate(() => window.aniAuto.stop());
        await page.waitForFunction(() => !window.aniAuto.state.running && !window.aniAuto.state.busy);
        const log = await events(page);
        assert.equal(await page.evaluate(() => window.fixture.inventory['namesake:1']), 2);
        assert.ok(!log.some(value => /^(name-submit|single|batch):/.test(value)));
        await page.waitForTimeout(400);
        assert.deepEqual(await events(page), log);
        if (manual) assert.match(await page.locator(`${panel} [data-status]`).textContent(), /手动/);
      } finally { await context.close(); }
    });
  }

  await t.test('claims free resources and chests while leaving shop and all-open controls untouched', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'base:1': 9 }, free: ['free', 'base', 'claim'], chests: 1 });
    try {
      await start(page);
      await page.waitForFunction(() => ['free', 'base', 'claim'].every(type => window.fixture.events.includes('claim:' + type)) && window.fixture.events.includes('chest') && window.fixture.inventory['rare:1'] === 0 && window.fixture.inventory['base:1'] === 0 && document.body.dataset.screen === 'home');
      await stop(page);
      const log = await events(page);
      assert.ok(log.includes('batch:base:1:10'));
      assert.ok(!log.some(value => value.startsWith('forbidden:')));
      for (const type of ['free', 'base', 'claim']) assert.equal(log.filter(value => value === 'claim:' + type).length, 1);
    } finally { await context.close(); }
  });

  await t.test('dismisses an upgrade over the grid and resumes without another paid ten pull', async () => {
    const { context, page, errors } = await fixture(browser, { inventory: { 'base:1': 12 }, upgradeOnGrid: true });
    try {
      await start(page); await page.waitForFunction(() => window.fixture.events.includes('gridBack'));
      await stop(page);
      const log = await events(page);
      assert.ok(log.indexOf('upgrade:closed') > log.indexOf('upgrade:shown'));
      assert.ok(log.indexOf('skip') > log.indexOf('upgrade:closed'));
      assert.equal(await page.evaluate(() => window.fixture.inventory['base:1']), 2);
      assert.ok(!log.some(value => /^(forbidden|blocked):/.test(value)));
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await t.test('handles a ten-card pack through the grid without tenAgain or shop purchases', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'base:1': 9, 'mega:10': 1 }, current: 'mega:10' });
    try {
      await start(page); await page.waitForFunction(() => window.fixture.events.includes('gridBack'));
      await idle(page); await stop(page);
      const log = await events(page);
      assert.deepEqual(log.filter(value => /^(single|batch):/.test(value)), ['single:mega:10:1']);
      assert.ok(!log.some(value => value.startsWith('forbidden:')));
    } finally { await context.close(); }
  });

  await t.test('does not click through an upgrade that interrupts the first grid skip', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'base:1': 12 }, upgradeOnSkip: true });
    try {
      await start(page); await page.waitForFunction(() => window.fixture.events.includes('gridBack'));
      await stop(page);
      const log = await events(page);
      assert.ok(log.indexOf('upgrade:shown') > log.indexOf('skip'));
      assert.ok(log.indexOf('upgrade:closed') > log.indexOf('upgrade:shown'));
      assert.equal(log.filter(value => value === 'skip').length, 2);
      assert.ok(!log.some(value => value.startsWith('blocked:')), JSON.stringify(log));
      assert.equal(await page.evaluate(() => window.fixture.inventory['base:1']), 2);
    } finally { await context.close(); }
  });

  await t.test('requires an explicit start, prevents duplicate injection, and stops later actions', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'base:1': 9, 'rare:1': 9 } });
    try {
      await page.addScriptTag({ path: script });
      assert.equal(await page.locator(panel).count(), 1);
      assert.deepEqual(await events(page), []);
      await start(page);
      await page.waitForFunction(() => window.fixture.events.some(value => value.startsWith('single:rare:1:')));
      await stop(page);
      const log = await events(page);
      await page.waitForTimeout(500);
      assert.deepEqual(await events(page), log);
      assert.ok(await page.evaluate(() => window.fixture.inventory['rare:1'] > 0));
    } finally { await context.close(); }
  });

  await t.test('counts draws across a thousands separator without including the stardust balance', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'base:1': 12 }, draws: 995 });
    try {
      await start(page); await page.waitForFunction(() => window.fixture.events.includes('gridBack'));
      await stop(page);
      assert.equal(await page.locator('#homeCount strong').textContent(), '1,005');
      assert.match(await page.locator(`${panel} [data-counts]`).textContent(), /10/);
      assert.ok(!/9,999|9999/.test(await page.locator(`${panel} [data-counts]`).textContent()));
    } finally { await context.close(); }
  });

  await t.test('waits through more than twenty seconds of progressing chest deliveries', { timeout: 40_000 }, async () => {
    const { context, page, errors } = await fixture(browser, { inventory: { 'base:1': 0 }, chests: 42, chestGift: 'base:1', chestInterval: 500 });
    try {
      await start(page);
      await page.waitForFunction(() => window.fixture.state.draws === 40 && document.body.dataset.screen === 'home', undefined, { timeout: 35_000 });
      assert.equal(await page.evaluate(() => window.aniAuto.state.running), true);
      await stop(page);
      const log = await events(page);
      assert.equal(log.filter(value => value === 'chest').length, 1);
      assert.equal(log.filter(value => value === 'chestDelivery').length, 42);
      assert.ok(log.indexOf('batch:base:1:10') > log.lastIndexOf('chestDelivery'));
      assert.equal(await page.evaluate(() => window.fixture.inventory['base:1']), 2);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await t.test('waits for game initialization before inspecting or opening packs', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'base:1': 12 }, loadingDelay: 800 });
    try {
      await start(page); await page.waitForFunction(() => window.fixture.events.includes('gridBack'));
      await stop(page);
      const log = await events(page);
      assert.equal(log[0], 'loaded');
      assert.ok(log.includes('batch:base:1:10'));
    } finally { await context.close(); }
  });

  await t.test('stops at an unknown modal without clicking or altering it', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'base:1': 12 } });
    try {
      await page.locator(`${panel} [data-name]`).fill('张三');
      await page.evaluate(() => {
        document.querySelector('#dialogTitle').textContent = '需要人工确认';
        document.querySelector('#dialogBody').innerHTML = '<input type="search" id="unknownSearch" value="原有搜索"><button id="unknownConfirm">确认购买</button>';
        document.querySelector('#dialog').showModal();
      });
      // A native modal blocks pointer access to the assistant panel, so start through its public interface.
      await page.evaluate(() => { window.aniAuto.start(); });
      await page.waitForFunction(() => !window.aniAuto.state.running && !window.aniAuto.state.busy);
      assert.equal(await page.locator('#dialog').evaluate(element => element.open), true);
      assert.equal(await page.locator('#unknownSearch').inputValue(), '原有搜索');
      assert.equal(await page.evaluate(() => window.fixture.inventory['base:1']), 12);
      assert.deepEqual(await events(page), []);
      assert.match(await page.locator(`${panel} [data-status]`).textContent(), /弹窗/);
    } finally { await context.close(); }
  });
});

test('exchange preview from home waits for the native market entrance animation', { timeout: 15_000 }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const { context, page, errors } = await fixture(browser, {
    exchangeCards: [{ id: 1, tier: 4 }, { id: 2, tier: 4 }], stardust: 2400
  });
  try {
    await page.locator(`${panel} [data-exchange-preview]`).click();
    await page.waitForFunction(() => !window.aniAuto.state.busy);
    const log = await events(page);
    assert.equal(await page.locator(`${panel} [data-exchange-confirm]`).isDisabled(), false,
      await page.locator(`${panel} [data-exchange-status]`).textContent());
    assert.match(await page.locator(`${panel} [data-exchange-confirm]`).textContent(), /2/);
    assert.ok(log.includes('picker:open'));
    assert.deepEqual(log.filter(value => value.startsWith('exchange:buy:')), []);
    assert.equal(await page.evaluate(() => window.fixture.state.stardust), 2400);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('exchange continues after each native market entrance animation', { timeout: 15_000 }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const { context, page, errors } = await fixture(browser, {
    exchangeCards: [{ id: 1, tier: 4 }, { id: 2, tier: 4 }], stardust: 2400
  });
  try {
    await page.locator('#marketButton').click();
    await page.locator('#marketShop [data-open="cards"]').evaluate(async element => {
      await Promise.all(element.getAnimations().map(animation => animation.finished));
    });
    await page.locator(`${panel} [data-exchange-preview]`).click();
    await page.waitForFunction(() => !window.aniAuto.state.busy);
    assert.equal(await page.locator(`${panel} [data-exchange-confirm]`).isDisabled(), false,
      await page.locator(`${panel} [data-exchange-status]`).textContent());
    await page.locator(`${panel} [data-exchange-confirm]`).click();
    await page.waitForFunction(() => !window.aniAuto.state.busy);
    const log = await events(page);
    assert.deepEqual(log.filter(value => value.startsWith('exchange:buy:')),
      ['exchange:buy:1:1200', 'exchange:buy:2:1200'],
      await page.locator(`${panel} [data-exchange-status]`).textContent());
    assert.equal(log.filter(value => value === 'shopBack').length, 2);
    assert.equal(await page.evaluate(() => window.fixture.state.stardust), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('anime userscript exchanges only an explicitly confirmed rarity plan', { timeout: 90_000 }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const preview = async (page, tier = 4) => {
    page.setDefaultTimeout(3000);
    await page.locator(`${panel} [data-exchange-tier]`).selectOption(String(tier));
    await page.locator(`${panel} [data-exchange-preview]`).click();
    await page.waitForFunction(() => !window.aniAuto.state.busy);
  };
  const confirm = async page => {
    await page.locator(`${panel} [data-exchange-confirm]`).click();
    await page.waitForFunction(() => !window.aniAuto.state.busy);
  };
  const purchases = async page => (await events(page)).filter(value => value.startsWith('exchange:buy:'));

  for (const [tier, cost] of [[4, 1200], [1, 50], [0, 20]]) {
    await t.test(`previews all tier ${tier} pages and a total price without spending or exposing card names`, async () => {
      const exchangeCards = Array.from({ length: 30 }, (_, index) => ({ id: index + 1, tier, name: '隐藏名字' + index }));
      const { context, page, errors } = await fixture(browser, { exchangeCards, owned: ['30'], stardust: 40000 });
      try {
        await preview(page, tier);
        const text = await page.locator(`${panel} [data-exchange-status]`).textContent();
        assert.match(text, /29/);
        assert.ok(text.includes((29 * cost).toLocaleString('en-US')));
        assert.ok(!text.includes('隐藏名字'));
        assert.match(await page.locator(`${panel} [data-exchange-confirm]`).textContent(), /29/);
        assert.equal(await page.locator('#dialog').evaluate(element => element.open), false, 'confirmation must be reachable outside the native modal');
        assert.ok((await events(page)).includes('picker:more'));
        assert.deepEqual(await purchases(page), []);
        assert.equal(await page.evaluate(() => window.fixture.state.stardust), 40000);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });
  }

  for (const [tier, cost] of [[4, 1200], [3, 400], [2, 150], [1, 50], [0, 20]]) {
    await t.test(`buys only affordable missing tier ${tier} cards through both native clicks`, async () => {
      const exchangeCards = [{ id: 1, tier }, { id: 2, tier }, { id: 3, tier }, { id: 4, tier }, { id: 5, tier: tier === 4 ? 3 : 4 }];
      const { context, page, errors } = await fixture(browser, { exchangeCards, owned: ['4'], stardust: cost * 2 });
      try {
        await preview(page, tier);
        assert.equal(await page.locator(`${panel} [data-exchange-confirm]`).textContent(), `确认兑换 2 张 · ${(cost * 2).toLocaleString('en-US')} 星尘`);
        assert.deepEqual(await purchases(page), [], 'preview must not spend any stardust');
        assert.equal(await page.evaluate(() => window.fixture.state.stardust), cost * 2);
        await confirm(page);
        assert.deepEqual(await purchases(page), [`exchange:buy:1:${cost}`, `exchange:buy:2:${cost}`],
          await page.locator(`${panel} [data-exchange-status]`).textContent());
        const log = await events(page);
        assert.deepEqual(log.filter(value => value.startsWith('exchange:arm:')), ['exchange:arm:1', 'exchange:arm:2']);
        assert.equal(log.filter(value => value === 'shopBack').length, 2);
        assert.equal(await page.evaluate(() => window.fixture.state.stardust), 0);
        assert.deepEqual(await page.evaluate(() => window.fixture.state.owned), ['4', '1', '2']);
        assert.equal(await page.evaluate(() => window.fixture.state.draws), 0, 'direct exchanges must not count as opened packs');
        assert.ok(!log.some(value => value.startsWith('forbidden:')));
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });
  }

  await t.test('does not offer a purchase when balance cannot afford one card', async () => {
    const { context, page } = await fixture(browser, { exchangeCards: [{ id: 1, tier: 4 }], stardust: 1199 });
    try {
      await preview(page);
      assert.equal(await page.locator(`${panel} [data-exchange-confirm]`).isDisabled(), true);
      assert.match(await page.locator(`${panel} [data-exchange-status]`).textContent(), /不足/);
      assert.deepEqual(await purchases(page), []);
      assert.equal(await page.evaluate(() => window.fixture.state.stardust), 1199);
    } finally { await context.close(); }
  });

  await t.test('continues after an upgrade interrupts the first exchange result', async () => {
    const { context, page, errors } = await fixture(browser, {
      exchangeCards: [{ id: 1, tier: 4 }, { id: 2, tier: 4 }], stardust: 2400, upgradeOnExchange: true
    });
    try {
      await preview(page);
      await confirm(page);
      const log = await events(page);
      assert.deepEqual(await purchases(page), ['exchange:buy:1:1200', 'exchange:buy:2:1200']);
      assert.ok(log.indexOf('upgrade:closed') > log.indexOf('upgrade:shown'));
      assert.ok(log.indexOf('exchange:arm:2') > log.indexOf('upgrade:closed'));
      assert.ok(!log.some(value => value.startsWith('blocked:')));
      assert.equal(await page.evaluate(() => window.fixture.state.stardust), 0);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await t.test('does not offer confirmation when the selected rarity is already complete', async () => {
    const { context, page } = await fixture(browser, { exchangeCards: [{ id: 1, tier: 4 }], owned: ['1'], stardust: 2400 });
    try {
      await preview(page);
      assert.equal(await page.locator(`${panel} [data-exchange-confirm]`).isDisabled(), true);
      assert.match(await page.locator(`${panel} [data-exchange-status]`).textContent(), /全部拥有|无需兑换/);
      assert.deepEqual(await purchases(page), []);
    } finally { await context.close(); }
  });

  await t.test('changing rarity invalidates the previous confirmation until another preview', async () => {
    const { context, page } = await fixture(browser, { exchangeCards: [{ id: 1, tier: 4 }, { id: 2, tier: 3 }], stardust: 2400 });
    try {
      await preview(page);
      assert.equal(await page.locator(`${panel} [data-exchange-confirm]`).isDisabled(), false);
      await page.locator(`${panel} [data-exchange-tier]`).selectOption('3');
      assert.equal(await page.locator(`${panel} [data-exchange-confirm]`).isDisabled(), true);
      await preview(page, 3);
      await confirm(page);
      assert.deepEqual(await purchases(page), ['exchange:buy:2:400']);
      assert.equal(await page.evaluate(() => window.fixture.state.stardust), 2000);
    } finally { await context.close(); }
  });

  await t.test('stops if a displayed price changes after arming and before spending', async () => {
    const { context, page } = await fixture(browser, { exchangeCards: [{ id: 1, tier: 4 }], stardust: 2400 });
    try {
      await preview(page);
      await page.locator(`${panel} [data-exchange-confirm]`).click();
      await page.waitForFunction(() => window.fixture.events.includes('exchange:arm:1'));
      await page.evaluate(() => { document.querySelector('#pickList [data-buy="1"]').dataset.cost = '1201'; });
      await page.waitForFunction(() => !window.aniAuto.state.busy);
      assert.deepEqual(await purchases(page), []);
      assert.equal(await page.evaluate(() => window.fixture.state.stardust), 2400);
      assert.match(await page.locator(`${panel} [data-exchange-status]`).textContent(), /价格|变化|重新/);
    } finally { await context.close(); }
  });

  await t.test('requires a fresh preview when the balance changes before confirmation', async () => {
    const { context, page } = await fixture(browser, { exchangeCards: [{ id: 1, tier: 4 }], stardust: 2400 });
    try {
      await preview(page);
      await page.evaluate(() => { window.fixture.state.stardust = 2399; window.fixture.render(); });
      await confirm(page);
      assert.deepEqual(await purchases(page), []);
      assert.equal(await page.evaluate(() => window.fixture.state.stardust), 2399);
      assert.match(await page.locator(`${panel} [data-exchange-status]`).textContent(), /变化|余额|重新/);
    } finally { await context.close(); }
  });

  await t.test('stops before buying when a planned card price changes', async () => {
    const { context, page } = await fixture(browser, { exchangeCards: [{ id: 1, tier: 4 }], stardust: 2400 });
    try {
      await preview(page);
      await page.evaluate(() => { window.fixture.cards[0].cost = 1201; });
      await confirm(page);
      assert.deepEqual(await purchases(page), []);
      assert.equal(await page.evaluate(() => window.fixture.state.stardust), 2400);
      assert.match(await page.locator(`${panel} [data-exchange-status]`).textContent(), /价格|变化|重新/);
    } finally { await context.close(); }
  });

  await t.test('keeps newly missing cards outside the confirmed list', async () => {
    const { context, page } = await fixture(browser, { exchangeCards: [{ id: 1, tier: 4 }], stardust: 3600 });
    try {
      await preview(page);
      await page.evaluate(() => { window.fixture.cards.push({ id: '2', tier: 4 }); });
      await confirm(page);
      assert.deepEqual(await purchases(page), ['exchange:buy:1:1200']);
      assert.equal(await page.evaluate(() => window.fixture.state.stardust), 2400);
    } finally { await context.close(); }
  });

  for (const manual of [false, true]) {
    await t.test(`${manual ? 'manual interaction pauses' : 'stop cancels'} between arming and spending`, async () => {
      const { context, page } = await fixture(browser, { exchangeCards: [{ id: 1, tier: 4 }], stardust: 2400 });
      try {
        await preview(page);
        await page.locator(`${panel} [data-exchange-confirm]`).click();
        await page.waitForFunction(() => window.fixture.events.includes('exchange:arm:1'));
        if (manual) await page.locator('#dialog [data-pick-tier="3"]').click();
        else await page.locator('#dialog [data-exchange-stop]').click();
        await page.waitForFunction(() => !window.aniAuto.state.busy);
        const log = await events(page);
        assert.deepEqual(await purchases(page), []);
        assert.equal(await page.evaluate(() => window.fixture.state.stardust), 2400);
        await page.waitForTimeout(400);
        assert.deepEqual(await events(page), log);
      } finally { await context.close(); }
    });
  }

  await t.test('ordinary automatic opening never spends an existing exchange preview', async () => {
    const { context, page } = await fixture(browser, { inventory: { 'base:1': 9 }, exchangeCards: [{ id: 1, tier: 4 }], stardust: 2400 });
    try {
      await preview(page);
      await start(page); await idle(page); await stop(page);
      assert.deepEqual(await purchases(page), []);
      assert.equal(await page.evaluate(() => window.fixture.state.stardust), 2400);
      assert.equal(await page.evaluate(() => window.fixture.inventory['base:1']), 9);
      assert.ok(!(await events(page)).some(value => value.startsWith('exchange:arm:')));
    } finally { await context.close(); }
  });
});
