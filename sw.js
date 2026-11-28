// Forysta – þjónustuforrit (service worker). Geymir SKEL appsins (síðuna, kóðann, útlitið og táknin) í tækinu
// svo appið opnist þótt ekkert net sé. Gögn hjarðarinnar fara aldrei hér í gegn: beiðnir til annarra léna
// (Supabase) eru látnar alveg ósnertar, og data.js er aldrei geymd.
const CACHE = 'forysta-skel-v1';
const DEV = ['localhost', '127.0.0.1'].includes(self.location.hostname);   // á þróunarvél er alltaf sótt af þjóninum fyrst

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE && k.startsWith('forysta-')) await caches.delete(k);
  await self.clients.claim();
})()));

const keep = async (req, res) => {
  if (res && res.ok && res.type === 'basic') { const c = await caches.open(CACHE); await c.put(req, res.clone()); }
  return res;
};
// Netið fyrst (alltaf nýjasta útgáfa þegar samband er); geymda eintakið ef netið svarar ekki eða er of lengi að því.
async function networkFirst(req, patienceMs) {
  const nav = req.mode === 'navigate';
  const cached = await caches.match(req, { ignoreSearch: nav });
  const net = fetch(req, nav ? { cache: 'no-cache' } : undefined).then(res => keep(req, res));
  if (!cached) return net;
  net.catch(() => {});   // ef geymda eintakið er notað má netbeiðnin mistakast í friði
  const slow = patienceMs ? new Promise(resolve => setTimeout(() => resolve(cached), patienceMs)) : null;
  try { return await (slow ? Promise.race([net, slow]) : net); } catch { return cached; }
}
// Skrár með útgáfunúmeri (?v=…) breytast aldrei: geymda eintakið fyrst. Eldri útgáfur sömu skráar eru hreinsaðar.
async function cacheFirst(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await keep(req, await fetch(req));
  const c = await caches.open(CACHE), u = new URL(req.url);
  for (const k of await c.keys()) { const ku = new URL(k.url); if (ku.pathname === u.pathname && ku.search !== u.search) c.delete(k); }
  return res;
}

self.addEventListener('fetch', e => {
  const req = e.request, u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== self.location.origin) return;   // Supabase o.fl.: ekki snert
  if (/\/(sw|data)\.js$/.test(u.pathname)) return;                          // þjónustuforritið sjálft og gagnaskráin: aldrei geymd
  const versioned = u.searchParams.has('v') && !DEV;
  e.respondWith(versioned ? cacheFirst(req) : networkFirst(req, req.mode === 'navigate' ? 4000 : 0));
});

// Síðan sendir lista yfir skrárnar sem hún notar núna, svo allt sé til taks án nets strax eftir fyrstu heimsókn.
self.addEventListener('message', e => {
  const d = e.data || {};
  if (d.type !== 'cache' || !Array.isArray(d.urls)) return;
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    for (const url of d.urls) {
      try {
        if (new URL(url).origin !== self.location.origin || await c.match(url)) continue;
        const res = await fetch(url, { cache: 'no-cache' });
        if (res.ok) await c.put(url, res);
      } catch { /* næst ekki núna – reynt aftur við næstu heimsókn */ }
    }
  })());
});
