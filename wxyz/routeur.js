// Maquettes des nouveautes visuelles, adresse cachee /wxyz/ (2027-01-01, demande utilisateur).
// Graphismes de /abcef/ (meme menu, memes couleurs) mais pages separees : /abcef/ n'est pas modifie.
// Donnees : photo des resultats PUBLICS au 1er janvier 2027 (f/donnees.json), aucune lecture ni
// ecriture dans la base, et jamais de niveau, de style ou de mise (regle absolue du jeu).
// Grand Chelem, Face-a-face et Musee ont ete adoptes le jour meme : ils vivent dans /abcef/
// (refonte/nouveautes/), leurs adresses /wxyz/ y renvoient.
// Pour tout retirer : supprimer ce dossier et la ligne app.use(require('./wxyz/routeur')...) de server.js.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { cadre, onglets, PIED, POLICES, outils } = require('../refonte/routeur').morceaux;

const PAGES = [
    ['', 'Guide des nouveautés', 'Guide'],
    ['grand-chelem', 'Grand Chelem', 'Grand Chelem'],
    ['face-a-face', 'Face-à-face', 'Face-à-face'],
    ['musee', 'Musée', 'Musée'],
    ['saison-en-images', 'Ta saison en images', 'Ta saison en images'],
    ['fiche-joueur', 'Fiche joueur', 'Fiche joueur'],
    ['classements', 'Classements', 'Classements'],
    ['victoire', 'Victoire en tournoi', 'Victoire']
];
const ADOPTEES = ['grand-chelem', 'face-a-face', 'musee'];
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.txt': 'text/plain', '.jpg': 'image/jpeg' };

module.exports = function () {
    const lire = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
    const enLigne = !!process.env.DATA_DIR && !process.env.REFONTE_DEV;
    const empreinte = () => {
        const h = crypto.createHash('sha1');
        ['commun.js', 'commun.css', 'fete.js', 'fete.css'].forEach(f => h.update(fs.readFileSync(path.join(__dirname, '../refonte/nouveautes', f))));
        fs.readdirSync(path.join(__dirname, 'f')).sort().forEach(f => h.update(fs.readFileSync(path.join(__dirname, 'f', f))));
        return h.digest('hex').slice(0, 10);
    };
    const v0 = empreinte();

    function page(cle, titre) {
        const v = enLigne ? v0 : empreinte();
        // Les liens du menu et les images du site pointent vers /abcef/, comme dans la refonte.
        const abcef = h => h.replace(/(href|src)="(?!https?:|\/|#)(?:\.\/)?/g, '$1="/abcef/');
        return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${titre} · Aperçu · Tennis Web Manager</title>
<meta name="robots" content="noindex, nofollow">
<link rel="icon" type="image/png" href="/logo-icone.png">
${POLICES}
<link rel="stylesheet" href="/abcef/refonte/cadre.css?v=${v}"><link rel="stylesheet" href="/refonte/nouveautes/commun.css?v=${v}">
${outils(path.join(__dirname, '..'), v)}<script>WXYZ.source=''</script>
</head><body data-page="wxyz" class="w-${cle || 'guide'}">
<header><div class="in">${abcef(cadre('wxyz'))}</div></header>
<nav class="maq" aria-label="Maquettes"><div class="in">${PAGES.map(p => `<a href="/wxyz/${p[0]}"${p[0] === cle ? ' aria-current="page"' : ''}>${p[2]}</a>`).join('')}</div></nav>
${lire('pages/' + (cle || 'guide') + '.html')}
${abcef(PIED + onglets('wxyz'))}<script src="/confettis.js"></script><script src="/cloche.js?v=20261225"></script><script src="/abcef/refonte/refonte.js?v=${v}"></script>
</body></html>`;
    }

    return function (req, res, next) {
        if (req.path === '/wxyz') return res.redirect(302, '/wxyz/');
        if (!req.path.startsWith('/wxyz/')) return next();
        if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(404).end();
        res.set('X-Robots-Tag', 'noindex, nofollow');
        const reste = req.path.slice('/wxyz/'.length).replace(/\/$/, '');
        if (ADOPTEES.includes(reste)) return res.redirect(302, '/abcef/' + reste + '.html' + (/\?.*/.exec(req.originalUrl) || [''])[0]);
        const p = PAGES.find(x => x[0] === reste);
        try {
            if (p) return res.set('Cache-Control', 'no-cache').type('html').send(page(p[0], p[1]));
            const f = /^f\/([\w-]+\.(?:js|css|json|txt|jpg))$/.exec(reste);
            if (f && fs.existsSync(path.join(__dirname, 'f', f[1]))) {
                return res.set({ 'Cache-Control': enLigne ? 'public, max-age=604800' : 'no-cache', 'Content-Type': TYPES[path.extname(f[1])] + '; charset=utf-8' })
                    .send(fs.readFileSync(path.join(__dirname, 'f', f[1])));
            }
        } catch (e) { return next(e); }
        // Liens poses par les scripts partages (fiche coach, cloche...) : memes pages dans /abcef/.
        res.redirect(302, '/abcef/' + req.originalUrl.slice('/wxyz/'.length));
    };
};
