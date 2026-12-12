// Alt+click on a link lets the browser download it itself; KlyxDown stays out of the way.
addEventListener(
  'click',
  (e) => {
    if (e.altKey && e.target instanceof Element && e.target.closest('a[href]')) {
      chrome.runtime.sendMessage({ type: 'bypass' }).catch(() => {});
    }
  },
  true,
);

// On feeds (Instagram, X, Facebook, TikTok) the page address is the feed, not the video, and
// yt-dlp needs the video's own post. That link sits in the post around the video.
const FEED = /(^|\.)(instagram|facebook|tiktok|x|twitter|threads)\.(com|net)$/;
const POST = /\/(?:p|reels?|tv|status|videos?|shorts)\/[\w-]+|\/watch\/?\?v=/;
const isPost = (href) => {
  try {
    const u = new URL(href, location.href);
    return /^https?:$/.test(u.protocol) && POST.test(u.pathname + u.search);
  } catch {
    return false;
  }
};
function postOf(video) {
  if (isPost(location.href)) return location.href;
  for (let el = video.parentElement; el && el !== document.body; el = el.parentElement) {
    const link = [...el.querySelectorAll('a[href]')].find((a) => isPost(a.href));
    if (link) return link.href;
  }
  return null;
}

// Sites lay clickable covers over their players, so the video is found under the pointer.
let rightClicked = null;
addEventListener(
  'contextmenu',
  (e) => {
    rightClicked = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el instanceof HTMLVideoElement) ?? null;
  },
  true,
);

// The video most in view, for the popup's "download the video" button.
function inView() {
  const seen = (v) => {
    const r = v.getBoundingClientRect();
    return Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
  };
  const best = [...document.querySelectorAll('video')].sort((a, b) => seen(b) - seen(a))[0];
  return best && seen(best) > 0 ? best : null;
}

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (msg?.type !== 'video-page') return false;
  // Elsewhere the page address is the right one (and a nearby link may be another video).
  if (!FEED.test(location.hostname)) return void respond({ page: null });
  const video = (msg.clicked && rightClicked) || inView();
  respond({ page: video ? postOf(video) : null });
  return false;
});
