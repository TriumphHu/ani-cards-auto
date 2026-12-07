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
      const before = await page.locator(panel).boundingBox();
      await dragTo(page, client, 40, 450);
      const after = await page.locator(panel).boundingBox();
      assert.ok(Math.abs(after.x - before.x) > 20 || Math.abs(after.y - before.y) > 20, 'a real touch drag must move the panel');
      assert.equal(await page.locator(panel).evaluate(element => element.open), false, 'dragging must not expand the panel');
      assert.equal(await page.evaluate(() => scrollY), 0, 'dragging the handle must not scroll the page');
      for (const [x, y] of [[1, 1], [389, 843]]) {
        await dragTo(page, client, x, y);
        await inside(page);
      }
      await summary.tap();
      assert.equal(await page.locator(panel).evaluate(element => element.open), true, 'a tap must expand after dragging');
      await inside(page);
      await page.setViewportSize({ width: 320, height: 568 });
      await inside(page);
      await page.locator(`${panel} [data-name]`).fill('手机测试');
      for (const selector of ['[data-name]', '[data-start]', '[data-stop]']) {
        const rect = await page.locator(`${panel} ${selector}`).boundingBox();
        assert.ok(rect && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 320.5 && rect.y + rect.height <= 568.5, `${selector} must remain reachable`);
      }
      await summary.tap();
      assert.equal(await page.locator(panel).evaluate(element => element.open), false, 'a tap must still collapse');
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
      await page.locator(`${panel} summary`).click();
      assert.equal(await page.locator(panel).evaluate(element => element.open), false);
      await page.locator(`${panel} summary`).click();
      assert.equal(await page.locator(panel).evaluate(element => element.open), true);
      assert.deepEqual(await events(page), []);
    } finally { await context.close(); }
  });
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
