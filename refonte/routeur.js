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
    'reinitialiser-mot-de-passe', 'confidentialite', 'scouting', 'scouting-joueur', 'scouting-simulation'];

const DISCORD = 'https://discord.gg/G4NrCJQaxC';
const MENU = [
    ['Jouer', [['Mes joueurs', 'joueur'], ['Planifier la saison', 'planification-saison'], ['Calendrier', 'tournois'],
        ['Pronostics', 'pronostics'], ['Capitanat', 'capitanat'], ['Collection', 'collection']]],
    ['Résultats', [['Matchs', 'matchs'], ['Statistiques', 'statistiques'], ['Presse', 'presse']]],
    ['Classements', [['ATP, WTA, coachs, nations', 'classements'], ['Coupe Davis', 'coupe-tableau.html?circuit=ATP'],
        ['Billie Jean King Cup', 'coupe-tableau.html?circuit=WTA']]],
    ['Joueurs', [['Annuaire', 'annuaire']]],
    ['Aide', [['Règles du jeu', 'regles'], ['Discord', DISCORD]]]
];
// Rubrique du menu a allumer pour les pages qui n'y figurent pas elles-memes.
const PARENT = {
    'tournoi-detail': 'tournois', 'presse-detail': 'presse', adversaire: 'annuaire', coach: 'annuaire',
    pays: 'classements', coupe: 'capitanat', 'coupe-tableau': 'classements'
};

const IC = {
    accueil: '<path d="M3 11.5 12 4l9 7.5M6 10v9h4.5v-5h3v5H18v-9"/>',
    joueur: '<circle cx="12" cy="8" r="4"/><path d="M4 20c1-4 4-6 8-6s7 2 8 6"/>',
    matchs: '<circle cx="12" cy="12" r="8.5"/><path d="M5.6 6.4c3.4 3 3.4 8.2 0 11.2M18.4 6.4c-3.4 3-3.4 8.2 0 11.2"/>',
    tournois: '<rect x="4" y="5.5" width="16" height="14.5" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>'
};
const ic = n => `<svg viewBox="0 0 24 24" aria-hidden="true">${IC[n]}</svg>`;
const lien = u => /^https?:/.test(u) || u.includes('.html') ? u : u + '.html';

function cadre(page) {
    const actif = PARENT[page] || page;
    const menus = MENU.map(([t, l]) =>
        `<details name="m"${l.some(x => x[1] === actif) ? ' class="ici"' : ''}><summary>${t}</summary><ul>` +
        l.map(([a, u]) => `<li><a href="${lien(u)}"${u === page ? ' aria-current="page"' : ''}>${a}</a></li>`).join('') +
        '</ul></details>').join('');
    return `<script>document.documentElement.classList.toggle('co',!!localStorage.getItem('currentUserId'))</script>
<div class="dashboard-header rf-nav" role="navigation" aria-label="Menu principal"><a class="auth-logo rf-logo" href="./"><img src="logo-w.png" alt=""><span>Tennis Web Manager</span></a>
<div class="rf-menu">${menus}</div><div class="rf-cloche nc"></div>
<details name="m" class="rf-compte nc"><summary aria-label="Mon compte">${ic('joueur')}</summary><ul><li><a id="rf-fiche" href="annuaire.html">Ma fiche coach</a></li><li id="rf-admin" hidden><a href="admin.html">Administration</a></li><li><a href="#" id="rf-sortir">Déconnexion</a></li></ul></details>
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

function transformer(racine, page, v) {
    let html = fs.readFileSync(path.join(racine, page === 'accueil' ? 'abcef.html' : page + '.html'), 'utf8');
    const css = f => `<link rel="stylesheet" href="refonte/${f}?v=${v}">`;
    const scripts = `${onglets(page)}<script src="refonte/refonte.js?v=${v}"></script>`;
    const finCorps = /<\/body>(?![\s\S]*<\/body>)/;
    if (page === 'accueil') {
        return html.replace('<!--rf:css-->', () => css('cadre.css')).replace('<!--rf:cadre-->', () => cadre(page))
            .replace(finCorps, () => scripts + '</body>');
    }
    html = cacherAncienEntete(html);
    html = html.replace('</head>', () => (html.includes('fonts.googleapis.com/css2') ? '' : POLICES) + css('cadre.css') + css('refonte.css') + '</head>');
    html = html.replace(/<body([^>]*)>/, (m, a) => `<body${a} class="rf rf-${page}" data-page="${page}"><div class="rf-haut">${cadre(page)}</div>`);
    return html.replace(finCorps, () => PIED + scripts + '</body>');
}

module.exports = function (racine) {
    const dossier = path.join(racine, 'refonte');
    const version = () => {
        const h = crypto.createHash('sha1');
        ['cadre.css', 'refonte.css', 'refonte.js'].forEach(f => h.update(fs.readFileSync(path.join(dossier, f))));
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
