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
const VERSION = "acfaac2254ff";
const BASE = "/appli"; // ex. "/appli"
const ICONE = "/appli/icone-192.png?v=92f465f3"; // icône des notifications (adresse versionnée)
const FICHIERS = ["/","/_expo/static/js/web/[id]-080eef665e13fbf7972f57f90aaa63c4.js","/_expo/static/js/web/[id]-155283535d8f6b78ff51fb2c1c2010f1.js","/_expo/static/js/web/[id]-9b54eeb90fcc8d3219a9b8792958413a.js","/_expo/static/js/web/[id]-bba9aa375686bcead942d9c1cbfcf073.js","/_expo/static/js/web/[id]-bbc348c63f41217dee2dc0f56d654773.js","/_expo/static/js/web/[nation]-55a43c006dc967680c2c3ea91fc0f71c.js","/_expo/static/js/web/__common-72b29f79389ae483f07cb7f8fa12f69e.js","/_expo/static/js/web/__expo-metro-runtime-97703ae02682710149335928b974f18d.js","/_expo/static/js/web/_layout-25665d706502f30bdac400d779974733.js","/_expo/static/js/web/_layout-457425bab78749789272382fb330ff32.js","/_expo/static/js/web/_layout-460b5e6d2639855e16ce28d8d836f03b.js","/_expo/static/js/web/accueil-a47e2f520f1c54176183bb72ba77ec28.js","/_expo/static/js/web/admin-5e7444849ff0eaeefdcaec8e51e7ae35.js","/_expo/static/js/web/annuaire-1ea50c45d461e16cf2707f6077af3ee5.js","/_expo/static/js/web/autres-0e749144959bbbe6983055bf831aa03e.js","/_expo/static/js/web/avent-c83f0195930b460439f9f4fc9eed96dd.js","/_expo/static/js/web/capitanat-0cf5491061c13bb037e7cfafe7c1fedf.js","/_expo/static/js/web/classements-d2cf925fef8ee112b7bf824183e5ede6.js","/_expo/static/js/web/collection-dac9cc194cb3cf2a49e618ac11c5cf6b.js","/_expo/static/js/web/connexion-a4814e765e5751c28bac67b451172997.js","/_expo/static/js/web/entry-6ff8a509f52d1670f7f742963924d222.js","/_expo/static/js/web/historique-944d99d0be1b319fc0db4f9dbb9f4075.js","/_expo/static/js/web/index-499bf4ee495b0ea9acdc315acaa2f237.js","/_expo/static/js/web/index-d69ee11d8c5f628966efe3128c8325db.js","/_expo/static/js/web/index-f413d35aa727a59c21687f449abf23ba.js","/_expo/static/js/web/inscription-4df7c107befa5c0dc27fc2c49cb4d161.js","/_expo/static/js/web/joueurs-3fc2f7648c07697a6d7d074d0fda7aae.js","/_expo/static/js/web/ma-semaine-7d5905e8bd15ca28e65e2de96f9bbb72.js","/_expo/static/js/web/matchs-235d189ccf4b3ffe34be96d9df1e2d3b.js","/_expo/static/js/web/menu-718720cd518ea34a3a215a226fab40fd.js","/_expo/static/js/web/mot-de-passe-oublie-ec0157621ac0aec9a64a6402f11787af.js","/_expo/static/js/web/nouveau-46d1574fc3bf9deb68dd0c711e3526c2.js","/_expo/static/js/web/planification-c7c58fcecfcf21167fb7caee6dcbb59b.js","/_expo/static/js/web/recherche-40684b2a25eaac4d7f6f7503d9e8d34d.js","/_expo/static/js/web/regles-f686934bb1b0a0733c4b13bf784e310c.js","/_expo/static/js/web/statistiques-6dc1de142e19b8bdf443a0014aa8d6ff.js","/_expo/static/js/web/supprimer-8f61a790e506492f378495dc4ececd4b.js","/_expo/static/js/web/tournois-348b1466f997746a13f0bcd645220a74.js","/apple-touch-icon.png","/assets/assets/court.3d8f3941677e2f67e0b6f0662b1fbe4f.jpg","/assets/assets/icone-joueur.25dd60fc526e211b7d2b81c6c424e527.png","/assets/assets/icone-joueuse.ec58dbc2402d2a494f26efeffe9fc3b4.png","/assets/assets/logo-twm-sombre.c70030cecb1d8c4c9a53fa38b3ab664b.png","/assets/assets/logo-twm.fd6d250b19991662e77ee008d4fa72cc.png","/assets/assets/logo-w.e29a107bd53e115ff6afa1647eb351fc.png","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_100Thin.83ffb7ba6ecb3f6d6067e2bee9fc372c.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_200ExtraLight.75106bd97506ee5f0473c9fdd73d28ef.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_300Light.a99eea6f84999d94b2bd1b66f6e1f1a3.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_400Regular.dffed51b577b72fb228707c7f3722035.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_500Medium.2356f8d58a8189f913df9e06f2c4eaaf.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_600SemiBold.fdc77ba18eada9d06067ba7e81008ba7.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_700Bold.9205955909ced085f171266d208e46b4.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_800ExtraBold.958388a6616c9a55d476bf8ece8b7b77.ttf","/assets/node_modules/@expo-google-fonts/big-shoulders-display/BigShouldersDisplay_900Black.98fb79ad644d442af593f93a49157073.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/100Thin/IBMPlexSans_100Thin.41dd74511cb8defb32d0a07970d80840.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/100Thin_Italic/IBMPlexSans_100Thin_Italic.cd04f82a5136bfb98cce7b8935714db9.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/200ExtraLight/IBMPlexSans_200ExtraLight.b60f8c163f73360e2c3995f745c790f6.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/200ExtraLight_Italic/IBMPlexSans_200ExtraLight_Italic.55b78178254162c20da631bc84ef3e1c.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/300Light/IBMPlexSans_300Light.9fdb7fe1c6114fac5ce771d33f5b95dc.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/300Light_Italic/IBMPlexSans_300Light_Italic.12d332b624be9639ad6d659b5d36b563.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/400Regular/IBMPlexSans_400Regular.f7c4c8c20e7d7fc722d9b99ff968f80c.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/400Regular_Italic/IBMPlexSans_400Regular_Italic.0a3b992a801f0168dabb2bce4545aa8b.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/500Medium/IBMPlexSans_500Medium.d68c561bec0bcba82f4077af34396997.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/500Medium_Italic/IBMPlexSans_500Medium_Italic.c47d33fff6cd44f71058722e93c3e85f.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/600SemiBold/IBMPlexSans_600SemiBold.fe6e832454c49a59775ee4efb3867543.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/600SemiBold_Italic/IBMPlexSans_600SemiBold_Italic.c96c9e617e214049616bf4835264f242.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/700Bold/IBMPlexSans_700Bold.42fb882132e7b91a2d4c6e192b97308f.ttf","/assets/node_modules/@expo-google-fonts/ibm-plex-sans/700Bold_Italic/IBMPlexSans_700Bold_Italic.1d2b38f1934c956d7a904cb700689119.ttf","/assets/node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/Fonts/Ionicons.b4eb097d35f44ed943676fd56f6bdc51.ttf","/assets/node_modules/expo-router/assets/arrow_down.017bc6ba3fc25503e5eb5e53826d48a8.png","/assets/node_modules/expo-router/assets/error.d1ea1496f9057eb392d5bbf3732a61b7.png","/assets/node_modules/expo-router/assets/file.19eeb73b9593a38f8e9f418337fc7d10.png","/assets/node_modules/expo-router/assets/forward.d8b800c443b8972542883e0b9de2bdc6.png","/assets/node_modules/expo-router/assets/pkg.ab19f4cbc543357183a20571f68380a3.png","/assets/node_modules/expo-router/assets/react-navigation/elements/back-icon-mask.0a328cd9c1afd0afe8e3b1ec5165b1b4.png","/assets/node_modules/expo-router/assets/react-navigation/elements/back-icon.35ba0eaec5a4f5ed12ca16fabeae451d.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55@2x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55@3x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/clear-icon.c94f6478e7ae0cdd9f15de1fcb9e5e55@4x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7@2x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7@3x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/close-icon.808e1b1b9b53114ec2838071a7e6daa7@4x.png","/assets/node_modules/expo-router/assets/react-navigation/elements/search-icon.286d67d3f74808a60a78d3ebf1a5fb57.png","/assets/node_modules/expo-router/assets/sitemap.412dd9275b6b48ad28f5e3d81bb1f626.png","/assets/node_modules/expo-router/assets/unmatched.20e71bdf79e3a97bf55fd9e164041578.png","/favicon.ico","/icone-192.png","/icone-512.png","/icone-maskable-512.png","/index.html","/manifest.webmanifest"];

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
