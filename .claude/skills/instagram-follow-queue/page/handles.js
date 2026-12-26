// Reads Instagram usernames out of pasted text, or says why it can't.
// Shared by index.html (browser) and scripts/check-handles.js (Node).
(function (root) {
  'use strict';

  const HOSTS = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am', 'www.instagr.am']);
  // First path parts on instagram.com that are pages, not people.
  const NOT_PEOPLE = new Set(['p', 'reel', 'reels', 'tv', 'stories', 'explore', 'accounts', 'direct', 'share',
    'about', 'legal', 'developer', 'api', 'web', 'graphql', 'challenge']);
  // What can follow a username in a link. With anything else there, the link is some other kind of page.
  const TABS = new Set(['p', 'reel', 'reels', 'tv', 'tagged', 'guide', 'channel', 'live', 'followers', 'following']);
  // Matching too much here is harmless: the person is asked about the name instead of having it added.
  const OTHER_APPS = 'tik[ -]?tok|tt|twitter|x|youtube|yt|threads|telegram|tg|snap(?:chat)?|facebook|fb|linkedin|bluesky|bsky|mastodon|discord|twitch|pinterest|reddit|whatsapp|wechat|weibo|vk|tumblr|substack|patreon|github';
  // The app's name or address as a word of its own. A username like "x.wing" or "tiktok_fan" doesn't count.
  const mention = apps => new RegExp(`(?:^|[^\\w.])(?:${apps})(?:\\.(?:com|net|app|me|tv|social))?(?!\\.?\\w)`, 'i');
  const OTHER_APP = mention(OTHER_APPS), INSTAGRAM = mention('instagram|insta|ig');
  // An entry that is only an app's name is a heading, never a username. "@threads" still means the account.
  const APP_NAME = new RegExp(`^\\W*(?:${OTHER_APPS}|instagram|insta|ig)(?:\\.(?:com|net|app|me|tv|social))?\\W*$`, 'i');
  // Zero-width and text-direction characters that come along when copying from apps.
  const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
  // 1 to 30 letters, digits, periods, underscores; no period first, last or doubled.
  const USERNAME = /^(?!.*\.\.)[A-Za-z0-9_](?:[A-Za-z0-9._]{0,28}[A-Za-z0-9_])?$/;
  // Starts with an @, or is a link: the writer meant an account.
  const MARKED = /^[<("'\[]*(?:@|https?:\/\/|(?:www\.|m\.)?instagr(?:am\.com|\.am)(?:\/|$))/i;
  // An @name or link stuck to what comes before it: "IG:@nasa", "*@nasa*", "[NASA](https://…)".
  const STUCK = /^([^@/]*[^\p{L}\p{N}_.@/])(@.+|https?:\/\/.+)$/u;
  const LIST_MARKER = /^\s*(?:\d+[.)]|[-*•–])(?:\s+|(?=@|https?:\/\/))/;

  function fromName(name) {
    if (/[^\x20-\x7E]/.test(name)) return { error: 'has characters Instagram usernames can’t contain, possibly look-alike letters' };
    if (!USERNAME.test(name)) return { error: 'not a valid Instagram username' };
    const handle = name.toLowerCase();
    if (NOT_PEOPLE.has(handle)) return { error: 'an Instagram page, not an account' };
    return { handle };
  }

  function fromLink(text) {
    let url;
    try {
      url = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text);
    } catch {
      return { error: 'not a link I can read' };
    }
    if (!HOSTS.has(url.hostname)) return { error: 'not an Instagram link' };
    const parts = url.pathname.split('/').filter(Boolean);
    const prefixed = parts[0] === '_u' || parts[0] === 'stories';
    const name = prefixed ? parts[1] : parts[0];
    if (!name) return { error: 'no username in the link' };
    if (prefixed ? name === 'highlights' : NOT_PEOPLE.has(name.toLowerCase()) || (parts[1] && !TABS.has(parts[1].toLowerCase()))) {
      return { error: 'a link to a post or page, not a profile' };
    }
    return fromName(name);
  }

  function readWord(word) {
    const text = word.replace(/^[<("'[{“‘«*~]+/, '').replace(/[>)"'\]}”’»*~]+$/, '');
    if (/(?:\.\.|…)$/.test(text)) return { error: 'looks cut off' };
    const clean = text.replace(/[>)"'\]}”’»*~,;:!?.]+$/, '');
    if (!clean.startsWith('@') && (clean.includes('/') || MARKED.test(clean))) return fromLink(clean);
    if (/^\d{1,3}\.[A-Za-z_]/.test(clean)) return { error: 'starts with a number and a period: put a space after it, or an @ in front if it’s the username' };
    return fromName(clean.replace(/^@/, ''));
  }

  // Lines, each made of the entries between its commas, tabs or bars, each made of words.
  const split = text => String(text).replace(INVISIBLE, '').split(/[\r\n]+/)
    .map(line => line.split(/[\t,;|]+/)
      .map(entry => entry.replace(LIST_MARKER, '').split(/\s+/)
        .flatMap(word => STUCK.exec(word)?.slice(1) ?? word)
        .filter(word => /[\p{L}\p{N}_]/u.test(word)))
      .filter(entry => entry.length))
    .filter(line => line.length);

  // Column headings and buttons that come along when people copy a list.
  const EVERYDAY = /^(?:usernames?|handles?|accounts?|names?|links?|follow(?:ers|ing)?|verified|messages?|posts?)$/i;

  const isName = word => MARKED.test(word);

  // handles   an @name or a profile link
  // unsure    might be a username, but a person has to say so. The reason 'no @' means nothing else speaks against it
  // ignored   headings, and words around the @names and links
  // rejected  can't be read
  function parse(text) {
    const lines = split(text), handles = new Set(), unsure = new Map(), ignored = [], rejected = [];
    const hasName = line => line.some(entry => entry.some(isName));
    const wordsOf = entry => entry.filter(word => !isName(word)).join(' ');
    // Do the words mention another app (true), only Instagram (false), or neither (undefined)?
    const otherApp = words => OTHER_APP.test(words) || (INSTAGRAM.test(words) ? false : undefined);
    const read = (input, reason) => {
      const { handle, error } = readWord(input);
      if (error) rejected.push({ input, reason: error });
      else if (!reason) handles.add(handle);
      else if (!unsure.has(handle) || input === handle) unsure.set(handle, { input, handle, reason });
    };
    const doubt = (word, other) => other ? 'listed with another app' : !/[a-z]/i.test(word) ? 'no letters' : EVERYDAY.test(word) ? 'an everyday word' : 'no @';
    const anyName = lines.some(hasName);
    let heading;   // the app that the names below belong to, if an earlier line said so

    for (const line of lines) {
      const lineApp = otherApp(line.map(wordsOf).join(', '));
      if (lineApp === false || !hasName(line)) heading = lineApp ?? heading;
      for (const entry of line) {
        const words = wordsOf(entry), other = otherApp(words) ?? lineApp ?? heading;
        for (const word of entry.filter(isName)) read(word, other && /^\W*@/.test(word) ? 'listed with another app' : '');
        if (!words) continue;
        if (hasName(line) || words.endsWith(':') || APP_NAME.test(words) || (anyName && entry.length > 1)) ignored.push(words);
        else if (entry.length === 1) read(words, doubt(words, other));
        else rejected.push({ input: words, reason: 'more than one word: put each username on its own line, or start it with @' });
      }
    }
    handles.forEach(handle => unsure.delete(handle));
    return { handles: [...handles], unsure: [...unsure.values()], ignored, rejected };
  }

  // The text without these accounts: without their @names and links, and without entries that are just a name.
  // Lines that have none of them stay exactly as they were typed.
  const without = (text, handles) => String(text).split(/[\r\n]+/).flatMap(line => {
    const entries = split(line)[0] ?? [];
    const left = entries.map(entry => entry.filter(word =>
      !((isName(word) || (entry.length === 1 && !APP_NAME.test(word))) && handles.includes(readWord(word).handle))));
    if (left.every((entry, i) => entry.length === entries[i].length)) return line;
    return left.filter(entry => entry.length).map(entry => entry.join(' ')).join(', ') || [];
  }).join('\n').trim();

  const isHandle = value => typeof value === 'string' && fromName(value).handle === value;

  function profileUrl(handle) {
    if (!isHandle(handle)) throw new TypeError('not a checked username');
    return 'https://www.instagram.com/' + handle + '/';
  }

  const Handles = { parse, without, isHandle, profileUrl };
  if (typeof module === 'object' && module.exports) module.exports = Handles;
  else root.Handles = Handles;
})(globalThis);
