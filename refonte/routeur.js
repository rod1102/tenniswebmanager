// Proposition de refonte graphique, adresse cachee /abcef/ (2026-12-17, demande utilisateur).
// Sert les VRAIES pages du site (memes scripts, memes API, memes donnees) en remplacant
// seulement l'en-tete et en ajoutant une feuille de style : le site actuel n'est pas touche.
//   /abcef/            -> abcef.html (page d'accueil de la proposition)
//   /abcef/xxx.html    -> xxx.html avec le nouveau cadre
//   /abcef/autre       -> la meme ressource qu'a la racine (style.css, images, uploads...)
// Pour retirer la proposition : supprimer ce dossier, abcef.html et la ligne app.use(...) de server.js.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PAGES = ['joueur', 'planification-saison', 'tournois', 'tournoi-detail', 'matchs', 'classements', 'pronostics',
    'presse', 'presse-detail', 'annuaire', 'capitanat', 'statistiques', 'collection', 'regles', 'admin', 'adversaire',
    'coach', 'pays', 'coupe', 'coupe-tableau', 'connexion', 'inscription', 'creation-joueurs', 'mot-de-passe-oublie',
    'reinitialiser-mot-de-passe', 'confidentialite', 'scouting', 'scouting-joueur', 'scouting-simulation',
    'forum', 'ma-semaine', 'grand-chelem', 'face-a-face', 'musee']; // « Tenue et style » (refonte/tenue-et-style.html, 2026-12-22) retiree du menu et des pages le 2026-12-24 (demande utilisateur) ; fichiers et players.apparence gardes ; pages propres a la refonte : refonte/forum.html (relie a Discord, forum-discord.js) et refonte/ma-semaine.html (« Ma semaine », seulement depuis l'accueil)

const DISCORD = 'https://discord.gg/G4NrCJQaxC';
// Memes groupes et memes icones que la version ordinateur de l'appli (menu a gauche).
const MENU = [
    // 1er groupe : titre cache dans le menu de gauche (ce sont les pages de tous les jours)
    ['Mon équipe', [['Accueil', './', 'accueil'], ['Mes joueurs', 'joueur', 'joueurs'], ['Planifier la saison', 'planification-saison', 'plan'],
        ['Résultats', 'matchs', 'matchs']]],
    ['Le circuit', [['Calendrier', 'tournois', 'tournois'], ['Classements', 'classements', 'podium'],
        ['Coupe Davis et BJK Cup', 'coupe-tableau', 'coupe'], ['Grand Chelem', 'grand-chelem', 'etoile'], ['Capitanat', 'capitanat', 'drapeau', 'rf-capitaine'],
        ['Face-à-face', 'face-a-face', 'duel'], ['Statistiques', 'statistiques', 'stats']]],
    ['Communauté', [['Forum', 'forum', 'forum'], ['Presse', 'presse', 'journal'], ['Pronostics', 'pronostics', 'medaille'], ['Annuaire', 'annuaire', 'livre']]], // Discord : lien a cote du titre du Forum (2026-12-20)
    ['Plus', [['Musée', 'musee', 'vitrine'], ['Ma collection', 'collection', 'cartes'],
        ['Règles du jeu', 'regles', 'regles'], ['Administration', 'admin', 'outil', 'rf-admin']]]
];
// Rubrique du menu a allumer pour les pages qui n'y figurent pas elles-memes.
const PARENT = {
    'tournoi-detail': 'tournois', 'presse-detail': 'presse', adversaire: 'annuaire', coach: 'annuaire',
    pays: 'classements', coupe: 'coupe-tableau', 'ma-semaine': 'joueur'
};

const IC = {
    accueil: '<path d="M3 11.5 12 4l9 7.5M6 10v9h4.5v-5h3v5H18v-9"/>',
    joueur: '<circle cx="12" cy="8" r="4"/><path d="M4 20c1-4 4-6 8-6s7 2 8 6"/>',
    matchs: '<circle cx="12" cy="12" r="8.5"/><path d="M5.6 6.4c3.4 3 3.4 8.2 0 11.2M18.4 6.4c-3.4 3-3.4 8.2 0 11.2"/>',
    tournois: '<rect x="4" y="5.5" width="16" height="14.5" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
    joueurs: '<circle cx="9" cy="8.5" r="3.5"/><path d="M2.5 19c.8-3.6 3.2-5.2 6.5-5.2s5.700 1.600 6.500 5.200M15.500 5.300a3.500 3.500 0 0 1 0 6.400M18 14.300c2 .7 3.200 2.300 3.600 4.700"/>',
    plan: '<path d="M9 6h11M9 12h11M9 18h11M4 6l.8.8L6.300 5M4 12l.8.8 1.500-1.800M4 18l.8.8 1.500-1.800"/>',
    podium: '<path d="M9 20V5h6v15M9 10H3.500v10h17v-7H15"/>',
    drapeau: '<path d="M5 21V4c4-2 7 2 14 0v10c-7 2-10-2-14 0"/>',
    coupe: '<path d="M7 4h10v6a5 5 0 0 1-10 0zM7 6H3.500c0 3 1.300 4.700 3.800 5M17 6h3.500c0 3-1.300 4.700-3.800 5M12 15v4M8 20h8"/>',
    etoile: '<path d="m12 3.500 2.600 5.400 5.900.8-4.300 4.100 1 5.900L12 16.900l-5.200 2.800 1-5.900L3.500 9.700l5.900-.8z"/>',
    duel: '<circle cx="6.500" cy="8" r="3"/><circle cx="17.500" cy="8" r="3"/><path d="M2 19c.4-3.500 2-5 4.500-5 1.500 0 2.700.6 3.500 1.800M22 19c-.4-3.500-2-5-4.500-5-1.500 0-2.700.6-3.500 1.800M12 4v16"/>',
    vitrine: '<path d="M4 20V9l8-5 8 5v11M2.500 20h19M9 11h6v2.500a3 3 0 0 1-6 0zM12 16.500V20"/>',
    stats: '<path d="M5 20v-7M10 20V5M15 20v-10M20 20V8"/>',
    cartes: '<rect x="3.500" y="7" width="11" height="14" rx="2"/><path d="M8 4h10.500a2 2 0 0 1 2 2v11"/>',
    cadeau: '<path d="M4 9h16v4H4zM5.500 13v7h13v-7M12 9v11M12 9C9 9 7 7.500 8 5.500S12 6 12 9c0-3 3-5.500 4-3.500S15 9 12 9"/>',
    medaille: '<circle cx="12" cy="9" r="5"/><path d="M9 13.500 7.500 21l4.500-2.500 4.500 2.500L15 13.500"/>',
    journal: '<path d="M4 5h13v13a2 2 0 0 0 2 2H6a2 2 0 0 1-2-2zM17 9h3v9a2 2 0 0 1-1 2M7.500 9h6M7.500 12.500h6M7.500 16h4"/>',
    livre: '<path d="M12 6.500C10 5 7 4.500 3.500 5v13c3.500-.5 6.500 0 8.500 1.500 2-1.500 5-2 8.500-1.500V5C17 4.500 14 5 12 6.500zM12 6.500v13"/>',
    bulle: '<path d="M4 5h16v11h-8l-4.500 4v-4H4zM9 10.500h.01M15 10.500h.01"/>',
    forum: '<path d="M3.5 4.5h12v8.500h-6L6 16v-3H3.500zM18 9h2.500v8.500H18.500V20.500l-3.500-3h-4"/>',
    regles: '<path d="M6 3.500h8l4 4V20.500H6zM14 3.500v4h4M9 12h6M9 16h6"/>',
    outil: '<path d="M14.500 6.500a4 4 0 0 1 5-2l-2.500 2.700 1.800 1.800 2.700-2.500a4 4 0 0 1-5.500 4.800L8 19.500a2.100 2.100 0 0 1-3-3l8.200-8a4 4 0 0 1 1.300-2z"/>',
    sortir: '<path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    cintre: '<path d="M12 7.5a2 2 0 1 1 2-2c0 1.2-2 1.600-2 3v.800M12 9.300 3.500 15.500c-.8.600-.4 1.800.6 1.800h15.800c1 0 1.400-1.200.6-1.800z"/>'
};
const ic = n => `<svg viewBox="0 0 24 24" aria-hidden="true">${IC[n]}</svg>`;
const lien = u => /^https?:/.test(u) || u.includes('.html') || u.startsWith('./') ? u : u + '.html';

function cadre(page) {
    const actif = PARENT[page] || page;
    const item = ([a, u, i, c], avecIcone) => `<li${c ? ` class="${c}" hidden` : ''}><a href="${lien(u)}"${u === page || (page === 'accueil' && u === './') ? ' aria-current="page"' : avecIcone && u === actif ? ' class="ici"' : ''}>${avecIcone ? ic(i) : ''}${a}</a></li>`;
    const menus = MENU.map(([t, l]) =>
        `<details name="m"${l.some(x => x[1] === actif) ? ' class="ici"' : ''}><summary>${t}</summary><ul>${l.map(x => item(x)).join('')}</ul></details>`).join('');
    const lateral = `<div class="rf-lat"><div class="rf-lat-haut"><a class="rf-lat-logo" href="./"><img src="logo-twm.png" alt="Tennis Web Manager, accueil"></a><p class="rf-lat-sem"></p></div>
<a class="rf-lat-coach nc" href="annuaire.html"><b></b><span><strong>Mon compte</strong><small>Ma fiche coach</small></span></a>
<div class="rf-lat-liens" role="navigation" aria-label="Menu principal">${MENU.map(([t, l], i) => (i ? `<p>${t}</p>` : '') + `<ul>${l.map(x => item(x, true)).join('')}</ul>`).join('')}</div>
<a class="rf-lat-sortir rf-sortir nc" href="#">${ic('sortir')}Déconnexion</a></div>`;
    return `<script>document.documentElement.classList.toggle('co',!!localStorage.getItem('currentUserId'))</script>
${lateral}<div class="dashboard-header rf-nav" role="navigation" aria-label="Menu"><a class="auth-logo rf-logo" href="./"><img src="logo-w.png" alt=""><span>Tennis Web Manager</span></a>
<div class="rf-menu">${menus}</div><p class="rf-sem"></p><div class="rf-cloche nc"></div>
<details name="m" class="rf-compte nc"><summary aria-label="Mon compte">${ic('joueur')}</summary><ul><li><a id="rf-fiche" href="annuaire.html">Ma fiche coach</a></li><li class="rf-admin" hidden><a href="admin.html">Administration</a></li><li><a href="#" class="rf-sortir">Déconnexion</a></li></ul></details>
<a class="rf-entrer nv" href="connexion.html">Connexion</a><a class="rf-creer nv" href="inscription.html">Créer mon compte</a></div>`;
}

function onglets(page) {
    const o = [['Accueil', './', 'accueil', ['accueil']], ['Joueurs', 'joueur.html', 'joueur', ['joueur', 'planification-saison']],
        ['Matchs', 'matchs.html', 'matchs', ['matchs']], ['Tournois', 'tournois.html', 'tournois', ['tournois', 'tournoi-detail']]];
    return '<div class="rf-onglets nc" role="navigation" aria-label="Raccourcis">' +
        o.map(([t, u, i, p]) => `<a href="${u}"${p.includes(page) ? ' aria-current="page"' : ''}>${ic(i)}${t}</a>`).join('') +
        `<button type="button" id="rf-plus" aria-expanded="false">${ic('menu')}Menu</button></div>`;
}

const PIED = `<div class="rf-pied"><div><p>Tennis Web Manager</p><a href="regles.html">Règles</a><a href="confidentialite.html">Confidentialité</a><a href="${DISCORD}">Discord</a></div></div>`;

const POLICES = '<link href="https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@700;900&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">';

// L'ancien en-tete reste dans la page mais cache : les scripts des pages se servent encore
// de ses boutons (#nav-toggle, #logout-btn...). Fermeture trouvee en comptant les div.
function cacherAncienEntete(html) {
    const debut = html.indexOf('<div class="dashboard-header">');
    if (debut === -1) return html;
    const re = /<\/?div\b/g;
    re.lastIndex = debut;
    let n = 0;
    for (let m; (m = re.exec(html));) {
        n += m[0] === '<div' ? 1 : -1;
        if (n === 0) {
            const fin = html.indexOf('>', m.index) + 1;
            const ancien = html.slice(html.indexOf('>', debut) + 1, fin - '</div>'.length)
                .replace(/<a [^>]*class="auth-logo"[^>]*>[^<]*<\/a>/, '');
            return html.slice(0, debut) + '<div hidden>' + ancien + '</div>' + html.slice(fin);
        }
    }
    return html;
}

// Pages a part entiere de la refonte (2027-01-01) : Grand Chelem, Face-a-face, Musee.
// Resultats du jeu lus par /api/nouveautes/resultats (refonte/resultats.js).
const NOUVELLES = { 'grand-chelem': 'Grand Chelem', 'face-a-face': 'Face-à-face', musee: 'Musée' };
const N = '/refonte/nouveautes/';
const outils = (racine, v) => {
    const tro = fs.readdirSync(path.join(racine, N)).filter(f => /^tro-.*\.webp$/.test(f)).map(f => f.slice(4, -5));
    return `<script>window.WXYZ=${JSON.stringify({ v, tro, source: '/api/nouveautes/resultats' })}</script><script src="${N}commun.js?v=${v}"></script>`;
};
function nouvelle(racine, page, v) {
    return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${NOUVELLES[page]} · Tennis Web Manager</title>
<meta name="robots" content="noindex, nofollow">
<link rel="icon" type="image/png" href="/logo-icone.png">
${POLICES}
<link rel="stylesheet" href="refonte/cadre.css?v=${v}"><link rel="stylesheet" href="${N}commun.css?v=${v}">
${outils(racine, v)}
</head><body data-page="${page}" class="w-${page}">
<header><div class="in">${cadre(page)}</div></header>
${fs.readFileSync(path.join(racine, N, page + '.html'), 'utf8')}
${PIED}${onglets(page)}<script src="/confettis.js"></script><script src="/cloche.js?v=20261225"></script><script src="refonte/refonte.js?v=${v}"></script>
</body></html>`;
}

function transformer(racine, page, v) {
    if (NOUVELLES[page]) return nouvelle(racine, page, v);
    let html = fs.readFileSync(path.join(racine, page === 'accueil' ? 'abcef.html' : page === 'forum' || page === 'ma-semaine' || page === 'tenue-et-style' ? 'refonte/' + page + '.html' : page + '.html'), 'utf8');
    const css = f => `<link rel="stylesheet" href="refonte/${f}?v=${v}">`;
    // teinte des Grands Chelems : theme-saison.js sur toutes les pages de la proposition (l'accueil et le forum ne l'avaient pas)
    const theme = html.includes('theme-saison.js') ? '' : '<script src="theme-saison.js?v=20261219"></script>';
    const scripts = `${onglets(page)}${theme}<script src="refonte/refonte.js?v=${v}"></script>`;
    const finCorps = /<\/body>(?![\s\S]*<\/body>)/;
    if (page === 'accueil') {
        return html.replace('<!--rf:css-->', () => css('cadre.css')).replace('<!--rf:cadre-->', () => cadre(page))
            .replace(finCorps, () => scripts + '</body>');
    }
    html = cacherAncienEntete(html);
    html = html.replace(/\?v=auto/g, () => '?v=' + v);
    html = html.replace('</head>', () => (html.includes('fonts.googleapis.com/css2') ? '' : POLICES) + css('cadre.css') + css('refonte.css') + '</head>');
    html = html.replace(/<body([^>]*)>/, (m, a) => `<body${a} class="rf rf-${page}" data-page="${page}"><div class="rf-haut">${cadre(page)}</div>`);
    // ecran de victoire, une fois le resultat de la finale vu
    const fete = page === 'matchs' ? `<link rel="stylesheet" href="${N}fete.css?v=${v}">${outils(racine, v)}<script src="${N}fete.js?v=${v}"></script>` : '';
    return html.replace(finCorps, () => PIED + scripts + fete + '</body>');
}

module.exports = function (racine) {
    const dossier = path.join(racine, 'refonte');
    const version = () => {
        const h = crypto.createHash('sha1');
        ['cadre.css', 'refonte.css', 'refonte.js', 'forum.css', 'forum.js', 'semaine.css', 'semaine.js', 'tenue.css', 'tenue.js', 'perso3d.js', 'seed3d.js'].forEach(f => h.update(fs.readFileSync(path.join(dossier, f))));
        const n = path.join(dossier, 'nouveautes');
        fs.readdirSync(n).sort().forEach(f => h.update(fs.readFileSync(path.join(n, f))));
        return h.digest('hex').slice(0, 10);
    };
    const enLigne = !!process.env.DATA_DIR && !process.env.REFONTE_DEV; // en local : relu a chaque affichage
    const v0 = version();
    const cache = new Map();
    return function (req, res, next) {
        if (req.path === '/abcef') return res.redirect(302, '/abcef/');
        if (!req.path.startsWith('/abcef/')) return next();
        const reste = req.path.slice('/abcef/'.length);
        const page = /^(|index\.html|accueil\.html)$/.test(reste) ? 'accueil' : (/^([\w-]+)\.html$/.exec(reste) || [])[1];
        if (req.method === 'GET' && (page === 'accueil' || PAGES.includes(page))) {
            try {
                if (!enLigne || !cache.has(page)) cache.set(page, transformer(racine, page, enLigne ? v0 : version()));
                res.set({ 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex, nofollow' });
                return res.type('html').send(cache.get(page));
            } catch (e) { return next(e); }
        }
        // Tout le reste : meme ressource qu'a la racine, avec les protections habituelles du serveur.
        req.url = req.url.slice('/abcef'.length);
        next();
    };
};

// Morceaux du cadre reutilises par les maquettes /wxyz/ (wxyz/routeur.js, 2027-01-01).
module.exports.morceaux = { cadre, onglets, PIED, POLICES, outils };
