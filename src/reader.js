// Reader view: runs inside the page. Calling it once opens a clean, dark
// reading overlay built from the page's main article text; calling it again
// (or pressing Esc / the Close button) removes it. Nothing is copied from the
// page except plain text, list items and image addresses, so the overlay can't
// carry over the page's scripts, trackers or styling.
const READER_SCRIPT = `(() => {
  const ID = '__omcomium_reader__';
  const old = document.getElementById(ID);
  if (old) { old.remove(); document.documentElement.style.overflow = old.dataset.prev || ''; return 'closed'; }

  const toast = (msg) => {
    const t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483647;background:#161a2c;color:#eef1fa;font:14px/1.4 system-ui,sans-serif;padding:11px 18px;border-radius:999px;border:1px solid rgba(255,255,255,.14);box-shadow:0 10px 30px rgba(0,0,0,.5)';
    document.documentElement.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  };

  const textLen = (el) => (el.innerText || '').trim().length;
  // 1) Prefer an explicit article container.
  let best = null, bestLen = 0;
  for (const el of document.querySelectorAll('article, [role="article"], main, [role="main"], .post-content, .entry-content, .article-body, #article')) {
    const n = [...el.querySelectorAll('p')].reduce((s, p) => s + textLen(p), 0);
    if (n > bestLen) { best = el; bestLen = n; }
  }
  // 2) Otherwise, the element that directly holds the most paragraph text.
  const groups = new Map();
  for (const p of document.querySelectorAll('p')) {
    const n = textLen(p);
    if (n < 40) continue;
    groups.set(p.parentElement, (groups.get(p.parentElement) || 0) + n);
  }
  let groupBest = null, groupLen = 0;
  for (const [el, n] of groups) if (n > groupLen) { groupBest = el; groupLen = n; }
  if (!best || groupLen > bestLen * 1.25) { best = groupBest; bestLen = groupLen; }
  if (!best || bestLen < 200) { toast("Reader view isn't available for this page"); return 'unavailable'; }

  const skip = 'nav, aside, footer, form, script, style, noscript, iframe, button, [role="navigation"], [aria-hidden="true"]';
  const taken = [];
  const body = document.createElement('div');
  let words = 0;
  for (const el of best.querySelectorAll('h1, h2, h3, h4, p, ul, ol, blockquote, pre, img')) {
    if (el.closest(skip)) continue;
    if (taken.some((t) => t.contains(el))) continue;
    let out = null;
    const tag = el.tagName.toLowerCase();
    if (tag === 'img') {
      const src = el.currentSrc || el.src;
      if (!/^https?:/i.test(src || '') || (el.naturalWidth && el.naturalWidth < 240)) continue;
      out = document.createElement('img'); out.src = src; out.alt = el.alt || '';
    } else if (tag === 'ul' || tag === 'ol') {
      out = document.createElement(tag);
      for (const li of el.querySelectorAll(':scope > li')) { const x = document.createElement('li'); x.textContent = li.innerText.trim(); out.appendChild(x); }
      if (!out.children.length) continue;
    } else {
      const text = (el.innerText || '').trim();
      if (!text || (tag === 'p' && text.length < 2)) continue;
      out = document.createElement(tag); out.textContent = text; words += text.split(/\\s+/).length;
    }
    taken.push(el); body.appendChild(out);
  }

  const heading = best.querySelector('h1') || document.querySelector('h1');
  const title = (heading && heading.innerText.trim()) || document.title;
  const host = location.hostname.replace(/^www\\./, '');

  const root = document.createElement('div');
  root.id = ID;
  root.dataset.prev = document.documentElement.style.overflow || '';
  const css = document.createElement('style');
  css.textContent = '#' + ID + '{position:fixed;inset:0;z-index:2147483647;overflow:auto;background:radial-gradient(60% 40% at 15% 0%,rgba(64,120,255,.22),transparent 70%),radial-gradient(50% 40% at 90% 5%,rgba(138,92,255,.18),transparent 70%),#0c0f1c;color:#dfe3f1;font-family:Georgia,"Times New Roman",serif}'
    + '#' + ID + ' .rd-bar{position:sticky;top:0;display:flex;justify-content:space-between;align-items:center;padding:14px 22px;background:rgba(12,15,28,.78);backdrop-filter:blur(16px);border-bottom:1px solid rgba(255,255,255,.08);font:13px system-ui,sans-serif;color:#8e96ad}'
    + '#' + ID + ' .rd-close{all:unset;cursor:pointer;color:#eef1fa;padding:7px 14px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06)}'
    + '#' + ID + ' .rd-close:hover{background:rgba(255,255,255,.13)}'
    + '#' + ID + ' article{max-width:680px;margin:0 auto;padding:48px 24px 120px;font-size:20px;line-height:1.75}'
    + '#' + ID + ' h1{font-size:2.1em;line-height:1.15;letter-spacing:-.02em;color:#fff;margin:0 0 .3em}'
    + '#' + ID + ' .rd-meta{font:14px system-ui,sans-serif;color:#8e96ad;margin-bottom:2.2em}'
    + '#' + ID + ' h2,#' + ID + ' h3,#' + ID + ' h4{color:#fff;line-height:1.25;margin:1.8em 0 .5em;font-family:system-ui,sans-serif}'
    + '#' + ID + ' p{margin:0 0 1.2em}#' + ID + ' ul,#' + ID + ' ol{margin:0 0 1.2em;padding-left:1.4em}#' + ID + ' li{margin-bottom:.4em}'
    + '#' + ID + ' blockquote{margin:1.4em 0;padding:.1em 1.2em;border-left:3px solid #6fa8ff;color:#b9c0d6;font-style:italic}'
    + '#' + ID + ' pre{overflow:auto;background:rgba(255,255,255,.06);padding:14px 16px;border-radius:12px;font:14px/1.55 Consolas,monospace}'
    + '#' + ID + ' img{max-width:100%;height:auto;border-radius:12px;margin:.6em 0 1.2em;display:block}';
  const bar = document.createElement('div'); bar.className = 'rd-bar';
  const label = document.createElement('span'); label.textContent = 'Reader view · ' + host;
  const close = document.createElement('button'); close.className = 'rd-close'; close.textContent = 'Close reader';
  bar.append(label, close);
  const article = document.createElement('article');
  const h = document.createElement('h1'); h.textContent = title;
  const meta = document.createElement('div'); meta.className = 'rd-meta'; meta.textContent = Math.max(1, Math.round(words / 220)) + ' min read';
  article.append(h, meta, body);
  root.append(css, bar, article);

  const closeReader = () => { root.remove(); document.documentElement.style.overflow = root.dataset.prev; document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); closeReader(); } };
  close.onclick = closeReader;
  document.addEventListener('keydown', onKey, true);
  document.documentElement.style.overflow = 'hidden';
  document.documentElement.appendChild(root);
  return 'opened';
})()`;

module.exports = { READER_SCRIPT };
