/**
 * Web app Tennis Web Manager servie par le site : www.tenniswebmanager.com/appli/
 *
 * Sert le dossier construit par `npm run construire-web` (dist-web/) :
 *   - index.html, sw.js, manifest.webmanifest : jamais mis en cache par le navigateur ni
 *     par Cloudflare, pour que chaque publication soit vue tout de suite ;
 *   - _expo/… et assets/… : noms avec empreinte → cache d'un an (immutable) ;
 *   - toute autre adresse sous /appli/ (ex. /appli/tournoi/…) → index.html (appli d'une page).
 *
 * Branchement dans le serveur Express du site (AVANT la page 404 du site) :
 *   app.use('/appli', require('./appli-web/routeur')({ dossier: path.join(__dirname, 'appli-web-dist') }));
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const SANS_CACHE = new Set(['/index.html', '/sw.js', '/manifest.webmanifest']);

module.exports = function creerRouteurAppliWeb({ dossier }) {
  if (!dossier) throw new Error('routeur appli-web : « dossier » est obligatoire');
  const racine = path.resolve(dossier);
  const routeur = express.Router();

  // /appli → /appli/ (le service worker et les chemins relatifs en ont besoin)
  routeur.use((req, res, next) => {
    if (req.originalUrl.split('?')[0] === req.baseUrl) return res.redirect(301, req.baseUrl + '/');
    next();
  });

  routeur.use(
    express.static(racine, {
      index: false, // index.html passe par la route du bas (sans cache)
      fallthrough: true,
      setHeaders(res, fichier) {
        const rel = '/' + path.relative(racine, fichier).split(path.sep).join('/');
        if (SANS_CACHE.has(rel)) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          if (rel === '/sw.js') res.setHeader('Service-Worker-Allowed', (res.req.baseUrl || '') + '/');
          if (rel === '/manifest.webmanifest') res.setHeader('Content-Type', 'application/manifest+json');
        } else if (rel.startsWith('/_expo/') || rel.startsWith('/assets/')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=3600');
        }
      },
    }),
  );

  // Pages de l'appli : toujours index.html (le routeur de l'appli affiche la bonne page)
  // (routeur.use plutôt que get('*') : compatible Express 4 et 5)
  routeur.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    // un fichier manquant (ex. ancien .js) doit répondre 404, pas index.html — et un 404
    // JAMAIS gardé en cache : sinon un téléphone qui demande un nouveau fichier pendant les
    // quelques secondes de bascule d'une mise en ligne garde « introuvable » 4 h (Cloudflare
    // ajoute max-age=14400 aux réponses sans Cache-Control) — vécu le 2026-12-19 sur iPhone.
    if (/\.[a-z0-9]{2,5}$/i.test(req.path)) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).type('text/plain').send('Fichier introuvable');
    }
    const index = path.join(racine, 'index.html');
    if (!fs.existsSync(index)) return res.status(503).send('Web app pas encore publiée.');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(fs.readFileSync(index));
  });

  return routeur;
};

