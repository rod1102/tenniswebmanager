/*
 * Service worker de la web app Tennis Web Manager (www.tenniswebmanager.com/appli/).
 *
 * Généré par scripts/construire-web.mjs : __VERSION__, __BASE__ et __FICHIERS__ sont
 * remplacés à la construction. Ne pas modifier dans dist-web/, mais dans web/sw.js.
 *
 *  - L'appli (HTML, JS, polices, images de l'appli) est mise en cache à l'installation :
 *    elle s'ouvre même sans réseau.
 *  - Les données du site (GET /api/...) : réseau d'abord ; la dernière réponse reçue est
 *    gardée et resservie hors connexion (en-tête X-TWM-Hors-Connexion = date de la réponse).
 *  - Les écritures (POST...) ne sont jamais mises en cache : hors connexion, l'appli
 *    affiche « Impossible de joindre le site ».
 *  - Photos et images du site : servies depuis le cache, rafraîchies en arrière-plan.
 *  - Nouvelle version : elle attend que l'appli la demande (bandeau « Redémarrer »),
 *    pour ne jamais mélanger deux versions dans une page ouverte.
 */
const VERSION = "4b898ca75ed7";
const BASE = "/appli"; // ex. "/appli"
const ICONE = "/appli/icone-192.png?v=92f465f3"; // icône des notifications (adresse versionnée)
const FICHIERS = ["/","/_expo/static/js/web/[id]-412493d1d2f000170e15cab46df8545d.js","/_expo/static/js/web/[id]-6421acbfa21dbd50f732136b697c040b.js","/_expo/static/js/web/[id]-9c95bd6574d6d92443dd407c4e1a2fa8.js","/_expo/static/js/web/[id]-ea01acc3e2ec269abe7f6b9ef459640d.js","/_expo/static/js/web/[id]-eadc93c74930e62bc11a257474e8e159.js","/_expo/static/js/web/[nation]-c330fff78c54c0a337d8953121f87df8.js","/_expo/static/js/web/__common-0ef83e34b8868ed4b1f361034d58ea0d.js","/_expo/static/js/web/__expo-metro-runtime-97703ae02682710149335928b974f18d.js","/_expo/static/js/web/_layout-1df949af10c452b35eeee3b2c80e6940.js","/_expo/static/js/web/_layout-221301f919a6fc5508098172ad49d876.js","/_expo/static/js/web/_layout-c0242d49f34060b85a3ec3d8f12f372d.js","/_expo/static/js/web/accueil-8ec580bce717e333dbd3e9b655adcab8.js","/_expo/static/js/web/admin-f3802d885c2ae17263929d7f6b77b042.js","/_expo/static/js/web/annuaire-2ec40bcfa1f384b4bcef1fa273afd7e6.js","/_expo/static/js/web/autres-4746e648a59979cf85c5b9ac532c5f51.js","/_expo/static/js/web/avent-d2f57f500b7aeed129af50ad264b680b.js","/_expo/static/js/web/capitanat-71805e8a2ccf39520aa8924ae8558412.js","/_expo/static/js/web/classements-5df2d78a6d49ff690ec02aeb66b02c61.js","/_expo/static/js/web/collection-cf5bc4b7722e94e8356fec91db5c8bca.js","/_expo/static/js/web/connexion-ced252fc89121b86e77b73f4056f35d9.js","/_expo/static/js/web/echanges-d405cdd2cf54b6fbc4f3784cfd9c1213.js","/_expo/static/js/web/entry-81a88048e0be19d28450eba5fc3f90db.js","/_expo/static/js/web/historique-64803b8dabfcd74c2a8e181a69a119a4.js","/_expo/static/js/web/index-1fb416f299b5983876f3b575f7d859bf.js","/_expo/static/js/web/index-89f46ac455bd728f9be32f4441327667.js","/_expo/static/js/web/index-a2c18cc36f751e667e4ae626accb3e7b.js","/_expo/static/js/web/inscription-e681af036f4294d0d0f66b28d7aaa12e.js","/_expo/static/js/web/joueurs-e6bf52e0b2806cb689883b34e2a242c4.js","/_expo/static/js/web/ma-semaine-6f4d613bb3e7c6d60da0bb6c640ebe11.js","/_expo/static/js/web/matchs-b4c1ed1715a18349b6d7d0fc0efad446.js","/_expo/static/js/web/menu-10527156bec3bf0b2331dee9cb605ce8.js","/_expo/static/js/web/mot-de-passe-oublie-a36c0beaf697794994de37397b5c3344.js","/_expo/static/js/web/nouveau-363530ae9e3d7256b2e9b06132bfe06e.js","/_expo/static/js/web/planification-d067a8f4973efa91586b5e3afadaf5db.js","/_expo/static/js/web/recherche-146904f43bc8391a94619861ececf4b6.js","/_expo/static/js/web/regles-9690610da0eb8956625e7cbf28f37c82.js","/_expo/static/js/web/statistiques-8e1018beefb248201037195e25f497db.js","/_expo/static/js/web/supprimer-acc74819f4441f6df067da354a8845b1.js","/_expo/static/js/web/tournois-5df4dd1be449dcca9ef41b0b516d275d.js","/apple-touch-icon.png","/assets/assets/court.3d8f3941677e2f67e0b6f0662b1fbe4f.jpg","/assets/assets/icone-joueur.25dd60fc526e211b7d2b81c6c424e527.png","/assets/assets/icone-joueuse.ec58dbc2402d2a494f26efeffe9fc3b4.png","/assets/assets/logo-twm-sombre.c70030cecb1d8c4c9a53fa38b3ab664b.png","/assets/assets/logo-twm.fd6d250b19991662e77ee008d4fa72cc.png","/assets/assets/logo-w.e29a107bd53e115ff6afa1647eb351fc.png","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_100Thin.83ffb7ba6ecb3f6d6067e2bee9fc372c.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_200ExtraLight.75106bd97506ee5f0473c9fdd73d28ef.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_300Light.a99eea6f84999d94b2bd1b66f6e1f1a3.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_400Regular.dffed51b577b72fb228707c7f3722035.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_500Medium.2356f8d58a8189f913df9e06f2c4eaaf.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_600SemiBold.fdc77ba18eada9d06067ba7e81008ba7.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_700Bold.9205955909ced085f171266d208e46b4.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_800ExtraBold.958388a6616c9a55d476bf8ece8b7b77.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_900Black.98fb79ad644d442af593f93a49157073.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/100Thin/IBMPlexSans_100Thin.41dd74511cb8defb32d0a07970d80840.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/100Thin_Italic/IBMPlexSans_100Thin_Italic.cd04f82a5136bfb98cce7b8935714db9.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/200ExtraLight/IBMPlexSans_200ExtraLight.b60f8c163f73360e2c3995f745c790f6.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/200ExtraLight_Italic/IBMPlexSans_200ExtraLight_Italic.55b78178254162c20da631bc84ef3e1c.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/300Light/IBMPlexSans_300Light.9fdb7fe1c6114fac5ce771d33f5b95dc.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/300Light_Italic/IBMPlexSans_300Light_Italic.12d332b624be9639ad6d659b5d36b563.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/400Regular/IBMPlexSans_400Regular.f7c4c8c20e7d7fc722d9b99ff968f80c.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/400Regular_Italic/IBMPlexSans_400Regular_Italic.0a3b992a801f0168dabb2bce4545aa8b.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/500Medium/IBMPlexSans_500Medium.d68c561bec0bcba82f4077af34396997.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/500Medium_Italic/IBMPlexSans_500Medium_Italic.c47d33fff6cd44f71058722e93c3e85f.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/600SemiBold/IBMPlexSans_600SemiBold.fe6e832454c49a59775ee4efb3867543.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/600SemiBold_Italic/IBMPlexSans_600SemiBold_Italic.c96c9e617e214049616bf4835264f242.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/700Bold/IBMPlexSans_700Bold.42fb882132e7b91a2d4c6e192b97308f.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/700Bold_Italic/IBMPlexSans_700Bold_Italic.1d2b38f1934c956d7a904cb700689119.ttf","/assets/node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/Fonts/Ionicons.b4eb097d35f44ed943676fd56f6bdc51.ttf","/assets/node_modules/expo-router/assets/arrow_down.017bc6ba3fc25503e5eb5e53826d48a8.png","/assets/node_modules/expo-router/assets/error.d1ea1496f9057eb392d5bbf3732a61b7.png","/assets/node_modules/expo-router/assets/file.19eeb73b9593a38f8e9f418337fc7d10.png","/assets/node_modules/expo-router/assets/forward.d8b800c443b8972542883e0b9de2bdc6.png","/assets/node_modules/expo-router/assets/pkg.ab19f4cbc543357183a20571f68380a3.png","/assets/node_modules/expo-router/assets/react-navigation/elements/back-icon-mask.0a328cd9c1afd0afe8e3b1ec5165b1b4.png","/assets/node_modules/expo-router/assets/react-navigation/elements/back-icon.35ba0eaec5a4f5ed12ca16fabeae451d.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55@2x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55@3x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55@4x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7@2x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7@3x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7@4x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/search-icon.286d67d3f74808a60a78d3ebf1a5fb57.png","/assets/node_modules/expo-router/assets/sitemap.412dd9275b6b48ad28f5e3d81bb1f626.png","/assets/node_modules/expo-router/assets/unmatched.20e71bdf79e3a97bf55fd9e164041578.png","/favicon.ico","/icone-192.png","/icone-512.png","/icone-maskable-512.png","/index.html","/manifest.webmanifest"];

const CACHE_APPLI = `twm-appli-${VERSION}`;
const CACHE_API = 'twm-api';
const CACHE_IMAGES = 'twm-images';
const MAX_IMAGES = 400;

self.addEventListener('install', (event) => {
  // cache: 'reload' : toujours le vrai fichier du site, jamais une réponse gardée par le
  // téléphone (ex. un « introuvable » reçu pendant une mise en ligne, 2026-12-19)
  event.waitUntil(caches.open(CACHE_APPLI).then((c) => c.addAll(FICHIERS.map((f) => new Request(BASE + f, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const nom of await caches.keys()) {
        if (nom.startsWith('twm-appli-') && nom !== CACHE_APPLI) await caches.delete(nom);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'activer-nouvelle-version') self.skipWaiting();
  if (event.data === 'vider-donnees') event.waitUntil(Promise.all([caches.delete(CACHE_API), caches.delete(CACHE_IMAGES)]));
});

// Notifications push envoyées par le site (2026-12-04) : affichage, puis appui = ouvrir l'écran
self.addEventListener('push', (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { texte: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(d.titre || 'Tennis Web Manager', {
      body: d.texte || '',
      icon: ICONE,
      badge: ICONE,
      tag: d.tag,
      data: { url: d.url || BASE + '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || BASE + '/';
  event.waitUntil(
    (async () => {
      const fenetres = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of fenetres) {
        if (c.url.startsWith(self.location.origin + BASE)) {
          await c.focus();
          if ('navigate' in c) await c.navigate(url).catch(() => {});
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return; // écritures : toujours le réseau
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Données du site
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname.startsWith('/api/app-mises-a-jour/')) return;
    event.respondWith(reseauPuisCache(req));
    return;
  }

  // L'appli elle-même
  if (url.pathname === BASE || url.pathname.startsWith(BASE + '/')) {
    if (req.mode === 'navigate') {
      // toutes les pages de l'appli = index.html (appli d'une seule page)
      event.respondWith(pageAppli(req));
      return;
    }
    event.respondWith(caches.match(req, { cacheName: CACHE_APPLI }).then((r) => r || fichierAppli(req)));
    return;
  }

  // Photos, drapeaux, images de la presse... du site
  if (req.destination === 'image' || /\.(png|jpe?g|gif|webp|svg)$/i.test(url.pathname)) {
    event.respondWith(imageDuSite(event, req));
  }
});

// Fichier de l'appli absent du cache : réseau ; s'il répond « introuvable », on redemande
// en contournant le cache du téléphone (qui a pu garder un 404 d'une mise en ligne)
async function fichierAppli(req) {
  const rep = await fetch(req);
  if (rep.ok) return rep;
  try {
    const frais = await fetch(req.url, { cache: 'reload', credentials: 'same-origin' });
    if (frais.ok) return frais;
  } catch {}
  return rep;
}

async function pageAppli(req) {
  try {
    const rep = await fetch(req);
    if (rep.ok) return rep;
  } catch {}
  const cache = await caches.open(CACHE_APPLI);
  return (await cache.match(BASE + '/index.html')) || (await cache.match(BASE + '/')) || Response.error();
}

async function reseauPuisCache(req) {
  const cache = await caches.open(CACHE_API);
  try {
    const rep = await fetch(req);
    if (rep.ok) {
      const copie = rep.clone();
      const corps = await copie.blob();
      const entetes = new Headers(copie.headers);
      entetes.set('X-TWM-Date', new Date().toISOString());
      await cache.put(req, new Response(corps, { status: rep.status, statusText: rep.statusText, headers: entetes }));
    }
    return rep;
  } catch (e) {
    const garde = await cache.match(req);
    if (!garde) throw e;
    const entetes = new Headers(garde.headers);
    entetes.set('X-TWM-Hors-Connexion', garde.headers.get('X-TWM-Date') || '');
    return new Response(await garde.blob(), { status: 200, headers: entetes });
  }
}

async function imageDuSite(event, req) {
  const cache = await caches.open(CACHE_IMAGES);
  const garde = await cache.match(req);
  const reseau = fetch(req)
    .then(async (rep) => {
      if (rep.ok || rep.type === 'opaque') {
        await cache.put(req, rep.clone());
        const cles = await cache.keys();
        for (const k of cles.slice(0, Math.max(0, cles.length - MAX_IMAGES))) await cache.delete(k);
      }
      return rep;
    })
    .catch(() => undefined);
  if (garde) {
    event.waitUntil(reseau);
    return garde;
  }
  return (await reseau) || Response.error();
}
