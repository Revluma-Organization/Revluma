/*
 * "Revluma has moved" notice.
 *
 * revluma.vercel.app permanently redirects to getrevluma.com and adds
 * ?moved=1 (see vercel.json). This script removes that marker from the
 * address bar straight away, so it never ends up in bookmarks or shared
 * links, and shows a short, dismissible notice.
 *
 * If the page navigates away before the visitor has seen the notice (for
 * example the dashboard sending a signed-out visitor to the sign-in page),
 * a session flag carries it over to the next page.
 */
(function () {
  'use strict';

  var FLAG = 'rv-domain-moved';
  var MIN_VISIBLE_MS = 4000;
  var AUTO_HIDE_MS = 12000;

  function storage() {
    try { return window.sessionStorage; } catch (_) { return null; }
  }

  function takeMarker() {
    var params;
    try { params = new URLSearchParams(window.location.search); } catch (_) { return false; }
    if (params.get('moved') !== '1') return false;
    params.delete('moved');
    var query = params.toString();
    var clean = window.location.pathname + (query ? '?' + query : '') + window.location.hash;
    try { window.history.replaceState(window.history.state, '', clean); } catch (_) {}
    return true;
  }

  var store = storage();
  var arrived = takeMarker();
  if (arrived && store) { try { store.setItem(FLAG, 'pending'); } catch (_) {} }
  var pending = arrived || (store && store.getItem(FLAG) === 'pending');
  if (!pending) return;

  function markSeen() {
    if (store) { try { store.setItem(FLAG, 'seen'); } catch (_) {} }
  }

  function show() {
    if (document.getElementById('rv-domain-moved')) return;

    var box = document.createElement('div');
    box.id = 'rv-domain-moved';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    box.style.cssText = [
      'position:fixed', 'left:50%', 'bottom:24px', 'transform:translateX(-50%)',
      'z-index:2147483647', 'box-sizing:border-box', 'width:max-content', 'max-width:calc(100vw - 32px)',
      'display:flex', 'align-items:flex-start', 'gap:12px', 'padding:14px 14px 14px 18px',
      'border-radius:14px', 'background:#111018', 'color:#f5f4fa',
      'border:1px solid rgba(255,255,255,0.12)', 'box-shadow:0 12px 40px rgba(0,0,0,0.35)',
      'font:400 14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
      'opacity:0', 'transition:opacity .25s ease'
    ].join(';');

    var text = document.createElement('div');
    var title = document.createElement('strong');
    title.textContent = 'Revluma has a new address: getrevluma.com';
    title.style.cssText = 'display:block;font-weight:600;margin-bottom:2px';
    var body = document.createElement('span');
    body.textContent = 'You were redirected from revluma.vercel.app. Please update your bookmarks. If you were signed in, you may need to sign in again.';
    body.style.cssText = 'color:#c9c6d6';
    text.appendChild(title);
    text.appendChild(body);

    var close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss');
    close.textContent = '\u00d7';
    close.style.cssText = [
      'flex:none', 'width:28px', 'height:28px', 'border:0', 'border-radius:8px',
      'background:rgba(255,255,255,0.08)', 'color:inherit', 'font:500 18px/28px system-ui,sans-serif',
      'cursor:pointer', 'padding:0'
    ].join(';');

    function hide() {
      markSeen();
      box.style.opacity = '0';
      window.setTimeout(function () { if (box.parentNode) box.parentNode.removeChild(box); }, 300);
    }
    close.addEventListener('click', hide);

    box.appendChild(text);
    box.appendChild(close);
    document.body.appendChild(box);
    window.requestAnimationFrame(function () { box.style.opacity = '1'; });

    window.setTimeout(markSeen, MIN_VISIBLE_MS);
    window.setTimeout(hide, AUTO_HIDE_MS);
  }

  if (document.body) show();
  else document.addEventListener('DOMContentLoaded', show);
})();
