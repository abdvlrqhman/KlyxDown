// KlyxDown browser extension: catches downloads and hands them to the app through the
// native messaging host (crates/bridge). Works in Chrome, Edge, Brave, Opera, Vivaldi and Firefox.

const HOST = 'net.spacie.klyxdown';
const DEFAULTS = { enabled: true, minSizeMb: 0 };

// Set by content.js when the user Alt+clicks a link: let the browser handle that one.
let bypassUntil = 0;

const settings = () => chrome.storage.local.get(DEFAULTS);

async function send(message) {
  try {
    return await chrome.runtime.sendNativeMessage(HOST, message);
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) };
  }
}

function browserName() {
  const ua = navigator.userAgent;
  if (ua.includes('Firefox/')) return 'Firefox';
  if (ua.includes('Edg/')) return 'Edge';
  if (ua.includes('OPR/')) return 'Opera';
  if (ua.includes('Vivaldi')) return 'Vivaldi';
  if (navigator.brave) return 'Brave';
  return 'Chrome';
}

// Only the cookies of the download's own site, only when handing it over.
async function cookieHeader(url) {
  try {
    const list = await chrome.cookies.getAll({ url });
    return list.map((c) => `${c.name}=${c.value}`).join('; ') || null;
  } catch {
    return null;
  }
}

// Opening an image in a new tab is viewing it, even when the server sends it as a download.
// Images stay with the browser (like IDM's default file types); "Download with KlyxDown" still works.
const IMAGE = /\.(jpe?g|png|gif|webp|avif|svg|bmp|ico|heic|jfif)$/i;
function isImage(item, url) {
  if (item.mime?.startsWith('image/')) return true;
  try {
    return IMAGE.test(baseName(item.filename) ?? '') || IMAGE.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

function baseName(path) {
  return path ? path.split(/[\\/]/).pop() || null : null;
}

function report(reply) {
  if (reply?.ok || reply?.declined) {
    chrome.action.setBadgeText({ text: '' });
    chrome.action.setTitle({ title: 'KlyxDown' });
  } else {
    chrome.action.setBadgeBackgroundColor({ color: '#F2A28E' });
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setTitle({ title: `KlyxDown is not reachable: ${reply?.error ?? 'unknown error'}` });
  }
  return reply;
}

// Should KlyxDown take this download? Images, Alt+clicks and small files stay with the browser.
async function wanted(item, url) {
  if (!/^https?:/i.test(url) || Date.now() < bypassUntil || isImage(item, url)) return false;
  const { enabled, minSizeMb } = await settings();
  return enabled && !(minSizeMb > 0 && item.totalBytes > 0 && item.totalBytes < minSizeMb * 1e6);
}

// Offers the download to the app, holding the browser's copy (paused, so it doesn't use the
// connection meanwhile) until the app answers. True when the app took it; the browser's copy
// is then cancelled and erased. Otherwise (app missing, or the user said no) it resumes.
async function handOver(item, url) {
  await chrome.downloads.pause(item.id).catch(() => {});
  const reply = report(
    await send({
      type: 'download',
      url,
      filename: baseName(item.filename),
      size: item.totalBytes > 0 ? item.totalBytes : null,
      referrer: item.referrer || null,
      cookies: await cookieHeader(url),
      userAgent: navigator.userAgent,
      browser: browserName(),
    }),
  );
  if (reply.ok) {
    await chrome.downloads.cancel(item.id).catch(() => {});
    await chrome.downloads.erase({ id: item.id }).catch(() => {});
    return true;
  }
  await chrome.downloads.resume(item.id).catch(() => {});
  return false;
}

// Chromium shows a download (its bubble, the download bar, a Save As dialog) only once its
// file name is settled. Settling it late, after the app has answered, means a download
// KlyxDown takes never appears in the browser at all. Firefox has no such hook.
// When the browser starts it reloads its download history (and retries unfinished ones),
// which can fire these events again: only take downloads that just started.
const fresh = (item) => item.state === 'in_progress' && Date.now() - Date.parse(item.startTime) < 30_000;
// Ids one of the two listeners below has taken on, so a download is offered once.
const handling = new Set();
chrome.downloads?.onDeterminingFilename?.addListener((item, suggest) => {
  if (handling.has(item.id) || !fresh(item)) return void suggest();
  handling.add(item.id);
  const url = item.finalUrl || item.url;
  (async () => {
    const taken = (await wanted(item, url)) && (await handOver(item, url));
    if (!taken) suggest();
  })().catch(() => suggest());
  return true; // suggest() comes later
});

// Firefox, and Chromium when something else settles the name (automation does): take
// downloads as they start. Safari has no downloads API at all; there, links reach KlyxDown
// through the menus only.
chrome.downloads?.onCreated.addListener(async (item) => {
  const url = item.finalUrl || item.url;
  if (!fresh(item)) return;
  // Chromium asks for the name right after this event; give the hook above its turn.
  if (chrome.downloads.onDeterminingFilename) await new Promise((r) => setTimeout(r, 1000));
  if (handling.has(item.id)) return;
  handling.add(item.id);
  if (!(await wanted(item, url))) return;
  const [current] = await chrome.downloads.search({ id: item.id });
  if (current?.state !== 'complete') await handOver(item, url);
});

// Video and audio a page plays: whole files and HLS/DASH playlists, not the pieces of a
// stream. Kept per tab in session storage (the service worker may restart); the toolbar
// badge shows the count and the popup lists them.
const MEDIA_TYPE = /^(video\/|audio\/)/i;
const STREAM = /(\.(m3u8|mpd)([?#]|$))|mpegurl|dash\+xml/i;
const PIECE = /\.(ts|m4s|aac|vtt|webvtt|key|init)([?#]|$)|[?&](range|bytestart|sq)=/i;
const MIN_FILE = 300 * 1024;
const header = (list, name) => list?.find((h) => h.name.toLowerCase() === name)?.value;

async function remember(tabId, item) {
  const key = `media:${tabId}`;
  const { [key]: list = [] } = await chrome.storage.session.get(key);
  if (list.some((m) => m.url === item.url)) return;
  const next = [...list, item].slice(-30);
  await chrome.storage.session.set({ [key]: next });
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#8DBAF2' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: String(next.length) }).catch(() => {});
}

function forget(tabId) {
  chrome.storage.session.remove(`media:${tabId}`);
  chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
}

chrome.webRequest?.onHeadersReceived.addListener(
  (d) => {
    if (d.tabId < 0 || !/^https?:/i.test(d.url) || d.statusCode >= 400) return;
    const type = (header(d.responseHeaders, 'content-type') ?? '').split(';')[0].trim();
    const stream = STREAM.test(d.url) || STREAM.test(type);
    if (!stream && (!MEDIA_TYPE.test(type) || PIECE.test(d.url))) return;
    // Players fetch files in ranges; the full size is after the slash of Content-Range.
    const total = Number(header(d.responseHeaders, 'content-range')?.split('/')[1] ?? header(d.responseHeaders, 'content-length') ?? 0);
    if (!stream && total > 0 && total < MIN_FILE) return;
    remember(d.tabId, { url: d.url, kind: stream ? 'stream' : type.startsWith('audio') ? 'audio' : 'video', size: total || null });
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other'] },
  ['responseHeaders'],
);
chrome.tabs.onUpdated.addListener((tabId, change) => change.url && forget(tabId));
chrome.tabs.onRemoved.addListener(forget);

// The post of the video right-clicked (clicked) or most in view, from content.js.
async function videoPage(tab, frameId, clicked) {
  try {
    return (await chrome.tabs.sendMessage(tab.id, { type: 'video-page', clicked }, { frameId: frameId ?? 0 }))?.page ?? null;
  } catch {
    return null;
  }
}

/**
 * The page's video goes to KlyxDown, which finds the best quality with yt-dlp. On feeds the
 * video's own post is sent rather than the feed (yt-dlp can't read a feed).
 */
async function sendMedia(tab, file, frameId, clicked = false) {
  const page = (!file && tab?.id && (await videoPage(tab, frameId, clicked))) || tab?.url;
  if (!page || !/^https?:/i.test(page)) return { ok: false, error: 'Not a web page.' };
  return report(
    await send({
      type: 'media',
      page,
      url: file ?? null,
      title: tab.title ?? null,
      referrer: tab.url,
      cookies: await cookieHeader(page),
      userAgent: navigator.userAgent,
      browser: browserName(),
    }),
  );
}

// Keep in step with FEED in content.js.
const FEEDS = ['instagram.com', 'facebook.com', 'tiktok.com', 'x.com', 'twitter.com', 'threads.net', 'threads.com'].map((d) => `*://*.${d}/*`);

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'kd-link', title: 'Download with KlyxDown', contexts: ['link'] });
    chrome.contextMenus.create({ id: 'kd-media', title: 'Download with KlyxDown', contexts: ['video', 'audio', 'image'] });
    chrome.contextMenus.create({ id: 'kd-selection', title: 'Download selected links with KlyxDown', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'kd-page', title: 'Download all links with KlyxDown', contexts: ['page'] });
    // Feeds cover their videos with clickable layers, so the browser sees a page, not a video.
    chrome.contextMenus.create({ id: 'kd-video', title: 'Download this video with KlyxDown', contexts: ['page'], documentUrlPatterns: FEEDS });
  });
});

// Runs inside the page: every link (or only the selected ones) plus media sources.
function collectLinks(selectionOnly) {
  const anchors = [...document.querySelectorAll('a[href]')];
  const sel = getSelection();
  const picked = selectionOnly && sel && sel.rangeCount ? anchors.filter((a) => sel.containsNode(a, true)) : anchors;
  const media = selectionOnly ? [] : [...document.querySelectorAll('video[src], audio[src], source[src]')].map((e) => e.src);
  return [...new Set([...picked.map((a) => a.href), ...media])].filter((u) => /^https?:/i.test(u));
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const referrer = info.pageUrl || tab?.url || null;
  if (info.menuItemId === 'kd-video' || (info.menuItemId === 'kd-media' && info.mediaType !== 'image' && !/^https?:/i.test(info.srcUrl ?? ''))) {
    // Streaming players (blob: sources) are fetched from the page with yt-dlp.
    await sendMedia(tab, null, info.frameId, true);
    return;
  }
  if (info.menuItemId === 'kd-link' || info.menuItemId === 'kd-media') {
    const url = info.linkUrl || info.srcUrl;
    if (!url || !/^https?:/i.test(url)) return;
    report(await send({ type: 'download', url, referrer, cookies: await cookieHeader(url), userAgent: navigator.userAgent, browser: browserName() }));
    return;
  }
  if (!tab?.id) return;
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id, frameIds: [info.frameId ?? 0] },
    func: collectLinks,
    args: [info.menuItemId === 'kd-selection'],
  });
  // No cookies here: the links can point at other sites, which must not get this site's cookies.
  report(await send({ type: 'links', urls: result?.result ?? [], title: tab.title ?? null, referrer, userAgent: navigator.userAgent, browser: browserName() }));
});

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (msg?.type === 'bypass') {
    bypassUntil = Date.now() + 4000;
    return false;
  }
  if (msg?.type === 'media') {
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => sendMedia(tab, msg.url).then(respond));
    return true;
  }
  if (msg?.type === 'found') {
    chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
      const key = `media:${tab?.id}`;
      const { [key]: list = [] } = await chrome.storage.session.get(key);
      respond({ list, page: tab?.url ?? null });
    });
    return true;
  }
  if (msg?.type === 'ping' || msg?.type === 'show') {
    send({ type: msg.type }).then((reply) => respond(report(reply)));
    return true; // respond asynchronously
  }
  return false;
});
