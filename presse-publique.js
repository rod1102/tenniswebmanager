// Presse lisible par Google et par les visiteurs sans compte (2027-01-01, demande utilisateur).
// Les pages presse.html / presse-detail.html se remplissent normalement dans le navigateur ;
// ici le serveur y ecrit deja les articles (et le titre, la description, l'image de partage),
// sinon un moteur de recherche ne voit que « Chargement... ». Le script de la page reprend
// ensuite la main comme avant. En cas de souci, next() : la page normale est servie.
// Ajoute aussi les articles au sitemap.xml. La version /abcef/ n'est pas concernee (noindex).
const fs = require('fs');
const path = require('path');

const SITE = 'https://www.tenniswebmanager.com';
const ATTENTE = '<p class="match-hint">Chargement...</p>';

function echapper(t) {
    return String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Texte sur une ligne, coupe a un mot entier.
function resume(texte, max) {
    const t = String(texte || '').replace(/\s+/g, ' ').trim();
    if (t.length <= max) return t;
    const coupe = t.slice(0, max - 1);
    const i = coupe.lastIndexOf(' ');
    return (i > max / 2 ? coupe.slice(0, i) : coupe) + '…';
}

function dateFr(iso) {
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' });
}

// Dans une balise <script>, « < » doit etre code, sinon un titre contenant </script> la fermerait.
function jsonLd(objet) {
    return '<script type="application/ld+json">' + JSON.stringify(objet).replace(/</g, '\\u003c') + '</script>';
}

function tete({ titre, description, url, type, image, extra }) {
    return [
        `<title>${echapper(titre)} — Tennis Web Manager</title>`,
        `<meta name="description" content="${echapper(description)}">`,
        `<link rel="canonical" href="${url}">`,
        `<meta property="og:type" content="${type}">`,
        '<meta property="og:site_name" content="Tennis Web Manager">',
        '<meta property="og:locale" content="fr_FR">',
        `<meta property="og:title" content="${echapper(titre)}">`,
        `<meta property="og:description" content="${echapper(description)}">`,
        `<meta property="og:url" content="${url}">`,
        `<meta property="og:image" content="${echapper(image)}">`,
        '<meta name="twitter:card" content="summary_large_image">',
        extra || ''
    ].filter(Boolean).join('\n    ');
}

const urlArticle = a => `${SITE}/presse-detail.html?id=${a.id}`;
const imageArticle = a => a.imagePath ? SITE + a.imagePath : SITE + '/court.jpg';

function carte(a) {
    return `<a class="article-card" href="presse-detail.html?id=${a.id}">`
        + (a.imagePath ? `<img class="article-card-image" src="${echapper(a.imagePath)}" alt="${echapper(a.titre)}">` : '')
        + `<div class="article-card-body"><div class="article-card-titre">${echapper(a.titre)}</div>`
        + `<div class="article-card-meta">${echapper(a.auteur)} · ${dateFr(a.dateCreation)}</div>`
        + `<p class="article-card-extrait">${echapper(resume(a.contenu, 220))}</p></div></a>`;
}

function corpsArticle(a) {
    return `<h1 class="dashboard-title" style="text-align:left; margin-bottom:6px;">${echapper(a.titre)}</h1>`
        + `<p class="match-hint" style="text-align:left; padding:0 0 16px;">${echapper(a.auteur)} · ${dateFr(a.dateCreation)}</p>`
        + (a.imagePath ? `<img class="article-detail-image" src="${echapper(a.imagePath)}" alt="${echapper(a.titre)}">` : '')
        + `<div class="article-detail-contenu">${a.contenu.split('\n').map(p => '<p>' + echapper(p) + '</p>').join('')}</div>`;
}

// lireArticles() : tous les articles, du plus recent au plus ancien ; lireArticle(id) : un article ou null.
module.exports = function ({ racine, lireArticles, lireArticle }) {
    const remplir = (fichier, enTete, corps) => fs.readFileSync(path.join(racine, fichier), 'utf8')
        .replace(/<title>[^<]*<\/title>/, () => enTete)
        .replace(ATTENTE, () => corps);

    function page(req, res) {
        if (req.path === '/presse.html') {
            const articles = lireArticles();
            return res.type('html').send(remplir('presse.html', tete({
                titre: 'Presse : les actus du circuit',
                description: 'Comptes rendus de tournois, portraits et exploits : les articles écrits par les coachs de Tennis Web Manager, le jeu de gestion de tennis en ligne.',
                url: SITE + '/presse.html', type: 'website', image: articles.length ? imageArticle(articles[0]) : SITE + '/court.jpg'
            }), articles.length ? '<div class="article-list">' + articles.map(carte).join('') + '</div>' : '<div class="match-hint">Aucun article pour le moment.</div>'));
        }
        if (req.path === '/sitemap.xml') {
            const articles = lireArticles();
            const jour = a => { const d = new Date(a.dateCreation); return isNaN(d) ? '' : `<lastmod>${d.toISOString().slice(0, 10)}</lastmod>`; };
            const lignes = [`  <url><loc>${SITE}/presse.html</loc>${articles.length ? jour(articles[0]) : ''}<priority>0.7</priority></url>`]
                .concat(articles.map(a => `  <url><loc>${urlArticle(a)}</loc>${jour(a)}<priority>0.6</priority></url>`));
            return res.type('application/xml').send(fs.readFileSync(path.join(racine, 'sitemap.xml'), 'utf8')
                .replace('</urlset>', () => lignes.join('\n') + '\n</urlset>'));
        }
        // presse-detail.html
        const id = String(req.query.id || '');
        if (!id) return res.redirect(302, '/presse.html');
        const a = /^\d{1,9}$/.test(id) ? lireArticle(Number(id)) : null;
        if (!a) {
            return res.status(404).type('html').send(remplir('presse-detail.html',
                '<meta name="robots" content="noindex">\n    <title>Article introuvable — Tennis Web Manager</title>',
                '<div class="match-hint">Article introuvable.</div>'));
        }
        const description = resume(a.contenu, 155);
        res.type('html').send(remplir('presse-detail.html', tete({
            titre: a.titre, description, url: urlArticle(a), type: 'article', image: imageArticle(a),
            extra: jsonLd({
                '@context': 'https://schema.org', '@type': 'NewsArticle',
                headline: a.titre, description, inLanguage: 'fr', image: [imageArticle(a)], datePublished: a.dateCreation,
                author: { '@type': 'Person', name: a.auteur },
                publisher: { '@type': 'Organization', name: 'Tennis Web Manager', logo: { '@type': 'ImageObject', url: SITE + '/logo-twm.png' } },
                mainEntityOfPage: urlArticle(a)
            })
        }), corpsArticle(a)));
    }

    return function (req, res, next) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        if (!['/presse.html', '/presse-detail.html', '/sitemap.xml'].includes(req.path)) return next();
        try { page(req, res); } catch (e) { console.error('[presse-publique]', e.message); next(); }
    };
};
