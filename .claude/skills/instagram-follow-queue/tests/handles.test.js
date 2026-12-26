const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { parse, without, isHandle, profileUrl } = require('../page/handles.js');

const handles = text => parse(text).handles;
const asked = text => { const r = parse(text); assert.deepEqual(r.handles, [], text); return r.unsure.map(u => u.handle); };
function refused(text, reason) {
  const r = parse(text);
  assert.deepEqual([r.handles, r.unsure], [[], []], text);
  assert.equal(r.rejected.length, 1, text);
  if (reason) assert.match(r.rejected[0].reason, reason, text);
}

test('reads @names and profile links in the forms people paste', () => {
  for (const text of ['@nasa', '@NASA', '@nasa,', '(@nasa)', '“@nasa”', '*@nasa*', '1. @nasa', '1.@nasa', '- @nasa', 'IG:@nasa', 'NASA(@nasa)',
    '\u2068@nasa\u2069', 'https://www.instagram.com/nasa/', 'instagram.com/nasa', '(instagram.com/nasa)', '<https://instagram.com/nasa>',
    'http://m.instagram.com/nasa?igsh=abc%3D%3D&utm_source=qr', 'HTTPS://WWW.INSTAGRAM.COM/NASA/', 'https://www.instagram.com/stories/nasa/123/',
    'https://instagram.com/_u/nasa', 'https://www.instagram.com/nasa/reel/C0de/', 'https://www.instagram.com/nasa/tagged/', 'NASA (@nasa)',
    '[National Aeronautics](https://www.instagram.com/nasa/)', 'check out https://instagram.com/nasa.', '@nasa\nhttps://instagram.com/NASA/\n@nasa']) {
    assert.deepEqual(handles(text), ['nasa'], text);
    assert.deepEqual(parse(text).rejected, [], text);
  }
  assert.deepEqual(handles('@_a.b_9'), ['_a.b_9']);
});

test('refuses links that only look like Instagram', () => {
  for (const text of ['https://evil.com/instagram.com/nasa', 'https://instagram.com.evil.com/nasa', 'https://instagram.com@evil.com/nasa',
    'https://instagrarn.com/nasa', 'https://\u0456nstagram.com/nasa', 'https://www.threads.net/@nasa', 'evil-instagram.com/nasa',
    'https://evil.com/?u=(@nasa)']) refused(text, /not an Instagram link/);
  ['https://instagram.com\\@evil.com/nasa', 'javascript:alert(1)//instagram.com/nasa', '@nasa/../../accounts/login'].forEach(t => refused(t));
});

test('refuses links to posts, pages and invitations', () => {
  for (const text of ['https://www.instagram.com/p/C0de/', 'https://www.instagram.com/reel/C0de/', 'https://www.instagram.com/explore/tags/space/',
    'https://www.instagram.com/stories/highlights/123/', 'https://www.instagram.com/s/aGlnaGxpZ2h0OjE?story_media_id=1',
    'https://www.instagram.com/invites/contact/?i=abc', 'https://www.instagram.com/popular/space-photos/']) refused(text, /post or page/);
  ['https://www.instagram.com/', 'instagram.com', '@explore'].forEach(t => refused(t));
});

test('refuses impossible, cut-off and look-alike usernames, and says why', () => {
  ['@a..b', '@.nasa', '@' + 'a'.repeat(31), '@na-sa', '@"><img/src=x>', 'someone@example.com', '#nasa'].forEach(t => refused(t, /not a valid/));
  ['@n\u0430sa', '@\u212Aing'].forEach(t => refused(t, /look-alike/));
  ['@natgeotra...', '@natgeotra…', 'https://www.instagram.com/natgeotra…'].forEach(t => refused(t, /cut off/));
  refused('1.nasa', /number and a period/);
  refused('please follow nasa', /more than one word/);
  assert.ok(isHandle('a'.repeat(30)));
});

test('words without an @ are only ever asked about', () => {
  assert.deepEqual(parse('nasa').unsure, [{ input: 'nasa', handle: 'nasa', reason: 'no @' }]);
  assert.deepEqual(asked('nasa, natgeo\nspacex'), ['nasa', 'natgeo', 'spacex']);
  assert.deepEqual(asked('Hi, please follow nasa'), ['hi']);
  assert.deepEqual(asked('Space:\nnasa\n2. spacex'), ['nasa', 'spacex']);
  assert.deepEqual(parse('NASA\nVerified\nnasa').unsure.map(u => u.input), ['nasa', 'Verified'], 'the lowercase spelling counts');
  assert.deepEqual(parse('username,followers\nnasa,98').unsure.map(u => u.handle + ': ' + u.reason),
    ['username: an everyday word', 'followers: an everyday word', 'nasa: no @', '98: no letters'], 'a table with headings');
  assert.deepEqual(parse('1\tnasa\t98').unsure.map(u => u.handle + ': ' + u.reason), ['1: no letters', 'nasa: no @', '98: no letters'], 'a copied table');
});

test('names listed with another app are asked about', () => {
  for (const text of ['TikTok: @nasatok', '@nasatok (TikTok)', 'NASA | TikTok | @nasatok', 'TikTok:\n@nasatok', 'TikTok\n\nSpace:\n@nasatok',
    'Name,TikTok,Instagram\nNASA,@nasatok', 'X - @nasatok', 'YT:@nasatok']) {
    const { input, reason } = parse(text).unsure.find(u => u.handle === 'nasatok') ?? {};
    assert.equal(input, '@nasatok', text);
    assert.equal(reason, 'listed with another app', text);
    assert.deepEqual(handles(text), [], text);
  }
  for (const text of ['TikTok: @nasatok, Instagram: @nasa', 'TikTok:\n@nasatok\nInstagram:\n@nasa', '@nasatok (TikTok), @nasa (IG)']) {
    assert.deepEqual([handles(text), parse(text).unsure.map(u => u.handle)], [['nasa'], ['nasatok']], text);
  }
  assert.deepEqual(handles('TikTok:\nhttps://instagram.com/nasa'), ['nasa'], 'a link says for itself which app it is');
  assert.deepEqual(handles('Name,Instagram\nSpaceX,@spacex'), ['spacex']);
  assert.deepEqual(handles('TikTok\n@nasatok\nInstagram: @nasa\n@esa'), ['nasa', 'esa'], 'a line for Instagram ends the heading above');
  for (const app of ['TT', 'TG', 'Snap', 'Tik-Tok', 'tiktok.com']) assert.deepEqual(handles(app + ': @nasatok'), [], app);
  assert.deepEqual(parse('TikTok:\nnasatok\nInstagram:\nnasa').unsure.map(u => u.handle + ': ' + u.reason), ['nasatok: listed with another app', 'nasa: no @'], 'without an @ too');
});

test('an app’s name on its own is a heading, unless it has an @', () => {
  for (const text of ['tiktok', 'TikTok:', 'x', 'Instagram', 'IG', 'youtube.com']) {
    assert.deepEqual(parse(text), { handles: [], unsure: [], ignored: [text], rejected: [] });
    assert.equal(without(text + '\n@tiktok @x @instagram', ['tiktok']).split('\n')[0], text);
  }
  assert.deepEqual(handles('@threads @x'), ['threads', 'x']);
  assert.deepEqual(asked('x.wing\ntiktok_fan'), ['x.wing', 'tiktok_fan']);
});

test('accounts for every word in a mixed list', () => {
  assert.deepEqual(parse('Hi, these are good\nSpace:\n@nasa — rockets\nSmith, John (@john.smith)\n@ \n…\nna-sa\nnatgeo'), {
    handles: ['nasa', 'john.smith'],
    unsure: [{ input: 'Hi', handle: 'hi', reason: 'no @' }, { input: 'natgeo', handle: 'natgeo', reason: 'no @' }],
    ignored: ['these are good', 'Space:', 'rockets', 'Smith', 'John'],
    rejected: [{ input: 'na-sa', reason: 'not a valid Instagram username' }]
  });
});

test('takes out accounts and leaves the rest of the text', () => {
  assert.equal(without('1. @nasa\n2. @natgeo; spacex 🚀', ['nasa']), '2. @natgeo; spacex 🚀');
  assert.equal(without('@natgeo\nnatgeo travel\nnatgeo wild, natgeo', ['natgeo']), 'natgeo travel\nnatgeo wild');
  assert.equal(without('NASA (@nasa)\nhttps://instagram.com/nasa?x=1\nFollow these: @nasa and @esa', ['nasa']), 'NASA\nFollow these: and @esa');
  assert.equal(without('@nasa\nna-sa\n@nasa.jpl', ['nasa']), 'na-sa\n@nasa.jpl');
  assert.equal(without('@nasa', ['nasa']), '');
  assert.equal(without('1. @nasa\n2. @natgeo\n3. @esa', ['nasa', 'esa']), '2. @natgeo');
  assert.equal(without(' @nasa ', []), '@nasa');
});

test('whatever is pasted, only names that were added or confirmed ever leave it', () => {
  let seed = 7;
  const random = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, Math.floor(seed / 0x7fffffff * n)), pick = all => all[random(all.length)];
  const words = ['@nasa', 'nasa', 'NASA', '(@nasa)', '@natgeo', 'natgeo', 'https://instagram.com/esa/', 'esa', '@esa', 'IG:@isro', '@tiktok', '@x', 'x.wing', 'tiktok.nasa',
    'TikTok', 'tiktok', 'TikTok:', 'tiktok.com', 'X', 'yt', 'Instagram', 'Instagram:', 'IG', 'follow', 'Follow', 'and', '98', '1.', '-', '…', 'na-sa', '@na-sa', 'https://x.com/nasa'];
  const wordsOf = text => (text.match(/@?[\w./:-]*\w/g) ?? []).filter(w => w !== '1');   // without brackets, dashes and list numbers
  for (let i = 0; i < 20000; i++) {
    let text = '';
    for (let n = 1 + random(9); n; n--) text += pick(words) + pick([' ', ' ', ', ', '\n', '\n', '\n\n', '\t', ' | ']);
    const first = parse(text), said = JSON.stringify(text);
    const confirmed = first.unsure.filter(() => random(3) === 0).map(u => u.handle), gone = [...first.handles, ...confirmed];
    const left = random(2) ? without(text, gone) : gone.reduce((rest, h) => without(rest, [h]), text);
    // Adding again without a yes adds nothing.
    assert.deepEqual(parse(left).handles, [], said);
    // Every word that is gone named one of those accounts. Everything else is still there.
    const rest = wordsOf(left), lost = wordsOf(text).filter(w => { const at = rest.indexOf(w); if (at >= 0) rest.splice(at, 1); return at < 0; });
    assert.deepEqual(rest, [], said);
    for (const w of lost) assert.ok(without(w, gone) === '', `${w} is gone from ${said}`);
  }
});

test('builds links only from checked usernames', () => {
  assert.equal(profileUrl('nasa'), 'https://www.instagram.com/nasa/');
  for (const bad of ['NASA', '../x', 'p', '', null, 'a b', 'constructor()']) assert.throws(() => profileUrl(bad), TypeError);
});

test('the command reads standard input, from any folder', () => {
  const run = input => JSON.parse(execFileSync(process.execPath, [path.join(__dirname, '../scripts/check-handles.js')], { input, cwd: '/' }));
  assert.deepEqual(run('https://www.instagram.com/nasa?igsh=a&utm_source=qr\n@natgeo').handles, ['nasa', 'natgeo']);
});
