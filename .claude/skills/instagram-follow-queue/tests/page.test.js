// Drives the page in a phone-sized browser against a stand-in for the artifact database.
// Needs Playwright. Instagram is never contacted: every request to it is answered here.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const file = name => readFileSync(path.join(__dirname, '../page', name), 'utf8');
const START = Date.parse('2026-03-01T12:00:00Z');   // the page's clock stands still here until a test moves it
let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(() => browser.close());

// Behaves like the real store: this device's own saves show at once and are undone if they fail, reads
// give what the store has, and other devices' changes may not have arrived yet (`other(fn, false)`).
// Tests set window.failSaves, for one entry only with window.failOnly, and how long things take: window.delay, window.saveDelay (Infinity means no
// answer) and window.answerDelay, the time between a save being stored and the page being told so.
function standIn({ seed, store, cached, blockMemory }) {
  const KEY = 'stand-in-db', memory = sessionStorage, listeners = new Set(), onTheirWay = new Set();
  const pause = (ms = window.delay) => new Promise(r => { if (ms !== Infinity) setTimeout(r, ms || 0); });
  if (!memory.getItem(KEY)) memory.setItem(KEY, JSON.stringify(seed));
  const server = () => JSON.parse(memory.getItem(KEY));
  const onServer = change => { const all = server(); change(all); memory.setItem(KEY, JSON.stringify(all)); };
  let heard = cached || server(), fromCache = !!cached;
  const view = () => { const all = { ...heard }; onTheirWay.forEach(change => change(all)); return all; };
  const tell = only => listeners.forEach(l => { if (!only || l.at === only) l.next(); });
  const save = async (p, change) => {
    onTheirWay.add(change); tell();
    await pause(window.saveDelay);
    onTheirWay.delete(change);
    if (window.failSaves && p === (window.failOnly ?? p)) { tell(); throw { code: window.failSaves === true ? 'unavailable' : window.failSaves }; }
    onServer(change); change(heard); tell();
    if (window.answerDelay) await pause(window.answerDelay);
  };
  const one = (p, data, old) => ({ id: p.split('/').pop(), exists: !!data, data: () => data && Object.freeze({ ...data }), metadata: { fromCache: old } });
  const all = (c, docs, old) => ({ docs: Object.keys(docs).filter(p => p.startsWith(c + '/')).map(p => one(p, docs[p], old)), metadata: { fromCache: old } });
  const read = async pick => { window.reads = (window.reads || 0) + 1; await pause(); return pick(window.offline ? view() : server(), fromCache || !!window.offline); };
  const doc = p => ({
    get: () => read((docs, old) => one(p, docs[p], old)),
    set: d => save(p, docs => { docs[p] = d; }),
    delete: () => save(p, docs => { delete docs[p]; })
  });
  const collection = c => ({
    get: () => read((docs, old) => all(c, docs, old)),
    onSnapshot(next, error) {
      const l = { at: c, error, next: () => next(all(c, view(), fromCache)) };
      listeners.add(l);
      setTimeout(l.next);
    }
  });
  Object.assign(window, {
    other(change, hears = true) { onServer(change); if (hears) { heard = server(); tell(); } },
    catchUp(only) { heard = server(); fromCache = false; tell(only); },
    lose(at) { listeners.forEach(l => { if (l.at === at) { listeners.delete(l); l.error({ code: 'revoked' }); } }); },
    claude: { use: async name => store && name === 'db' ? { doc, collection } : null }
  });
  if (blockMemory) for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { get() { throw new Error('blocked'); } });
}

async function open(seed = {}, { store = true, cached, blockMemory, context, ...options } = {}) {
  const first = !context;
  context ??= await browser.newContext({ viewport: { width: 360, height: 640 }, hasTouch: true, locale: 'en-US', timezoneId: 'UTC', ...options });
  if (first) await context.clock.install({ time: START - 60000 });
  const page = await context.newPage(), visits = [], errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.host === 'page.test') return route.fulfill({ contentType: url.pathname.endsWith('.js') ? 'text/javascript' : 'text/html', body: file(url.pathname.slice(1) || 'index.html') });
    if (!route.request().isNavigationRequest()) return route.abort();
    visits.push(url.href);
    return route.fulfill({ status: 204 });   // "no content" keeps this page open, as Claude's viewer does
  });
  await page.addInitScript(standIn, { seed, store, cached, blockMemory });
  // Resolves once the browser has drawn and the page has been told about everything that changed size.
  const drawn = () => page.evaluate(() => new Promise(r => { const o = new ResizeObserver(() => { o.disconnect(); r(); }); o.observe(document.body); }));
  const t = {
    page, visits, context,
    async wait(ms = 1000) { await drawn(); await page.clock.runFor(ms); await drawn(); },
    async tap(selector) { await t.wait(); await page.click(selector); await t.wait(); },
    async type(selector, text) { await t.wait(); await page.fill(selector, text); await page.locator(selector).blur(); await t.wait(); },
    // Two taps on the same spot of the glass, whatever has moved there in between.
    async doubleTap(selector, gap) {
      await t.wait();
      await page.locator(selector).evaluate(e => e.scrollIntoView({ block: 'center' }));
      const b = await page.locator(selector).boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2;
      assert.ok(await page.locator(selector).evaluate((e, [x, y]) => e.contains(document.elementFromPoint(x, y)), [x, y]), selector + ' is covered');
      await page.mouse.click(x, y);
      await t.wait(gap);
      await page.mouse.click(x, y);
      await t.wait();
    },
    text: id => page.textContent('#' + id),
    shows: id => page.isVisible('#' + id),
    box: () => page.inputValue('#paste'),
    reload: async () => { await page.reload(); await t.wait(); },
    saved: () => page.evaluate(() => JSON.parse(sessionStorage.getItem('stand-in-db'))),
    async statuses(...names) { const s = await t.saved(); return names.map(n => s['accounts/' + n]?.status ?? 'gone'); },
    async done() { assert.deepEqual(errors, []); await context.close(); }
  };
  await page.goto('https://page.test/');
  if (first) await context.clock.pauseAt(START);
  await t.wait();
  return t;
}
const ago = minutes => new Date(START - minutes * 60000).toISOString();
const queued = i => ({ status: 'queued', addedBy: 'you', addedAt: `2026-01-01T00:00:0${i}.000Z` });
const waiting = (...names) => Object.fromEntries(names.map((n, i) => ['accounts/' + n, queued(i)]));
const followed = minutes => ({ status: 'followed', addedBy: 'you', addedAt: '2025-01-01T00:00:00.000Z', doneAt: ago(minutes) });
const mark = status => `[data-mark=${status}]`;

test('open, follow, mark: the next account comes up and the list is saved', async () => {
  const t = await open(waiting('aa', 'bb'));
  await t.tap('#go');
  assert.equal(await t.text('ask'), 'Did you follow @aa?');
  await t.tap(mark('followed'));
  assert.equal(await t.text('go'), 'Open @bb');
  await t.tap('#go'); await t.tap(mark('requested'));
  assert.deepEqual(t.visits, ['https://www.instagram.com/aa/', 'https://www.instagram.com/bb/']);
  assert.deepEqual(await t.statuses('aa', 'bb'), ['followed', 'requested']);
  assert.match(await t.text('message'), /All done/);
  assert.equal(await t.text('count'), '2 of 2 done · 2 of 20 in 24 hours');
  await t.done();
});

test('only an opened profile can be marked', async () => {
  const t = await open(waiting('aa', 'bb'));
  for (const s of ['followed', 'requested', 'not_found']) assert.ok(await t.page.isDisabled(mark(s)), s);
  await t.tap('#go'); await t.tap('[aria-label="Remove @aa"]'); await t.reload();
  await t.type('#paste', '@aa'); await t.tap('#add');
  await t.tap('[aria-label="Remove @bb"]');
  assert.equal(await t.text('who'), '@aa');
  assert.ok(await t.page.isDisabled(mark('followed')), 'removed and added again: open it again');
  await t.tap('#go');
  await t.page.evaluate(() => other(all => { delete all['accounts/aa']; }));
  await t.page.evaluate(row => other(all => { all['accounts/aa'] = row; }), queued(1));
  assert.ok(await t.page.isDisabled(mark('followed')), 'the same, done on another phone');
  await t.done();
});

test('several opened profiles can be marked one after another, also after a reload', async () => {
  const t = await open(waiting('aa', 'bb', 'cc', 'dd'));
  await t.tap('.name >> text=@bb'); await t.tap('.name >> text=@cc'); await t.reload();
  assert.equal(await t.text('ask'), 'Did you follow @cc? 1 more to answer after this.');
  await t.tap(mark('followed'));
  assert.equal(await t.text('ask'), 'Did you follow @bb?');
  await t.tap(mark('not_found'));
  assert.equal(await t.text('go'), 'Open @aa');
  assert.ok(await t.page.isDisabled(mark('followed')));
  assert.deepEqual(await t.statuses('aa', 'bb', 'cc', 'dd'), ['queued', 'not_found', 'followed', 'queued']);
  await t.done();
});

test('a double tap never does a second thing', async () => {
  const seed = { ...waiting('aa', 'bb', 'cc', 'dd'), 'accounts/ee': followed(9), 'accounts/ff': followed(8) };
  seed['accounts/aa'].note = 'A note long enough to move the buttons down by a line or two. '.repeat(2);
  for (const gap of [40, 400]) {
    let t = await open(seed);
    const all = () => t.statuses('aa', 'bb', 'cc', 'dd', 'ee', 'ff');
    await t.doubleTap('#go', 900);
    assert.deepEqual(await all(), ['queued', 'queued', 'queued', 'queued', 'followed', 'followed']);
    const visits = t.visits.length;
    await t.doubleTap(mark('followed'), gap);
    assert.deepEqual(await all(), ['followed', 'queued', 'queued', 'queued', 'followed', 'followed']);
    await t.doubleTap(mark('skipped'), gap);
    assert.deepEqual(await all(), ['followed', 'skipped', 'queued', 'queued', 'followed', 'followed']);
    await t.doubleTap('#undo', gap);
    assert.deepEqual(await all(), ['followed', 'queued', 'queued', 'queued', 'followed', 'followed']);
    await t.doubleTap('[aria-label="Remove @bb"]', gap);
    assert.deepEqual(await all(), ['followed', 'gone', 'queued', 'queued', 'followed', 'followed']);
    await t.doubleTap('[aria-label="Put back @ff"]', gap);
    assert.deepEqual(await all(), ['followed', 'gone', 'queued', 'queued', 'followed', 'queued']);
    await t.doubleTap('#warned', gap); await t.doubleTap('#resume', gap);
    assert.equal(t.visits.length, visits, 'no profile was opened by accident');
    assert.equal(await t.text('go'), 'Open @ff');
    await t.done();
  }
});

test('taps are ignored for 0.7 seconds after anything moves, whatever moved it', async () => {
  const t = await open({ ...waiting('aa', 'bb', 'cc', 'dd', 'gg'), 'accounts/ee': followed(9) });
  await t.tap('#go');
  // Moves something, taps at once and again just before the time is up: nothing may happen. A moment later it works.
  const ignored = async (why, move, selector) => {
    const now = async () => [await t.saved(), await t.text('sayText'), t.visits.length];
    await t.wait();
    await move();
    await t.wait(5);
    const before = await now();
    for (const ms of [600, 5]) { await t.page.click(selector); await t.wait(ms); }
    assert.deepEqual(await now(), before, why);
    await t.wait(100);
    await t.page.click(selector); await t.wait(5);
    assert.notDeepEqual(await now(), before, why + ', and works again after that');
  };
  const style = css => t.page.evaluate(css => { document.head.append(Object.assign(document.createElement('style'), { textContent: css })); }, css);
  await ignored('a late font moved the buttons', () => style('#who{font-size:150px!important}'), mark('skipped'));
  await ignored('a message pushed the list down', () => style('#result{height:90px}'), '[aria-label="Remove @gg"]');
  await ignored('one account took another’s place', () => t.page.evaluate(() => other(all => {
    all['accounts/zz'] = { ...all['accounts/dd'] }; delete all['accounts/dd'];
  })), '#waiting li:last-child button');
  await ignored('another phone changed the list', () => t.page.evaluate(() => other(all => { delete all['accounts/bb']; })), '.name >> text=@cc');
  await ignored('a message appeared under the finger', () => t.page.click('[aria-label="Put back @ee"]'), '#undo');
  await ignored('a message went away under the finger', () => t.page.clock.runFor(9000), '[aria-label="Put back @ee"]');
  await t.type('#paste', 'two words'); await t.tap('#add');
  await ignored('Undo appeared after clearing the box', () => t.page.click('#clear'), '#undo');
  await t.done();
});

test('nothing else can be done while a change is being saved', async () => {
  const t = await open(waiting('aa', 'bb', 'cc'));
  await t.tap('#go'); await t.wait();
  await t.page.evaluate(() => { window.delay = 3000; });
  await t.page.click(mark('followed'));
  await t.wait(2000);
  assert.equal(await t.text('sayText'), 'Saving…');
  await t.page.click('[aria-label="Remove @cc"]');
  await t.type('#limit', '7');
  assert.match(await t.text('sayText'), /Still saving/);
  await t.wait(5000);
  assert.deepEqual(await t.statuses('aa', 'bb', 'cc'), ['followed', 'queued', 'queued']);
  assert.equal(await t.page.inputValue('#limit'), '20');
  assert.equal(await t.text('sayText'), '@aa: followed.');
  await t.done();
});

test('adding takes out of the box only what is now on the list', async () => {
  const t = await open(waiting('nasa'));
  await t.type('#paste', 'Follow these: @nasa\n@natgeo, https://instagram.com/spacex?igsh=x\nhttps://evil.com/instagram.com/bad\n@esa, account_01, account_02');
  await t.tap('#add');
  assert.equal(await t.text('result'), 'Added 3. 1 already on the list. Whatever wasn’t added is still in the box.');
  assert.match(await t.text('more'), /evil\.com\/instagram\.com\/bad: not an Instagram link/);
  assert.equal(await t.box(), 'Follow these:\nhttps://evil.com/instagram.com/bad\naccount_01, account_02');
  assert.equal(await t.page.evaluate(() => window.reads), 1, 'one read, however many names');
  assert.deepEqual(Object.keys(await t.saved()), ['nasa', 'natgeo', 'spacex', 'esa'].map(n => 'accounts/' + n));
  await t.type('#paste', 'nasa'); await t.tap('#add');
  assert.deepEqual([await t.text('result'), await t.text('more')], ['1 already on the list.', ''], 'a bare name that is on the list needs no question');
  await t.type('#paste', Array.from({ length: 25 }, (_, i) => 'no-' + i).join('\n')); await t.tap('#add');
  assert.equal(await t.page.locator('#more li').count(), 21);
  assert.match(await t.text('more'), /and 5 more/);
  assert.match(await t.text('result'), /^Nothing to add here\. Start each username with an @/);
  await t.type('#paste', '  two   words '); await t.tap('#add');
  assert.match(await t.text('more'), /^two words: more than one word/);
  await t.type('#paste', 'Follow these:\nhttps://evil.com/instagram.com/bad\naccount_01, account_02'); await t.tap('#clear');
  assert.equal(await t.box(), '');
  await t.type('#paste', '@new'); await t.tap('#undo');
  assert.equal(await t.box(), 'Follow these:\nhttps://evil.com/instagram.com/bad\naccount_01, account_02\n@new');
  await t.done();
});

test('doubtful names are never added without a yes, however often Add is tapped', async () => {
  const t = await open();
  await t.type('#paste', '@nasa\nThanks!\nTikTok: @nasatok\nnatgeo');
  await t.doubleTap('#add', 300); await t.tap('#add'); await t.reload(); await t.tap('#add');
  assert.deepEqual(Object.keys(await t.saved()), ['accounts/nasa']);
  const ticks = () => t.page.$$eval('#more label', all => all.map(l => [l.textContent, l.firstChild.checked]));
  assert.deepEqual(await ticks(), [['@thanks', false], ['@nasatok (listed with another app)', false], ['@natgeo', true]]);
  await t.page.locator('#paste').pressSequentially('\n@spacex'); await t.tap('#addTicked');
  assert.deepEqual(Object.keys(await t.saved()), ['accounts/nasa', 'accounts/natgeo']);
  assert.match(await t.box(), /^Thanks!\nTikTok: @nasatok\n@spacex$/, 'what was typed meanwhile is still there');
  await t.type('#paste', 'Verified\nna-sa\nes-a\nesa'); await t.tap('#add');
  await t.type('#paste', 'Verified\nna.sa\nes-a\nesa'); await t.page.uncheck('input[value=esa]'); await t.tap('#addTicked');
  assert.equal(await t.text('sayText'), 'Nothing is ticked yet.');
  await t.page.check('input[value=esa]'); await t.tap('#addTicked');
  assert.match(await t.text('more'), /^es-a: not a valid/, 'no complaint about the one that was fixed');
  assert.equal(await t.box(), 'Verified\nna.sa\nes-a');
  await t.type('#paste', 'tiktok\nnasa_on_tiktok\n@nasatok\nInstagram\njaxa\n1\tisro\t98'); await t.tap('#add');
  const other = ' (listed with another app)', digits = ' (no letters)';
  assert.deepEqual(await ticks(), [['@nasa_on_tiktok' + other, false], ['@nasatok' + other, false], ['@jaxa', true], ['@1' + digits, false], ['@isro', true], ['@98' + digits, false]]);
  await t.tap('#addTicked'); await t.tap('#add');
  assert.equal(await t.box(), 'tiktok\nnasa_on_tiktok\n@nasatok\nInstagram\n1, 98', 'the headings stay, so the doubt stays');
  assert.deepEqual(Object.keys(await t.saved()).length, 5);
  await t.done();
});

test('a reload, a lost connection or a second tab while adding loses nothing', async () => {
  const names = Array.from({ length: 12 }, (_, i) => 'user' + i), paste = names.map(n => '@' + n).join('\n');
  const t = await open();
  await t.type('#paste', paste); await t.reload();
  assert.equal(await t.box(), paste, 'typed, not added yet');
  await t.page.evaluate(() => { window.delay = 1000; });
  await t.tap('#add'); await t.wait(1500);
  assert.ok(await t.page.isDisabled('#add'));
  assert.equal(await t.page.getAttribute('#paste', 'readonly'), '');
  await t.reload();
  const saved = Object.keys(await t.saved()).map(p => p.split('/')[1]);
  assert.equal(saved.length, 5, 'stopped after the first few');
  assert.deepEqual([...saved, ...(await t.box()).replaceAll('@', '').split('\n')].sort(), [...names].sort());
  await t.page.evaluate(() => { window.failSaves = true; });
  await t.tap('#add');
  assert.match(await t.text('result'), /^\d+ not saved\. Whatever/);
  await t.page.evaluate(() => { window.failSaves = false; });
  await t.tap('#add');
  assert.equal(Object.keys(await t.saved()).length, names.length);
  assert.equal(await t.box(), '');
  await t.type('#paste', '@mine');
  const second = await open({}, { context: t.context });
  assert.equal(await second.box(), '@mine', 'a new tab starts from the last one');
  await second.type('#paste', '@other'); await t.reload(); await second.reload();
  assert.deepEqual([await t.box(), await second.box()], ['@mine', '@other'], 'each tab keeps its own');
  await t.done();
});

test('one name that can’t be saved stays in the box, and the rest isn’t tried without a connection', async () => {
  const t = await open();
  await t.page.evaluate(() => { window.failSaves = true; window.failOnly = 'accounts/bb'; });
  await t.type('#paste', '@aa\n@bb\n@cc'); await t.tap('#add');
  assert.equal(await t.text('result'), 'Added 2. 1 not saved. Whatever wasn’t added is still in the box.');
  assert.match(await t.text('sayText'), /^Part of the list wasn’t saved/);
  assert.deepEqual([await t.box(), await t.statuses('aa', 'bb', 'cc')], ['@bb', ['queued', 'gone', 'queued']]);
  // Saved five at a time, so without an answer this would take three times 15 seconds.
  await t.page.evaluate(() => { window.failSaves = false; window.saveDelay = Infinity; });
  await t.type('#paste', Array.from({ length: 12 }, (_, i) => '@user' + i).join('\n')); await t.tap('#add'); await t.wait(16000);
  assert.match(await t.text('result'), /^12 not saved/);
  assert.ok(await t.page.isEnabled('#add'));
  await t.done();
});

test('the queue holds 200, and the rest waits in the box', async () => {
  const seed = Object.fromEntries(Array.from({ length: 199 }, (_, i) => ['accounts/user' + i, queued(1)]));
  const t = await open(seed);
  await t.type('#paste', '@aa\n@bb\n@cc'); await t.tap('#add');
  assert.equal(await t.text('result'), 'Added 1. 2 not added, because the queue holds 200. Whatever wasn’t added is still in the box.');
  assert.equal(await t.box(), '@bb\n@cc');
  await t.done();
});

test('a failed save names the account, is visible on a small screen and changes nothing', async () => {
  const t = await open(waiting('aa'));
  await t.tap('#go');
  await t.page.evaluate(() => { window.failSaves = true; });
  await t.tap(mark('followed'));
  const box = await t.page.locator('#sayText').boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 640, 'on screen');
  assert.match(await t.text('sayText'), /^@aa wasn’t saved/);
  assert.equal(await t.text('ask'), 'Did you follow @aa?', 'can be tried again');
  await t.page.evaluate(() => { window.failSaves = false; window.offline = true; });
  await t.tap(mark('followed'));
  assert.deepEqual(await t.statuses('aa'), ['queued'], 'offline, only this phone’s own copy can be read');
  assert.match(await t.text('sayText'), /^@aa wasn’t saved/);
  await t.page.evaluate(() => { window.offline = false; });
  await t.tap(mark('followed'));
  assert.deepEqual(await t.statuses('aa'), ['followed']);
  for (const [code, text] of [['quota_exceeded', /the list is full/], ['resource_exhausted', /too many changes at once\. Wait a minute/]]) {
    await t.page.evaluate(code => { window.failSaves = code; }, code);
    await t.tap('[aria-label="Put back @aa"]');
    assert.match(await t.text('sayText'), text);
  }
  await t.done();
});

test('a save that gets no answer lets go after 15 seconds, and a late answer changes nothing', async () => {
  const t = await open(waiting('aa', 'bb'));
  await t.page.evaluate(() => { window.delay = 20000; });
  await t.tap('[aria-label="Remove @aa"]'); await t.wait(15000);
  assert.match(await t.text('sayText'), /^No answer yet\. @aa may not be saved/);
  await t.page.evaluate(() => { window.delay = 0; });
  await t.tap('[aria-label="Remove @bb"]'); await t.wait(30000);
  assert.deepEqual(await t.statuses('aa', 'bb'), ['queued', 'gone']);
  await t.page.evaluate(() => { window.delay = Infinity; });
  await t.type('#paste', '@cc\n@dd\n@ee'); await t.tap('#add'); await t.wait(15000);
  assert.equal(await t.text('result'), '3 not saved. Whatever wasn’t added is still in the box.', 'one wait, not three');
  await t.done();
});

test('a name whose save got no answer stays in the box until it really is on the list', async () => {
  const t = await open();
  await t.page.evaluate(() => { window.saveDelay = 20000; });
  await t.type('#paste', '@aa\n@bb'); await t.tap('#add'); await t.wait(15000);
  assert.equal(await t.text('result'), '2 not saved. Whatever wasn’t added is still in the box.');
  assert.match(await t.text('waitingTitle'), /2 waiting/, 'the store shows this phone its own unfinished saves');
  await t.page.evaluate(() => { window.saveDelay = 0; window.failSaves = true; });
  await t.tap('#add');
  assert.equal(await t.box(), '@aa\n@bb');
  await t.wait(9000);
  assert.deepEqual([await t.box(), await t.saved()], ['@aa\n@bb', {}], 'the first saves were refused in the end');
  await t.page.evaluate(() => { window.failSaves = false; });
  await t.tap('#add');
  assert.deepEqual([await t.box(), await t.statuses('aa', 'bb')], ['', ['queued', 'queued']]);
  // Removed on another phone, which this one hasn't heard about: it is not on the list any more.
  await t.page.evaluate(() => other(all => { delete all['accounts/aa']; }, false));
  await t.type('#paste', '@aa'); await t.tap('#add');
  assert.deepEqual([await t.text('result'), await t.statuses('aa')], ['Added 1.', ['queued']]);
  await t.done();
});

test('undo restores the account, and an opened one can be marked again', async () => {
  const t = await open(waiting('aa', 'bb'));
  await t.tap('#go'); await t.tap(mark('followed')); await t.tap('#undo');
  assert.equal(await t.text('sayText'), 'Undone for @aa.');
  assert.equal(await t.text('ask'), 'Did you follow @aa?');
  await t.tap('[aria-label="Remove @aa"]'); await t.tap('#undo');
  assert.equal(await t.text('ask'), 'Did you follow @aa?');
  assert.deepEqual((await t.saved())['accounts/aa'].addedAt, queued(0).addedAt);
  await t.done();
});

test('a phone that hasn’t caught up never overwrites what another one saved', async () => {
  const newer = { ...followed(5), addedAt: queued(0).addedAt };
  const elsewhere = (t, row) => t.page.evaluate(row => other(all => { all['accounts/aa'] = row; }, false), row);
  for (const act of [mark('skipped'), '[aria-label="Remove @aa"]']) {
    const t = await open(waiting('aa', 'bb'));
    await elsewhere(t, newer);
    await t.tap(act);
    assert.deepEqual((await t.saved())['accounts/aa'], newer, act);
    assert.equal(await t.text('sayText'), '@aa already says “Followed”, so nothing was changed.');
    assert.equal(await t.text('go'), 'Open @bb', 'and shows the newer state');
    await t.done();
  }
  let t = await open(waiting('aa', 'bb'));
  await t.tap(mark('skipped')); await elsewhere(t, newer); await t.tap('#undo');
  assert.deepEqual((await t.saved())['accounts/aa'], newer, 'undo');
  await t.tap('#go'); await t.tap(mark('followed'));
  const again = { ...(await t.saved())['accounts/bb'], doneAt: ago(-60) };
  await t.page.evaluate(row => other(all => { all['accounts/bb'] = row; }, false), again);
  await t.tap('#undo');
  assert.deepEqual((await t.saved())['accounts/bb'], again, 'the same answer given again later is newer too');
  await t.page.evaluate(() => other(all => { delete all['accounts/bb']; all['accounts/cc'] = { ...all['accounts/aa'], status: 'queued', doneAt: '' }; }));
  await t.page.evaluate(() => other(all => { delete all['accounts/cc']; }, false));
  await t.tap(mark('skipped'));
  assert.equal(await t.text('sayText'), '@cc is no longer on the list.');
  await t.done();

  t = await open();
  await elsewhere(t, newer);
  await t.type('#paste', '@aa'); await t.tap('#add');
  assert.deepEqual((await t.saved())['accounts/aa'], newer, 'adding');
  assert.equal(await t.text('result'), '1 already on the list.');
  await t.page.evaluate(() => other(all => { all['state/pausedUntil'] = { value: '2099-01-01T00:00:00.000Z' }; }, false));
  await t.type('#limit', '7'); await t.wait();
  assert.deepEqual((await t.saved())['state/pausedUntil'], { value: '2099-01-01T00:00:00.000Z' }, 'the limit');
  assert.deepEqual((await t.saved())['state/limit'], { value: 7 });
  await t.done();
});

test('shows a newer change from another phone, even if it comes while this one’s save is being confirmed', async () => {
  const t = await open(waiting('aa', 'bb'));
  const during = async (change, newer) => { await t.wait(); await change(); await t.wait(500); await t.page.evaluate(newer); await t.wait(2000); };
  await t.page.evaluate(() => { window.answerDelay = 1000; });
  await during(() => t.page.click(mark('skipped')), () => other(all => { all['accounts/aa'] = { ...all['accounts/aa'], status: 'not_found' }; }));
  assert.match(await t.text('done'), /^@aaNot found/);
  await during(() => t.page.fill('#limit', '5').then(() => t.page.locator('#limit').blur()), () => other(all => { all['state/limit'] = { value: 7 }; }));
  assert.equal(await t.page.inputValue('#limit'), '7');
  await t.type('#paste', '@cc');
  await during(() => t.page.click('#add'), () => other(all => { all['accounts/cc'] = { ...all['accounts/cc'], status: 'skipped' }; }));
  assert.match(await t.text('doneTitle'), /2 done/);
  await t.done();
});

test('nothing is saved while the store can only be read from an old copy', async () => {
  const t = await open({ ...waiting('aa'), 'state/pausedUntil': { value: '2099-01-01T00:00:00.000Z' } }, { cached: waiting('aa') });
  const idle = async () => [await t.shows('card'), await t.shows('lists'), await t.page.isDisabled('#add'), await t.page.isDisabled('#warned')];
  assert.deepEqual(await idle(), [false, false, true, true]);
  await t.page.evaluate(() => catchUp('accounts')); await t.wait();
  assert.deepEqual(await idle(), [false, false, true, true], 'a pause might still be on its way');
  await t.wait(9000);
  assert.match(await t.text('message'), /Still connecting/);
  await t.page.evaluate(() => catchUp()); await t.wait();
  assert.match(await t.text('message'), /Paused until/);
  await t.done();
});

test('everything stops when either connection is lost', async () => {
  for (const part of ['accounts', 'state']) {
    const t = await open(waiting('aa'));
    await t.page.evaluate(part => { lose(part); other(all => { all['state/limit'] = { value: 5 }; }); }, part); await t.wait();
    assert.match(await t.text('trouble'), /Lost the connection/, part);
    assert.deepEqual([await t.shows('card'), await t.shows('lists')], [false, false]);
    assert.ok(await t.page.isDisabled('#add'));
    await t.done();
  }
});

test('the limit covers any 24 hours, and the waiting list respects it', async () => {
  const seed = { ...waiting('aa', 'bb'), 'accounts/late': { ...followed(23 * 60), status: 'requested' }, 'accounts/old': followed(25 * 60), 'state/limit': { value: 1 } };
  const t = await open(seed);
  assert.equal(await t.text('message'), 'That’s 1 in 24 hours. Carry on from Sun, Mar 1, 1:00 PM, or change the limit below.');
  assert.equal(await t.shows('card'), false);
  assert.equal(await t.page.locator('#waiting a[href]').count(), 0);
  for (const bad of ['', '0', '101', '2.5']) {
    await t.type('#limit', bad); await t.wait();
    assert.equal(await t.page.inputValue('#limit'), '1', `"${bad}" keeps the old limit`);
  }
  await t.type('#limit', '2'); await t.wait();
  assert.equal(await t.text('go'), 'Open @aa');
  await t.tap('#go'); await t.type('#limit', '1'); await t.wait();
  assert.equal(await t.text('ask'), 'Did you follow @aa?', 'an opened profile can still be marked');
  await t.tap(mark('followed'));
  assert.equal(await t.shows('card'), false);
  await t.wait(24 * 60 * 60 * 1000 + 60000);
  assert.equal(await t.text('go'), 'Open @bb', 'opens up again by itself');
  await t.done();
});

test('opened profiles use up the limit until they are marked', async () => {
  const t = await open({ ...waiting('aa', 'bb', 'cc', 'dd'), 'accounts/ee': followed(9), 'state/limit': { value: 3 } });
  const links = () => t.page.$$eval('#waiting a[href]', all => all.map(a => a.textContent));
  await t.tap('.name >> text=@aa'); await t.tap('.name >> text=@bb');
  assert.equal(await t.text('ask'), 'Did you follow @bb? 1 more to answer before you can open others.');
  assert.deepEqual(await links(), ['@aa', '@bb'], 'only what is open already');
  await t.tap('.name >> text=@cc');
  await t.tap(mark('skipped'));
  assert.deepEqual(await links(), ['@aa', '@cc', '@dd'], 'a skipped one makes room');
  await t.tap('.name >> text=@cc'); await t.tap(mark('followed')); await t.tap(mark('followed'));
  assert.equal(await t.text('count'), '4 of 5 done · 3 of 3 in 24 hours');
  assert.match(await t.text('message'), /^That’s 3 in 24 hours/);
  assert.equal(t.visits.length, 3);
  await t.done();
});

test('a warning pauses everything for 24 hours, also after a reload', async () => {
  const t = await open(waiting('aa', 'bb'));
  await t.tap('#go'); await t.tap('#warned'); await t.reload();
  assert.match(await t.text('message'), /Paused until Mon, Mar 2/);
  assert.equal(await t.shows('card'), false);
  assert.equal(await t.page.locator('#waiting a[href]').count(), 0);
  await t.tap('#resume');
  assert.ok(await t.shows('card'));
  await t.tap('#warned'); await t.tap('#undo');
  assert.ok(await t.shows('card'));
  await t.tap('#warned');
  const first = await t.text('message');
  await t.wait(2 * 60 * 60 * 1000); await t.tap('#warned');
  assert.notEqual(await t.text('message'), first, 'a second warning starts the 24 hours again');
  await t.tap('#undo');
  assert.equal(await t.text('message'), first);
  await t.done();
});

test('a tampered list cannot inject markup or a foreign link', async () => {
  const t = await open({
    'accounts/ok': { status: 'constructor', note: '<img src=x onerror="window.hit=1">', source: 'javascript:window.hit=1', addedAt: 7 },
    'accounts/p': { status: 'queued' }, 'accounts/UPPER': { status: 'queued' }, 'accounts/a..b': { status: 'queued' },
    'accounts/nul': null, 'state/limit': { value: '1e9' }, 'state/pausedUntil': { value: 9e15 }
  });
  assert.deepEqual([await t.page.locator('.list li').count(), await t.page.locator('#waiting li').count()], [1, 1]);
  assert.equal(await t.page.evaluate(() => window.hit), undefined);
  const links = await t.page.$$eval('a[href]', all => all.map(a => a.href));
  assert.ok(links.length && links.every(l => l === 'https://www.instagram.com/ok/'), links.join());
  assert.equal(await t.page.inputValue('#limit'), '20');
  await t.done();
});

test('says when a username wasn’t confirmed', async () => {
  const row = extra => ({ status: 'queued', addedAt: ago(1), ...extra });
  const t = await open({
    'accounts/checked': row({ addedBy: 'claude', source: 'https://www.nasa.gov/social' }), 'accounts/unchecked': row({ addedBy: 'claude' }),
    'accounts/nobody': row({}), 'accounts/circular': row({ addedBy: 'claude', source: 'https://www.instagram.com/circular/' }),
    'accounts/plain': row({ addedBy: 'claude', source: 'http://nasa.gov/' }), 'accounts/mine': row({ addedBy: 'you' })
  });
  const labels = await t.page.$$eval('#waiting li', all => Object.fromEntries(all.map(li => [li.querySelector('.name').textContent, li.querySelector('.meta').textContent])));
  const no = 'Username not confirmed';
  assert.deepEqual(labels, { '@checked': 'Username checked on nasa.gov', '@circular': no, '@mine': '', '@nobody': no, '@plain': no, '@unchecked': no });
  await t.done();
});

test('without a store or browser memory it still works, and says the list is temporary', async () => {
  const t = await open({}, { store: false, blockMemory: true });
  assert.match(await t.text('trouble'), /can’t be opened here/);
  await t.type('#paste', '@aa'); await t.tap('#add'); await t.tap('#go'); await t.tap(mark('followed'));
  assert.equal(await t.text('count'), '1 of 1 done · 1 of 20 in 24 hours');
  await t.type('#limit', '3');
  assert.equal(await t.text('count'), '1 of 1 done · 1 of 3 in 24 hours');
  assert.ok(await t.shows('trouble'));
  await t.done();
});

const long = Object.fromEntries(Array.from({ length: 150 }, (_, i) => ['accounts/user' + i, i % 2 ? queued(1) : followed(99999)]));

test('a change redraws only the entries it affects, so a long list stays quick', async () => {
  const t = await open(long);
  await t.page.evaluate(() => {
    window.redrawn = new Set();
    new MutationObserver(all => all.forEach(m => { const li = m.target.closest('li'); if (li) redrawn.add(li.querySelector('.name').textContent); }))
      .observe(document.getElementById('lists'), { subtree: true, childList: true, attributes: true });
  });
  await t.tap('[aria-label="Remove @user5"]'); await t.tap('#go'); await t.tap(mark('followed'));
  await t.type('#paste', '@aa\n@user0'); await t.tap('#add');
  assert.deepEqual(await t.page.evaluate(() => [...window.redrawn]), ['@user1']);
  await t.done();
});

test('the warning button stays in reach however long the lists get', async () => {
  for (const width of [360, 1200]) {
    const t = await open(long, { viewport: { width, height: 640 } });
    const { y } = await t.page.locator('#warned').boundingBox();
    assert.ok(y < 1200, `${Math.round(y)} px down on a screen ${width} px wide`);
    await t.done();
  }
});

test('fits a small phone with long names and notes', async () => {
  const seed = waiting('w'.repeat(30), 'bb');
  seed['accounts/bb'].note = 'x'.repeat(200);
  const t = await open(seed, { viewport: { width: 320, height: 568 } });
  await t.type('#paste', 'a'.repeat(30) + '\n' + 'na-'.repeat(60)); await t.tap('#add');
  await t.tap('.name >> text=@bb'); await t.wait();
  const spills = await t.page.$$eval('body *', all => all.filter(e => e.offsetParent && (e.getBoundingClientRect().right > innerWidth + 1 || (e.clientWidth && e.scrollWidth > e.clientWidth + 1))).map(e => e.id || e.className || e.tagName));
  assert.deepEqual(spills, []);
  assert.ok(await t.page.$$eval('button, a.go, #more label', all => all.filter(e => e.offsetParent).every(e => e.getBoundingClientRect().height >= 44)), 'every control is at least 44px tall');
  await t.done();
});
