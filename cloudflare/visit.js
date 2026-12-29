// On every page of the Cloudflare copy (build.mjs adds it).
//
// The domain also answers on plain http, but a browser gives such a page no radio
// and no precise timer, so it moves to the secure address. Otherwise it tells the
// server the page was opened: the pages are plain files here, so nothing there sees
// a visit by itself. It sends the page's name and nothing else; what is kept is
// described on the front page.
if (!isSecureContext) location.protocol = 'https:';
else {
  const page = document.currentScript.dataset.page;
  const send = () => navigator.sendBeacon?.('/api/visit', new Blob([JSON.stringify({ page })], { type: 'application/json' }));
  // A browser may load a page before anyone has asked for it.
  if (document.prerendering) document.addEventListener('prerenderingchange', send, { once: true });
  else send();
}
