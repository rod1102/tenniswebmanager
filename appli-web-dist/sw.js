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
const VERSION = "2f0ffd74ee7f";
const BASE = "/appli"; // ex. "/appli"
const ICONE = "/appli/icone-192.png?v=92f465f3"; // icône des notifications (adresse versionnée)
const FICHIERS = ["/","/_expo/static/js/web/[id]-4483aabb7b4b23ec2f565e3c58106b27.js","/_expo/static/js/web/[id]-680cbeca9d58118e0e7c2c2b3f1d9293.js","/_expo/static/js/web/[id]-6edf71de65071cfee3e7c0a5abf6cd79.js","/_expo/static/js/web/[id]-d2185460eb7b0f642a20e5ea87558fa5.js","/_expo/static/js/web/[id]-e5a544e7686c10de21464d0a221499aa.js","/_expo/static/js/web/[nation]-5d0ff5e48013845e8ea57ff4d7cb6ce5.js","/_expo/static/js/web/[playerId]-13ab8ddbbca971d631d8b78bc556379d.js","/_expo/static/js/web/__common-f91602ca6a11ff77e4206252c57ddce4.js","/_expo/static/js/web/__expo-metro-runtime-97703ae02682710149335928b974f18d.js","/_expo/static/js/web/_layout-3415aac58e92c66b229da5b4967da138.js","/_expo/static/js/web/_layout-eea44d1ae7490be9ebbb089399d037f4.js","/_expo/static/js/web/_layout-f9a56913d828a027dc4132e002fe42a3.js","/_expo/static/js/web/accueil-789b30a9740178e1d43e90d096f281fe.js","/_expo/static/js/web/admin-16bd727c642ab93df66ca932e0176ede.js","/_expo/static/js/web/annuaire-bec4fff3752d18073e2bcf5904af0df7.js","/_expo/static/js/web/avent-a005f3517ec5f6eb20176a4e5cf3784f.js","/_expo/static/js/web/capitanat-e550716c5c8d484138b361ac72e45a53.js","/_expo/static/js/web/classements-167eea212036109120dad20fb2d911aa.js","/_expo/static/js/web/collection-78f6a234dfeef826a40a38e384dd1e0c.js","/_expo/static/js/web/connexion-6d6a591e3c61fd1d70c8424c3f3a1a8e.js","/_expo/static/js/web/entry-f56210920b96de1cf69d0d54bb00c6ff.js","/_expo/static/js/web/historique-375bbb68486edecb6d565f8e38521277.js","/_expo/static/js/web/index-693d7dcf7ee6d7244d2bfbdc59047a0f.js","/_expo/static/js/web/index-bbdeb63a98d38ee662f22f35548efb14.js","/_expo/static/js/web/index-d2647580dfae3b7866455ea97e265736.js","/_expo/static/js/web/inscription-f7564576b869ffe1bbacd183eaaaa2ee.js","/_expo/static/js/web/joueurs-1050387b29580a56ffee55523cde8f2b.js","/_expo/static/js/web/matchs-2b95fc8f9bf479190f17781129197230.js","/_expo/static/js/web/menu-a820b795795c496b4c6387339350053b.js","/_expo/static/js/web/mot-de-passe-oublie-59d5cf1fbe7e8a1a0f25666f7b996575.js","/_expo/static/js/web/nouveau-42c0859c54c247be5adf77e1880ebad8.js","/_expo/static/js/web/planification-cea076749d895bdc5e296abf3d81a9ec.js","/_expo/static/js/web/regles-bfc3eefe850a21e319bf5e33eb66bebb.js","/_expo/static/js/web/statistiques-0e7b4fa56c04e772a1cb1fc6ad59c211.js","/_expo/static/js/web/supprimer-3aec43f168b07628a2aebb6061bd1a09.js","/_expo/static/js/web/tournois-3bfaaea85f799ed2e9706debb9a046a5.js","/apple-touch-icon.png","/assets/assets/court.3d8f3941677e2f67e0b6f0662b1fbe4f.jpg","/assets/assets/icone-joueur.25dd60fc526e211b7d2b81c6c424e527.png","/assets/assets/icone-joueuse.ec58dbc2402d2a494f26efeffe9fc3b4.png","/assets/assets/logo-twm-sombre.c70030cecb1d8c4c9a53fa38b3ab664b.png","/assets/assets/logo-twm.fd6d250b19991662e77ee008d4fa72cc.png","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_100Thin.83ffb7ba6ecb3f6d6067e2bee9fc372c.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_200ExtraLight.75106bd97506ee5f0473c9fdd73d28ef.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_300Light.a99eea6f84999d94b2bd1b66f6e1f1a3.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_400Regular.dffed51b577b72fb228707c7f3722035.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_500Medium.2356f8d58a8189f913df9e06f2c4eaaf.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_600SemiBold.fdc77ba18eada9d06067ba7e81008ba7.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_700Bold.9205955909ced085f171266d208e46b4.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_800ExtraBold.958388a6616c9a55d476bf8ece8b7b77.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_900Black.98fb79ad644d442af593f93a49157073.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/100Thin/IBMPlexSans_100Thin.41dd74511cb8defb32d0a07970d80840.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/100Thin_Italic/IBMPlexSans_100Thin_Italic.cd04f82a5136bfb98cce7b8935714db9.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/200ExtraLight/IBMPlexSans_200ExtraLight.b60f8c163f73360e2c3995f745c790f6.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/200ExtraLight_Italic/IBMPlexSans_200ExtraLight_Italic.55b78178254162c20da631bc84ef3e1c.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/300Light/IBMPlexSans_300Light.9fdb7fe1c6114fac5ce771d33f5b95dc.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/300Light_Italic/IBMPlexSans_300Light_Italic.12d332b624be9639ad6d659b5d36b563.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/400Regular/IBMPlexSans_400Regular.f7c4c8c20e7d7fc722d9b99ff968f80c.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/400Regular_Italic/IBMPlexSans_400Regular_Italic.0a3b992a801f0168dabb2bce4545aa8b.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/500Medium/IBMPlexSans_500Medium.d68c561bec0bcba82f4077af34396997.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/500Medium_Italic/IBMPlexSans_500Medium_Italic.c47d33fff6cd44f71058722e93c3e85f.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/600SemiBold/IBMPlexSans_600SemiBold.fe6e832454c49a59775ee4efb3867543.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/600SemiBold_Italic/IBMPlexSans_600SemiBold_Italic.c96c9e617e214049616bf4835264f242.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/700Bold/IBMPlexSans_700Bold.42fb882132e7b91a2d4c6e192b97308f.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/700Bold_Italic/IBMPlexSans_700Bold_Italic.1d2b38f1934c956d7a904cb700689119.ttf","/assets/node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/Fonts/Ionicons.b4eb097d35f44ed943676fd56f6bdc51.ttf","/assets/node_modules/expo-router/assets/arrow_down.017bc6ba3fc25503e5eb5e53826d48a8.png","/assets/node_modules/expo-router/assets/error.d1ea1496f9057eb392d5bbf3732a61b7.png","/assets/node_modules/expo-router/assets/file.19eeb73b9593a38f8e9f418337fc7d10.png","/assets/node_modules/expo-router/assets/forward.d8b800c443b8972542883e0b9de2bdc6.png","/assets/node_modules/expo-router/assets/pkg.ab19f4cbc543357183a20571f68380a3.png","/assets/node_modules/expo-router/assets/react-navigation/elements/back-icon-mask.0a328cd9c1afd0afe8e3b1ec5165b1b4.png","/assets/node_modules/expo-router/assets/react-navigation/elements/back-icon.35ba0eaec5a4f5ed12ca16fabeae451d.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55@2x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55@3x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55@4x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7@2x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7@3x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7@4x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/search-icon.286d67d3f74808a60a78d3ebf1a5fb57.png","/assets/node_modules/expo-router/assets/sitemap.412dd9275b6b48ad28f5e3d81bb1f626.png","/assets/node_modules/expo-router/assets/unmatched.20e71bdf79e3a97bf55fd9e164041578.png","/favicon.ico","/icone-192.png","/icone-512.png","/icone-maskable-512.png","/index.html","/manifest.webmanifest"];

const CACHE_APPLI = `twm-appli-${VERSION}`;
const CACHE_API = 'twm-api';
const CACHE_IMAGES = 'twm-images';
const MAX_IMAGES = 400;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_APPLI).then((c) => c.addAll(FICHIERS.map((f) => BASE + f))));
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
    event.respondWith(caches.match(req, { cacheName: CACHE_APPLI }).then((r) => r || fetch(req)));
    return;
  }

  // Photos, drapeaux, images de la presse... du site
  if (req.destination === 'image' || /\.(png|jpe?g|gif|webp|svg)$/i.test(url.pathname)) {
    event.respondWith(imageDuSite(event, req));
  }
});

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
