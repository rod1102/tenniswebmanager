require('dotenv').config();
const express = require('express');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const cookieParser = require('cookie-parser');
const { Resend } = require('resend');
const db = require('./database');
const { BAREME_POINTS, CALENDRIER_TOURNOIS, SEMAINES_COUPES_EQUIPE, genererJoueurLambda, drapeau, normaliserPays, phaseDeSemaine, LONGUEUR_SAISON } = require('./calendrier-tournois');
const { genererNomLocal } = require('./noms-locaux');

// Fenetre du classement Live (52 dernieres semaines glissantes) : un nombre fixe,
// independant de LONGUEUR_SAISON (duree du cycle de saison ingame, cf.
// calendrier-tournois.js) - les deux notions sont sans rapport et ne doivent
// jamais partager la meme constante.
const FENETRE_LIVE = 52;

// Photos d'articles de presse : dossier servi statiquement (voir express.static
// plus bas), cree au demarrage s'il n'existe pas encore (absent du depot). Meme
// logique DATA_DIR que database.js : sur Railway, doit vivre sur le volume
// persistant, sinon les photos uploadees disparaitraient a chaque redeploiement.
const DOSSIER_DONNEES = process.env.DATA_DIR || __dirname;
const DOSSIER_UPLOADS_PRESSE = path.join(DOSSIER_DONNEES, 'uploads', 'presse');
fs.mkdirSync(DOSSIER_UPLOADS_PRESSE, { recursive: true });

const uploadPresse = multer({
    storage: multer.diskStorage({
        destination: DOSSIER_UPLOADS_PRESSE,
        filename: function (req, file, cb) {
            const extension = path.extname(file.originalname).toLowerCase();
            cb(null, Date.now() + '-' + crypto.randomBytes(6).toString('hex') + extension);
        }
    }),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: function (req, file, cb) {
        const autorises = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
        if (!autorises.includes(file.mimetype)) {
            return cb(new Error('Format d\'image non supporté (jpg, png, webp ou gif uniquement).'));
        }
        cb(null, true);
    }
});

// Avatar personnalise d'un joueur reel (rectangle, remplace l'icone generique
// icone-joueur.png/icone-joueuse.png sur joueur.html/adversaire.html quand present) -
// meme dossier de stockage statique + meme logique DATA_DIR que les photos de
// Presse ci-dessus.
const DOSSIER_UPLOADS_AVATARS = path.join(DOSSIER_DONNEES, 'uploads', 'avatars');
fs.mkdirSync(DOSSIER_UPLOADS_AVATARS, { recursive: true });

const uploadAvatar = multer({
    storage: multer.diskStorage({
        destination: DOSSIER_UPLOADS_AVATARS,
        filename: function (req, file, cb) {
            const extension = path.extname(file.originalname).toLowerCase();
            cb(null, Date.now() + '-' + crypto.randomBytes(6).toString('hex') + extension);
        }
    }),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: function (req, file, cb) {
        const autorises = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
        if (!autorises.includes(file.mimetype)) {
            return cb(new Error('Format d\'image non supporté (jpg, png, webp ou gif uniquement).'));
        }
        cb(null, true);
    }
});

// Tant qu'aucune cle Resend n'est configuree (.env), le reste du jeu doit
// continuer a fonctionner normalement - seul l'envoi du mail de reinitialisation
// est indisponible (le constructeur Resend() plante sinon des le demarrage).
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const SITE_URL = process.env.SITE_URL || 'http://localhost:3000';

const app = express();
const PORT = process.env.PORT || 3000;

// Necessaire derriere le proxy/edge de Railway : sans ca, req.secure vaut toujours
// false (le cookie de session ne passerait jamais en HTTPS-only) et req.ip renvoie
// l'IP interne du proxy plutot que la vraie IP du visiteur (casse la regle anti-
// doublon "1 compte par IP" a l'inscription).
app.set('trust proxy', 1);

// --- Copie de test privee (2026-09-11, demande explicite de l'utilisateur) ---
// Cette meme base de code (server.js) tourne aussi sur une 2e instance Railway,
// une copie figee de la prod pour faire des essais/simulations sans jamais
// toucher au vrai jeu. Toute la difference de comportement passe par des
// variables d'environnement (jamais un fichier separe) :
//   - STAGING=1 : cette instance EST la copie de test - force l'avancement
//     automatique a l'arret a chaque demarrage (voir plus bas, apres que `db`
//     soit disponible) et active l'endpoint de synchronisation entrante.
//   - BASIC_AUTH_USER / BASIC_AUTH_PASS : quand les deux sont definies, TOUT le
//     site (avant meme la page de connexion) exige une authentification HTTP
//     Basic - pensee pour la copie de test, jamais definie sur la prod.
//   - STAGING_SYNC_SECRET : jeton partage entre les 2 instances, verifie sur
//     les 2 bouts de la synchronisation (jamais logge, jamais renvoye au client).
//   - SOURCE_SNAPSHOT_URL (sur la copie) : URL interne (reseau prive Railway) de
//     l'instance prod pour recuperer un instantane de sa base.
//   - STAGING_SYNC_URL (sur la prod) : URL interne de la copie a prevenir des
//     qu'une semaine vient de s'ecouler (executerAvancementSemaine).
const MODE_STAGING = process.env.STAGING === '1';
const STAGING_SYNC_SECRET = process.env.STAGING_SYNC_SECRET || '';

// Prevenu la copie de test qu'une semaine vient de s'ecouler (fire-and-forget,
// jamais attendu par l'appelant - la prod ne doit jamais ralentir pour ca). Ne
// fait rien si STAGING_SYNC_URL n'est pas configuree (cas normal sur la prod tant
// que la copie de test n'existe pas encore, ou sur la copie elle-meme).
function notifierCopieDeTest() {
    const url = process.env.STAGING_SYNC_URL;
    if (!url) return;
    fetch(url, { method: 'POST', headers: { 'X-Sync-Secret': STAGING_SYNC_SECRET } })
        .catch(function (err) { console.error('[staging] echec notification :', err.message); });
}

function secretSyncValide(req) {
    if (!STAGING_SYNC_SECRET) return false;
    const fourni = String(req.headers['x-sync-secret'] || '');
    const a = Buffer.from(fourni);
    const b = Buffer.from(STAGING_SYNC_SECRET);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

const BASIC_AUTH_USER = process.env.BASIC_AUTH_USER || '';
const BASIC_AUTH_PASS = process.env.BASIC_AUTH_PASS || '';
if (BASIC_AUTH_USER && BASIC_AUTH_PASS) {
    app.use(function (req, res, next) {
        const entete = String(req.headers.authorization || '');
        const [schema, encode] = entete.split(' ');
        if (schema === 'Basic' && encode) {
            const decode = Buffer.from(encode, 'base64').toString('utf8');
            const sep = decode.indexOf(':');
            const utilisateur = Buffer.from(sep === -1 ? decode : decode.slice(0, sep));
            const motDePasse = Buffer.from(sep === -1 ? '' : decode.slice(sep + 1));
            const attenduU = Buffer.from(BASIC_AUTH_USER);
            const attenduP = Buffer.from(BASIC_AUTH_PASS);
            const okU = utilisateur.length === attenduU.length && crypto.timingSafeEqual(utilisateur, attenduU);
            const okP = motDePasse.length === attenduP.length && crypto.timingSafeEqual(motDePasse, attenduP);
            if (okU && okP) return next();
        }
        res.set('WWW-Authenticate', 'Basic realm="Espace de test prive"');
        return res.status(401).send('Authentification requise.');
    });
}

app.use(cookieParser());

// Mode maintenance (2026-09-11, urgence pendant la reparation des tournois
// simules trop tot) : quand jeu_etat.maintenance = 1, seul le compte admin dont
// le pseudo est "Rowdy" garde l'acces - tout le reste (pages HTML statiques
// comprises, pas seulement l'API) voit une reponse de maintenance. Doit tourner
// AVANT express.static (sinon les pages/CSS/JS restent servis normalement a tout
// le monde) et donc juste apres cookieParser (seul prerequis : lire le cookie de
// session), bien avant le middleware authentifier plus bas qui ne couvre que
// /api/*.
const CHEMINS_MAINTENANCE_AUTORISES = ['/connexion.html', '/style.css', '/ball.png', '/court.jpg', '/favicon.ico'];
app.use(function (req, res, next) {
    const etat = db.prepare('SELECT maintenance FROM jeu_etat WHERE id = 1').get();
    if (!etat || !etat.maintenance) return next();

    const token = req.cookies.session_token;
    let userId = null;
    if (token) {
        const session = db.prepare('SELECT user_id, date_expiration FROM sessions WHERE token = ?').get(token);
        if (session && new Date(session.date_expiration) > new Date()) userId = session.user_id;
    }
    if (userId) {
        const user = db.prepare('SELECT pseudo, role FROM users WHERE id = ?').get(userId);
        if (user && user.role === 'admin' && user.pseudo && user.pseudo.toLowerCase() === 'rowdy') return next();
    }

    if (req.path === '/api/connexion' && req.method === 'POST') return next();
    // Synchronisation prod -> copie de test : doit fonctionner meme si la prod est
    // en maintenance (protegee par son propre secret, secretSyncValide, pas par la
    // session) - sinon la copie de test resterait bloquee sur une vieille version
    // tant que la maintenance n'est pas desactivee.
    if (req.path === '/api/interne/snapshot-db') return next();
    if (CHEMINS_MAINTENANCE_AUTORISES.includes(req.path)) return next();

    if (req.path.startsWith('/api/')) {
        return res.status(503).json({ error: 'Le site est actuellement en maintenance. Reessayez un peu plus tard.' });
    }
    res.status(503).send(`<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>Maintenance — Tennis Web Manager</title>
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>body{font-family:sans-serif;background:#10151c;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center;padding:24px;}
div{max-width:480px;}h1{font-size:1.6rem;}p{color:#8B98A5;}</style></head>
<body><div><h1>Site en maintenance</h1><p>Tennis Web Manager est temporairement indisponible pour une intervention technique. Merci de revenir un peu plus tard.</p></div></body></html>`);
});

// Proposition de refonte graphique a l'adresse cachee /abcef/ (2026-12-17, demande
// utilisateur) : memes pages et memes API, habillage different (refonte/routeur.js).
app.use(require('./refonte/routeur')(__dirname));
// Maquettes des prochaines nouveautes visuelles a l'adresse cachee /wxyz/ (2027-01-01), donnees figees.
app.use(require('./wxyz/routeur')());
app.use('/uploads', express.static(path.join(DOSSIER_DONNEES, 'uploads')));
// Page publique de presentation du projet "moteur point par point" (2026-11-06) :
// adresse courte sans .html, + la variante avec la faute de frappe donnee au depart.
app.get(['/proposition-point-par-point', '/proposiiton-point-par-point'], function (req, res) {
    res.sendFile(path.join(__dirname, 'proposition-point-par-point.html'));
});
// Resultats de la simulation des styles sur un Grand Chelem (2026-12-30) : page publique, adresse courte.
app.get('/simulation-par-style', function (req, res) {
    res.sendFile(path.join(__dirname, 'simulation-par-style.html'));
});
// Meme simulation avec le moteur actuel des matchs (tirage par jeu), 2026-12-30.
app.get('/simulation-par-style-tirage-par-jeu', function (req, res) {
    res.sendFile(path.join(__dirname, 'simulation-par-style-tirage-par-jeu.html'));
});
// Fonds d'ecran du calendrier de l'Avent (2026-11-26) : servis seulement au coach
// qui a debloque le fond (cosmetiques 'fond:<code>'), jamais en acces libre.
// Lien signe (10 min) pour l'appli : le navigateur du telephone qui telecharge n'a
// pas la session de l'appli. Signature HMAC avec une cle tiree au demarrage.
const CLE_LIENS_FONDS = require('crypto').randomBytes(32);
function signerLienFond(userId, fichier, expire) {
    return require('crypto').createHmac('sha256', CLE_LIENS_FONDS).update(userId + '|' + fichier + '|' + expire).digest('base64url');
}
app.get('/avent/fonds/:fichier', function (req, res) {
    const m = /^(terre|nuit|indoor|givre|appli)-(telephone|ordinateur)\.png$/.exec(req.params.fichier);
    if (!m) return res.status(404).end();
    let userId = null;
    const token = req.cookies.session_token;
    const session = token ? db.prepare('SELECT user_id, date_expiration FROM sessions WHERE token = ?').get(token) : null;
    if (session && new Date(session.date_expiration) >= new Date()) userId = session.user_id;
    if (!userId && req.query.u && req.query.e && req.query.s) {
        const expire = Number(req.query.e);
        const attendu = signerLienFond(Number(req.query.u), req.params.fichier, expire);
        if (expire > Date.now() && String(req.query.s) === attendu) userId = Number(req.query.u);
    }
    if (!userId) return res.status(401).send('Connecte-toi pour télécharger ce fond d\'écran.');
    const possede = db.prepare('SELECT 1 FROM cosmetiques WHERE user_id = ? AND code = ?').get(userId, 'fond:' + m[1]);
    if (!possede) return res.status(403).send('Ce fond d\'écran se débloque dans le calendrier de l\'Avent.');
    res.set('Cache-Control', 'private, max-age=86400');
    res.download(path.join(__dirname, 'avent', 'fonds', req.params.fichier), 'TWM-' + req.params.fichier);
});
// Photos des cartes Moment (2026-12-03) : une image absente ne doit pas etre gardee en
// memoire par le navigateur (sinon, demandee pendant un redeploiement, elle reste
// « introuvable » des heures et la carte affiche le trophee de secours).
// Web app (2026-12-04, patch de Yann) : la meme appli que sur Android, installable sur
// l'ecran d'accueil de l'iPhone sans App Store, utilisable hors connexion. Dossier construit
// dans le depot de l'appli (npm run construire-web) puis copie dans appli-web-dist/.
app.use('/appli', require('./appli-web/routeur')({ dossier: path.join(__dirname, 'appli-web-dist') }));
// Telechargement de l'appli Android (2026-12-19, case 25 du calendrier de l'Avent + page
// application.html) : une adresse FIXE du site, valable en permanence. Les liens de build
// Expo expirent au bout de 14 jours : l'APK est donc depose comme fichier d'une « Release »
// GitHub du depot du site, et .../releases/latest/download/... suit toujours la plus recente.
// Nouvel APK : creer une nouvelle Release avec un fichier du meme nom (ou regler APK_URL).
const APK_URL_DEFAUT = 'https://github.com/rod1102/tenniswebmanager/releases/latest/download/tennis-web-manager.apk';
app.get('/telecharger-apk', function (req, res) {
    res.set('Cache-Control', 'no-store').redirect(302, process.env.APK_URL || APK_URL_DEFAUT);
});
app.use('/moments', express.static(path.join(__dirname, 'moments')), function (req, res) {
    res.set('Cache-Control', 'no-store').status(404).end();
});
// Fichiers publics du site (2026-12-17, faille corrigee) : le dossier du projet
// contient aussi la base de donnees (data/ en production, volume Railway) et le code
// du serveur. Avant, express.static(__dirname) servait TOUT, base comprise. Seuls les
// fichiers listes ici sont servis ; tout le reste repond 404.
const JS_PUBLICS = ['avent', 'cadeaux', 'cloche', 'collection', 'confettis', 'cosmetiques', 'echanges', 'retour', 'sondage', 'theme-saison'];
function estFichierPublic(chemin) {
    let p;
    try { p = path.posix.normalize(decodeURIComponent(chemin).replace(/\\/g, '/')); } catch (e) { return false; }
    if (p === '/') return true;
    const js = /^\/([\w-]+)\.js$/.exec(p);
    if (js) return JS_PUBLICS.includes(js[1]);
    if (/^\/[\w-]+\.(html|css|png|jpe?g|svg|ico|webp|txt|xml)$/.test(p)) return true;
    return /^\/refonte\/nouveautes\/[\w-]+\.(js|css|webp|txt)$/.test(p) || /^\/refonte\/(cadre|refonte|forum|semaine|tenue|perso3d|seed3d)\.(css|js)$/.test(p) || p === '/refonte/drapeaux.woff2' || /^\/videos\/[\w-]+\.(mp4|webm|jpe?g|png)$/.test(p) || /^\/modeles\/[\w-]+\.glb$/.test(p);
}
// Releve des lenteurs (2026-12-19, pages jugees lentes par l'utilisateur) : toute requete
// de plus de 500 ms est notee dans le journal ([lent]), avec le nombre de requetes en
// cours a ce moment-la ; et un blocage du serveur de plus de 300 ms ([bloque]) aussi —
// better-sqlite3 etant synchrone, un gros calcul fait attendre TOUTES les pages.
let requetesEnCours = 0;
app.use(function (req, res, next) {
    const debut = process.hrtime.bigint();
    requetesEnCours++;
    let fini = false;
    const fin = () => {
        if (fini) return;
        fini = true;
        requetesEnCours--;
        const ms = Number(process.hrtime.bigint() - debut) / 1e6;
        if (ms > 500) console.log(`[lent] ${req.method} ${req.path} ${Math.round(ms)} ms (${res.statusCode}, ${requetesEnCours} autres en cours)`);
    };
    res.on('finish', fin);
    res.on('close', fin);
    next();
});
{
    let attendu = Date.now() + 1000;
    setInterval(() => {
        const retard = Date.now() - attendu;
        if (retard > 300) console.log(`[bloque] serveur occupe ${retard} ms`);
        attendu = Date.now() + 1000;
    }, 1000).unref();
}
// Presse deja remplie par le serveur + sitemap avec les articles (referencement, 2027-01-01).
app.use(require('./presse-publique')({
    racine: __dirname,
    lireArticles: () => db.prepare(SELECT_ARTICLE + ' ORDER BY ap.id DESC').all().map(formaterArticle),
    lireArticle: id => { const a = db.prepare(SELECT_ARTICLE + ' WHERE ap.id = ?').get(id); return a ? formaterArticle(a) : null; }
}));
const statiqueSite = express.static(__dirname);
app.use(function (req, res, next) {
    return estFichierPublic(req.path) ? statiqueSite(req, res, next) : next();
});
app.use(express.json());

const DUREE_SESSION_MS = 30 * 24 * 60 * 60 * 1000; // 30 jours

function creerSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    const expiration = new Date(Date.now() + DUREE_SESSION_MS).toISOString();
    db.prepare('INSERT INTO sessions (token, user_id, date_expiration) VALUES (?, ?, ?)').run(token, userId, expiration);
    return token;
}

function poserCookieSession(req, res, token) {
    res.cookie('session_token', token, {
        httpOnly: true,
        secure: req.secure,
        sameSite: 'lax',
        maxAge: DUREE_SESSION_MS,
        path: '/'
    });
}

// Routes qui doivent rester joignables sans etre connecte (connexion/inscription
// elles-memes, mot de passe oublie, et les quelques lectures publiques deja
// utilisees par index.html/statistiques.html/presse.html avant/sans connexion).
function estRoutePublique(req) {
    if (req.method === 'POST') {
        return ['/api/inscription', '/api/connexion', '/api/deconnexion', '/api/mot-de-passe-oublie', '/api/reinitialiser-mot-de-passe',
            '/api/interne/synchroniser'].includes(req.path);
    }
    if (req.method === 'GET') {
        if (['/api/semaine', '/api/public/tournois-en-cours', '/api/public/classement', '/api/annuaire/coachs',
            '/api/presse', '/api/presse/options-liens', '/api/statistiques/confrontations',
            '/api/statistiques/almanach', '/api/statistiques/records', '/api/statistiques/pantheon',
            '/api/annonce', '/api/interne/snapshot-db', '/api/cosmetiques/equipes', '/api/public/tournois-drapeaux', '/api/nouveautes/resultats'].includes(req.path)) {
            return true;
        }
        if (req.path.startsWith('/api/annuaire/joueurs/')) return true;
        // Acces en lecture seule du bot Discord de la communaute (2026-12-17).
        if (req.path.startsWith('/api/bot/')) return true;
        if (/^\/api\/presse\/\d+$/.test(req.path)) return true;
        return false;
    }
    return false;
}

// Seule source de verite pour l'identite de l'appelant desormais (req.userId) -
// remplace le userId envoye en clair par le client a chaque appel, jamais verifie
// avant ce chantier (2026-08-11).
function authentifier(req, res, next) {
    if (!req.path.startsWith('/api/')) return next();
    if (estRoutePublique(req)) return next();

    const token = req.cookies.session_token;
    if (!token) return res.status(401).json({ error: 'Non connecte.' });

    const session = db.prepare('SELECT user_id, date_expiration FROM sessions WHERE token = ?').get(token);
    if (!session || new Date(session.date_expiration) < new Date()) {
        if (session) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
        res.clearCookie('session_token', { path: '/' });
        return res.status(401).json({ error: 'Session expiree, reconnecte-toi.' });
    }

    req.userId = session.user_id;
    noterVisite(session.user_id);
    next();
}
// Derniere visite d'un coach (2026-12-18) : ecrite au plus une fois par heure et par coach.
const visitesNotees = new Map();
function noterVisite(userId) {
    const maintenant = Date.now();
    if (maintenant - (visitesNotees.get(userId) || 0) < 3600000) return;
    visitesNotees.set(userId, maintenant);
    try { db.prepare("UPDATE users SET derniere_visite = datetime('now') WHERE id = ?").run(userId); } catch (e) { /* jamais bloquant */ }
}
// Coachs absents depuis plus d'un mois : ni visite notee, ni connexion (session creee) depuis 30 jours.
// Avant le 2026-12-18 seules les connexions etaient datees (une session dure 30 jours).
function coachsAbsentsUnMois() {
    return new Set(db.prepare(`
        SELECT u.id FROM users u
        WHERE COALESCE(u.supprime, 0) = 0
          AND COALESCE(u.derniere_visite, '') < datetime('now', '-30 days')
          AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.date_creation >= datetime('now', '-30 days'))
    `).all().map(function (r) { return r.id; }));
}

// Mises a jour de l'appli mobile servies par le site (2026-11-25, module fourni par
// Yann, maj-appli/routeur.js) : protocole Expo Updates, interroge par l'appli sans
// session -> branche AVANT authentifier. Publications dans app-updates/ (versionne
// dans le depot, donc conserve a chaque deploiement).
app.use('/api/app-mises-a-jour', require('./maj-appli/routeur')({
    dossier: path.join(__dirname, 'app-updates'),
    urlPublique: 'https://www.tenniswebmanager.com/api/app-mises-a-jour'
}));

app.use(authentifier);

const BUDGET_POINTS = 120;
// Plafond d'une competence en progression (repartition d'XP) : 103 depuis le
// 2026-11-26 (demande explicite de l'utilisateur ; 102 depuis le 2026-10-21, 100
// avant). La creation reste a 100 max par competence (competencesValides).
const MAX_COMPETENCE = 103;
const COMPETENCES = ['service', 'retour', 'coup_droit_revers', 'effet', 'volee', 'deplacement', 'puissance', 'resistance'];

// Budget de competences d'un personnage cree en cours de saison (ancien modele du
// 2026-08-28 : +4 pts par semaine ecoulee ; nouveau modele 2026-09-02, demande
// explicite de l'utilisateur). Le budget vaut 120 + un ACCUMULATEUR
// (jeu_etat.budget_creation_accumule) qui grandit chaque semaine de tournoi de 70 %
// de la moyenne des XP reellement distribues cette semaine-la (entrainement +
// tournoi + tout, via journal_semaine_joueur.xp_credite) aux joueurs reels ENCORE
// ACTIFS - la mecanique d'accumulation vit dans executerAvancementSemaine. Un
// joueur reel dont les SEMAINES_INACTIVITE_EXCLUSION dernieres semaines creditees
// sont TOUTES "afk" (coach qui ne planifie plus rien) est exclu de la moyenne.
// A chaque entree en Pre-saison, l'accumulateur ne repart PAS de zero : il passe a
// la moulinette (meme formule que celle des joueurs, `moulinetteDeLaValeur`) pour
// donner la valeur de depart de la saison suivante - progression conservee d'une
// saison a l'autre, mais rabotee si elle a trop gonfle (demande explicite de
// l'utilisateur, 2026-09-02). En Pre-saison / Semaine 0, on renvoie directement 120.
const RATIO_BUDGET_RATTRAPAGE = 0.70;
const SEMAINES_INACTIVITE_EXCLUSION = 3;

// Meme rabotage que la moulinette d'intersaison des joueurs (cf.
// appliquerMoulinettePourJoueur) : cible = ((V - 200) / 2.5) + 120, appliquee
// seulement si elle abaisse V (jamais d'augmentation), plancher a 0.
function moulinetteDeLaValeur(v) {
    if (!(v > 0)) return 0;
    const cible = ((v - 200) / 2.5) + 120;
    return cible < v ? Math.max(0, Math.floor(cible)) : v;
}

// Un joueur reel est "actif" tant que ses SEMAINES_INACTIVITE_EXCLUSION dernieres
// semaines creditees ne sont pas toutes "afk". Trop peu de recul (personnage tout
// juste valide) = considere actif.
function joueurReelActif(playerId) {
    const rows = db.prepare(`
        SELECT action_prevue FROM journal_semaine_joueur
        WHERE player_id = ?
        ORDER BY semaine DESC
        LIMIT ?
    `).all(playerId, SEMAINES_INACTIVITE_EXCLUSION);
    if (rows.length < SEMAINES_INACTIVITE_EXCLUSION) return true;
    return !rows.every(function (r) { return r.action_prevue === 'afk'; });
}

function budgetActuelCompetences() {
    const etat = db.prepare('SELECT semaine_actuelle, budget_creation_accumule FROM jeu_etat WHERE id = 1').get();
    const phase = phaseDeSemaine(etat.semaine_actuelle);
    if (phase.type !== 'tournoi') return BUDGET_POINTS;
    return BUDGET_POINTS + Math.round(etat.budget_creation_accumule || 0);
}
const DISPOSITIONS = ['adversite', 'coupeur_de_tetes', 'dernier_carre', 'premiers_tours', 'sang_froid', 'indoor', 'rivalite'];
const STYLES_JEU = ['sprinter', 'prudence', 'en_avant', 'marathonien', 'mental_acier', 'reperage', 'aucun'];
const BUDGET_DISPOSITIONS = 12;
const MAX_PAR_DISPOSITION = 5;             // plafond a la CREATION uniquement
const MAX_PAR_DISPOSITION_ABSOLU = 10;     // plafond dur, jamais depassable (gains d'intersaison / Coaching mental inclus)
const MAX_TOTAL_DISPOSITIONS = 30;         // plafond dur sur la somme des 7 dispositions
const SURFACES = ['dur', 'terre', 'herbe'];
const ACTIONS_VALIDES = ['repos', 'generique', 'surface_dur', 'surface_terre', 'surface_herbe', 'coaching_mental'];

function formeMax(usure) {
    return Math.min(100, (100 - usure / 10) + 3);
}

// Malus de niveau de jeu selon la condition physique du joueur (PDF) : aucun en
// pleine forme, -50 fatigue, -100 diminue. Un joueur blesse ne simule jamais de
// match (forfait immediat), donc jamais concerne par ce malus.
function malusCondition(condition) {
    if (condition === 'fatigue') return 50;
    if (condition === 'diminue') return 100;
    return 0;
}

// Perte aleatoire d'1 point parmi les 8 competences techniques deja non-nulles,
// appliquee quand la condition d'un joueur se degrade reellement pendant un match
// (PDF : "parmi les competences deja remplies, une perd 1 point tire au sort").
function appliquerPerteCaracteristique(playerId) {
    const player = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
    if (!player) return;
    const candidates = COMPETENCES.filter(function (c) { return player[c] > 0; });
    if (candidates.length === 0) return;
    const cle = candidates[Math.floor(Math.random() * candidates.length)];
    db.prepare(`UPDATE players SET ${cle} = ${cle} - 1 WHERE id = ?`).run(playerId);
}

// Degradation de la condition (En forme -> Fatigue -> Diminue -> Blesse), regle
// exacte du PDF : par jeu joue, probabilite en pour mille = 10 (si plus d'energie)
// + (80 - forme) si forme < 80. Si le tirage reussit et forme < 60, saut direct a
// "Blesse" quel que soit l'etat courant. forme/points_energie doivent etre les
// valeurs AVANT le match (constantes pendant tout le match), pas les valeurs deja
// mises a jour post-match - seule la CONDITION evolue reellement en cours de match
// desormais (voir tirageDegradationJeu, appele depuis simulerMatch).
const CONDITION_ORDRE = ['en_forme', 'fatigue', 'diminue', 'blesse'];

// Tirage de degradation pour UN SEUL jeu (remplace l'ancien degraderCondition, qui
// bouclait "a l'aveugle" APRES le match sans jamais savoir a quel jeu precis la
// degradation avait eu lieu - desormais appele depuis l'interieur de simulerMatch,
// jeu par jeu, ce qui permet a la fois d'inserer l'alerte au bon endroit dans le
// teletexte ET de degrader le niveau de jeu pour le reste du match, comme prevu par
// le reglement (demande explicite de l'utilisateur, 2026-08-21).
function tirageDegradationJeu(condition, forme, pointsEnergie) {
    const chancePourMille = (pointsEnergie <= 0 ? 10 : 0) + (forme < 80 ? (80 - forme) : 0);
    if (chancePourMille <= 0) return condition;
    if (Math.random() * 1000 >= chancePourMille) return condition;
    if (forme < 60) return 'blesse';
    const index = CONDITION_ORDRE.indexOf(condition);
    return CONDITION_ORDRE[Math.min(index + 1, CONDITION_ORDRE.length - 1)];
}

// "Le kine est intervenu pendant CE match" = la condition s'est reellement degradee
// entre le debut et la fin de ce match precis (pas juste "il etait deja diminue en
// arrivant"). Un forfait blessure n'appelle jamais degraderCondition (aucune
// simulation n'a lieu), donc n'est jamais marque comme une degradation "pendant" le match.
function conditionSestDegradee(avant, apres) {
    return CONDITION_ORDRE.indexOf(apres) > CONDITION_ORDRE.indexOf(avant || 'en_forme');
}

// Anti-doublon de comptes : 1 seul compte par adresse IP, sans exception pour
// localhost (choix explicite de l'utilisateur, plus strict que "1 personne = 1
// compte" habituel puisque ca s'applique aussi en dev/local).
const LIMITE_COMPTES_PAR_IP = 1;

// Exceptions ponctuelles : certaines IP ont droit a plus d'un compte (foyers
// partages, etc.). Deux facons de declarer une exception :
//   - IP_LIMITES_EXPLICITES : IP en clair -> limite (si on connait l'IP)
//   - IP_LIMITE_PAR_COMPTE : "l'IP d'inscription du compte users.id = X" -> limite,
//     resolue a la volee (pratique quand on ne connait que le compte, pas l'IP ;
//     l'exception s'eteint d'elle-meme si le compte est supprime)
// 2026-09-09, demande explicite de l'utilisateur : l'IP depuis laquelle "Mirat"
// (users.id = 46) s'est inscrit a droit a 4 comptes.
// 2026-09-16, demande explicite de l'utilisateur : autre IP liee a Mirat, meme
// limite de 4 comptes.
const IP_LIMITES_EXPLICITES = {
    '185.24.186.195': 4,
};
const IP_LIMITE_PAR_COMPTE = {
    46: 4,
};

function limiteComptesPourIp(ip) {
    if (!ip) return LIMITE_COMPTES_PAR_IP;
    if (IP_LIMITES_EXPLICITES[ip]) return IP_LIMITES_EXPLICITES[ip];
    for (const userIdStr of Object.keys(IP_LIMITE_PAR_COMPTE)) {
        const ref = db.prepare('SELECT ip_inscription FROM users WHERE id = ?').get(Number(userIdStr));
        if (ref && ref.ip_inscription && ref.ip_inscription === ip) return IP_LIMITE_PAR_COMPTE[userIdStr];
    }
    return LIMITE_COMPTES_PAR_IP;
}

// Determination de la vraie IP du visiteur derriere le proxy de Railway.
//
// Historique : "trust proxy: 1" + req.ip renvoyait un hop interne Railway,
// identique pour tout le monde, bloquant toutes les inscriptions des le 2e compte
// (bug 2026-08-17). Le repli "premier maillon de X-Forwarded-For" a corrige ce
// cas-la mais reste fragile : l'ordre des maillons de X-Forwarded-For n'est pas
// garanti cote Railway (parfois une IP d'infra se retrouve en tete), ce qui
// provoquait des "Limite IP atteinte" a tort, une fois sur deux (bug 2026-08-29).
//
// On prefere donc l'en-tete a VALEUR UNIQUE que le proxy Envoy de Railway pose
// lui-meme (x-envoy-external-address = adresse du client direct), puis
// cf-connecting-ip si un jour le trafic repasse par Cloudflare, et enfin
// seulement le 1er maillon de X-Forwarded-For, puis req.ip (dev local).
function ipReelle(req) {
    const candidat = req.headers['x-envoy-external-address']
        || req.headers['cf-connecting-ip']
        || (req.headers['x-forwarded-for'] || '').split(',')[0]
        || req.ip
        || '';
    // Normalise "::ffff:1.2.3.4" (IPv4 encapsule en IPv6) -> "1.2.3.4" pour que le
    // meme visiteur ne compte pas comme 2 IP differentes selon la connexion.
    return candidat.trim().replace(/^::ffff:/i, '');
}

// Le pseudo de coach est l'identite publique unique d'un compte : deux coachs ne
// peuvent pas porter le meme (comparaison insensible a la casse). Verifie a
// l'inscription ET a l'edition du profil (exclureUserId = le compte en cours
// d'edition, pour qu'il puisse re-soumettre son propre pseudo inchange).
function pseudoDejaPris(pseudo, exclureUserId) {
    const ligne = exclureUserId
        ? db.prepare('SELECT id FROM users WHERE pseudo = ? COLLATE NOCASE AND id != ?').get(pseudo, exclureUserId)
        : db.prepare('SELECT id FROM users WHERE pseudo = ? COLLATE NOCASE').get(pseudo);
    return !!ligne;
}

// Doublons herites d'avant la verification d'unicite (2026-09-04) : deux comptes
// peuvent encore partager le meme pseudo aujourd'hui. Regle de depart tranchee
// par l'utilisateur : le compte le plus ANCIEN (id le plus bas, AUTOINCREMENT
// donc toujours dans l'ordre de creation) garde le pseudo sans etre derange ;
// seul(s) le(s) compte(s) plus recent(s) partageant ce pseudo sont bloques par
// la popup jusqu'a ce qu'ils en choisissent un autre.
function pseudoEnConflitPourUtilisateur(userId) {
    const user = db.prepare('SELECT pseudo FROM users WHERE id = ?').get(userId);
    if (!user || !user.pseudo) return false;
    const doublons = db.prepare('SELECT id FROM users WHERE pseudo = ? COLLATE NOCASE').all(user.pseudo);
    if (doublons.length < 2) return false;
    const plusAncienId = Math.min.apply(null, doublons.map(function (d) { return d.id; }));
    return plusAncienId !== Number(userId);
}

app.post('/api/inscription', (req, res) => {
    try {
        const { password, pseudo } = req.body;
        // Normalise l'e-mail des la creation (espaces + minuscules) : coherent avec
        // /api/connexion et /api/mot-de-passe-oublie, qui comparent desormais sans
        // tenir compte de la casse - stocker directement en minuscules evite en plus
        // tout doublon "Nom@x.fr" / "nom@x.fr" a l'inscription.
        const email = String(req.body.email || '').trim().toLowerCase();

        if (!email || !password) {
            return res.status(400).json({ error: 'Email et mot de passe requis.' });
        }
        const pseudoNettoye = (pseudo || '').trim();
        if (!pseudoNettoye) {
            return res.status(400).json({ error: 'Le pseudo de coach est obligatoire.' });
        }
        if (password.length < 8) {
            return res.status(400).json({ error: 'Le mot de passe doit faire au moins 8 caracteres.' });
        }

        const existing = db.prepare('SELECT id FROM users WHERE TRIM(email) = ? COLLATE NOCASE').get(email);
        if (existing) {
            return res.status(409).json({ error: 'Un compte existe deja avec cet email.' });
        }
        if (pseudoDejaPris(pseudoNettoye, null)) {
            return res.status(409).json({ error: 'Ce pseudo de coach est deja pris, choisis-en un autre.' });
        }

        const ip = ipReelle(req);
        const nbComptesIp = db.prepare('SELECT COUNT(*) AS n FROM users WHERE ip_inscription = ?').get(ip).n;
        if (nbComptesIp >= limiteComptesPourIp(ip)) {
            return res.status(409).json({ error: 'Limite IP atteinte : un compte a deja ete cree depuis cette connexion (un seul compte par personne).' });
        }

        const passwordHash = bcrypt.hashSync(password, 10);
        const result = db.prepare('INSERT INTO users (email, password_hash, ip_inscription, pseudo) VALUES (?, ?, ?, ?)').run(email, passwordHash, ip, pseudoNettoye);

        poserCookieSession(req, res, creerSession(result.lastInsertRowid));
        res.json({ success: true, userId: result.lastInsertRowid });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

function competencesValides(joueur, budget) {
    let total = 0;
    for (const cle of COMPETENCES) {
        const valeur = Number(joueur[cle]);
        if (!Number.isFinite(valeur) || valeur < 0 || valeur > 100) {
            return false;
        }
        total += valeur;
    }
    return total === budget;
}

function dispositionsValides(joueur) {
    let total = 0;
    for (const cle of DISPOSITIONS) {
        const valeur = Number(joueur['disp_' + cle]);
        if (!Number.isFinite(valeur) || valeur < 0 || valeur > MAX_PAR_DISPOSITION) {
            return false;
        }
        total += valeur;
    }
    return total === BUDGET_DISPOSITIONS;
}

// Lettres (accents compris), espaces, apostrophes et tirets uniquement - meme jeu
// de caracteres que celui deja suppose par capitaliserPrenom/formaterNom partout
// ailleurs dans le jeu. Rejette chiffres, caracteres speciaux, chaine vide/blanche.
const MAX_LONGUEUR_NOM = 20;
function nomValide(texte) {
    return /^\p{L}+([\s'-]\p{L}+)*$/u.test((texte || '').trim());
}
function nomTropLong(texte) {
    return (texte || '').trim().length > MAX_LONGUEUR_NOM;
}

// Age a la creation du personnage : borne a une fourchette de joueur de tennis
// professionnel plausible (demande explicite de l'utilisateur, 2026-09-05).
const AGE_MIN_CREATION = 15;
const AGE_MAX_CREATION = 39;
function ageValide(age) {
    const n = Number(age);
    return Number.isInteger(n) && n >= AGE_MIN_CREATION && n <= AGE_MAX_CREATION;
}

function calculerNiveau(joueur) {
    const total = COMPETENCES.reduce(function (somme, cle) { return somme + Number(joueur[cle]); }, 0);
    return Math.round((total / COMPETENCES.length) * 10) / 10;
}

// Un joueur avec une perte de disposition d'intersaison non resolue doit d'abord
// passer par /api/repartir-dispositions-perte avant toute autre action le concernant.
function aDesPertesDispositionsEnAttente(playerId) {
    const player = db.prepare('SELECT points_dispositions_a_retirer FROM players WHERE id = ?').get(playerId);
    return !!player && player.points_dispositions_a_retirer > 0;
}

// Meme principe pour la moulinette d'intersaison (regle PDF) : un joueur avec un
// budget de competences en attente de repartition doit d'abord passer par
// /api/joueurs/repartir-competences-moulinette avant toute autre action.
function aDesCompetencesARepartir(playerId) {
    const player = db.prepare('SELECT points_competences_a_repartir FROM players WHERE id = ?').get(playerId);
    return !!player && player.points_competences_a_repartir > 0;
}

// Valide les champs d'UN personnage (nom/age/competences/dispositions) - factorise
// pour /api/joueurs, qui peut avoir a valider soit la paire complete, soit un seul
// personnage manquant (cf. plus bas). Retourne un message d'erreur ou null.
function erreurValidationPersonnage(p, label, budgetCourant) {
    if (!nomValide(p.prenom) || !nomValide(p.nom)) {
        return 'Le prenom et le nom ' + label + ' ne peuvent contenir que des lettres, espaces, apostrophes ou tirets.';
    }
    if (nomTropLong(p.prenom) || nomTropLong(p.nom)) {
        return 'Le prenom et le nom sont limites a ' + MAX_LONGUEUR_NOM + ' caracteres chacun.';
    }
    if (!ageValide(p.age)) {
        return 'L age doit etre compris entre ' + AGE_MIN_CREATION + ' et ' + AGE_MAX_CREATION + ' ans.';
    }
    if (!competencesValides(p, budgetCourant)) {
        return 'Le total des competences ' + label + ' doit faire exactement ' + budgetCourant + ' points.';
    }
    if (!dispositionsValides(p)) {
        return 'Le total des dispositions ' + label + ' doit faire exactement ' + BUDGET_DISPOSITIONS + ' points.';
    }
    return null;
}

const insertPersonnage = db.prepare(`
    INSERT INTO players (
        user_id, type, prenom, nom, age, taille, nationalite, main_forte, statut,
        service, retour, coup_droit_revers, effet, volee, deplacement, puissance, resistance,
        niveau, points_energie, points_experience,
        surface_dur_automatismes, surface_terre_automatismes, surface_herbe_automatismes,
        disposition_adversite, disposition_coupeur_de_tetes, disposition_dernier_carre,
        disposition_premiers_tours, disposition_sang_froid, disposition_indoor, disposition_rivalite,
        date_creation
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'en_attente', ?, ?, ?, ?, ?, ?, ?, ?, ?, 50, 0, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?)
`);
function creerPersonnage(userId, type, p) {
    insertPersonnage.run(
        userId, type, p.prenom, p.nom, p.age, p.taille, p.nationalite, p.main,
        p.service, p.retour, p.coup_droit_revers, p.effet, p.volee, p.deplacement, p.puissance, p.resistance,
        calculerNiveau(p),
        p.disp_adversite, p.disp_coupeur_de_tetes, p.disp_dernier_carre,
        p.disp_premiers_tours, p.disp_sang_froid, p.disp_indoor, p.disp_rivalite,
        new Date().toISOString()
    );
}

// Arrivee d'un personnage sur le circuit (2026-11-24, demande explicite : "Joueur
// arrive en <mois annee> (S? - Semaine ?)" dans l'onglet Infos de sa fiche).
// Date exacte si players.date_creation existe (personnages crees depuis ce jour) ;
// sinon reconstituee : semaine de l'inscription du compte, mais jamais avant la
// veille de sa 1re ligne de journal (le journal d'une semaine est ecrit a l'ENTREE
// dans cette semaine) - les personnages des comptes anterieurs au reset beta du
// 2026-08-28 ont ete recrees apres. Date affichee = debut reel de cette semaine.
function arriveeJoueur(player) {
    // Ancres bidon (1970) ignorees : la semaine 55 de la prod en a une.
    const semaineALaDate = function (iso) {
        const r = db.prepare("SELECT semaine AS s FROM semaines_reelles WHERE debut_reel <= ? AND debut_reel >= '2000' ORDER BY debut_reel DESC, semaine DESC LIMIT 1").get(iso);
        return r && r.s ? r.s : null;
    };
    const debutValide = function (s) {
        const r = db.prepare("SELECT debut_reel FROM semaines_reelles WHERE semaine = ? AND debut_reel >= '2000'").get(s);
        return r ? r.debut_reel : null;
    };
    const versIso = function (t) {
        if (!t) return null;
        const d = new Date(String(t).indexOf('T') === -1 ? String(t).replace(' ', 'T') + 'Z' : t);
        return isNaN(d.getTime()) ? null : d.toISOString();
    };
    let semaine = null, date = null;
    const dateCreation = versIso(player.date_creation);
    if (dateCreation) {
        semaine = semaineALaDate(dateCreation);
        date = dateCreation;
    } else {
        const user = db.prepare('SELECT created_at FROM users WHERE id = ?').get(player.user_id);
        const dateCompte = versIso(user && user.created_at);
        const sCompte = dateCompte ? semaineALaDate(dateCompte) : null;
        const j = db.prepare('SELECT MIN(semaine) AS s FROM journal_semaine_joueur WHERE player_id = ?').get(player.id);
        const sJournal = j && j.s ? j.s - 1 : null;
        semaine = Math.max(sCompte || 0, sJournal || 0) || null;
        if (semaine) {
            date = debutValide(semaine) || debutValide(semaine + 1) || (semaine === sCompte ? dateCompte : null);
        }
    }
    if (!semaine) return null;
    const phase = phaseAffichee(semaine);
    return { date: date, saison: phase.numeroSaison, type: phase.type, positionSemaine: phase.positionSemaine || null };
}

app.post('/api/joueurs', (req, res) => {
    try {
        const userId = req.userId;
        const { joueur, joueuse } = req.body;

        // Garde-fou anti-doublon (2026-08-20) affine le 2026-09-05 : verifie desormais
        // par TYPE, pas juste "au moins un personnage existe" - un compte qui n'a par
        // accident (bug de creation non atomique corrige ce jour-la, ou refus admin
        // asymetrique d'un seul des deux) qu'UN SEUL des deux personnages doit pouvoir
        // creer uniquement celui qui manque, plutot que rester bloque a vie par ce
        // garde-fou (cas constate : un coach avec un joueur ATP valide, aucune joueuse).
        const typesExistants = db.prepare("SELECT DISTINCT type FROM players WHERE user_id = ?").all(userId).map(function (r) { return r.type; });
        const manqueJoueur = !typesExistants.includes('joueur');
        const manqueJoueuse = !typesExistants.includes('joueuse');
        if (!manqueJoueur && !manqueJoueuse) {
            return res.status(400).json({ error: 'Ce compte a deja ses deux personnages.' });
        }
        if (manqueJoueur && !joueur) {
            return res.status(400).json({ error: 'Il manque les infos du joueur.' });
        }
        if (manqueJoueuse && !joueuse) {
            return res.status(400).json({ error: 'Il manque les infos de la joueuse.' });
        }

        const budgetCourant = budgetActuelCompetences();
        if (manqueJoueur) {
            const err = erreurValidationPersonnage(joueur, 'du joueur', budgetCourant);
            if (err) return res.status(400).json({ error: err });
        }
        if (manqueJoueuse) {
            const err = erreurValidationPersonnage(joueuse, 'de la joueuse', budgetCourant);
            if (err) return res.status(400).json({ error: err });
        }

        // Un motif de refus eventuel ne concernait que la tentative precedente -
        // efface au moment ou une nouvelle soumission est faite.
        db.prepare('UPDATE users SET dernier_refus_motif = NULL, dernier_refus_date = NULL WHERE id = ?').run(userId);

        // Transaction : quand les deux personnages sont crees d'un coup, soit les
        // deux passent, soit aucun - une erreur entre les deux insert.run() ne doit
        // plus jamais laisser un personnage seul en base sans moyen de le completer.
        db.transaction(function () {
            if (manqueJoueur) creerPersonnage(userId, 'joueur', joueur);
            if (manqueJoueuse) creerPersonnage(userId, 'joueuse', joueuse);
        })();

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Renommage d'un personnage DEJA VALIDE, uniquement quand l'admin l'exige
// explicitement (users.renommage_requis_type, cf. database.js) - contrairement a la
// creation, ne touche a rien d'autre (stats/classement/historique intacts). Le motif
// d'affichage reste au coach jusqu'a ce que cette route reussisse, moment ou elle
// s'efface d'elle-meme. Demande explicite de l'utilisateur, 2026-09-07.
app.post('/api/joueurs/renommer', (req, res) => {
    try {
        const userId = req.userId;
        const { playerId, prenom, nom } = req.body;

        const player = db.prepare('SELECT id, user_id, type, statut FROM players WHERE id = ?').get(playerId);
        if (!player || player.user_id !== userId) {
            return res.status(404).json({ error: 'Personnage introuvable.' });
        }

        const user = db.prepare('SELECT renommage_requis_type FROM users WHERE id = ?').get(userId);
        if (!user.renommage_requis_type || user.renommage_requis_type !== player.type) {
            return res.status(400).json({ error: 'Aucun renommage attendu pour ce personnage.' });
        }

        if (!nomValide(prenom) || !nomValide(nom)) {
            return res.status(400).json({ error: 'Le prenom et le nom ne peuvent contenir que des lettres, espaces, apostrophes ou tirets.' });
        }
        if (nomTropLong(prenom) || nomTropLong(nom)) {
            return res.status(400).json({ error: 'Le prenom et le nom sont limites a ' + MAX_LONGUEUR_NOM + ' caracteres chacun.' });
        }

        db.prepare('UPDATE players SET prenom = ?, nom = ? WHERE id = ?').run(prenom.trim(), nom.trim(), playerId);
        db.prepare('UPDATE users SET renommage_requis_type = NULL, renommage_requis_motif = NULL WHERE id = ?').run(userId);

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Expose le budget de competences ACTUEL (voir budgetActuelCompetences) a
// creation-joueurs.html, pour afficher/valider le bon total avant meme la
// soumission - la route de creation elle-meme recalcule ce budget independamment
// (la source de verite reste server-side), cette route ne sert qu'a l'affichage.
app.get('/api/budget-creation', (req, res) => {
    try {
        res.json({ success: true, budget: budgetActuelCompetences() });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/connexion', (req, res) => {
    try {
        const { password } = req.body;
        // Normalise l'e-mail (espaces autour + casse) avant toute recherche - un coach
        // qui reste connecte des mois via la session memorisee ne retape quasiment
        // jamais son e-mail, un espace ou une majuscule differente de celle stockee a
        // l'inscription passait donc inapercu jusqu'a ce qu'il tente une reconnexion ou
        // une reinitialisation de mot de passe, qui echouait alors silencieusement.
        const email = String(req.body.email || '').trim();

        if (!email || !password) {
            return res.status(400).json({ error: 'Email et mot de passe requis.' });
        }

        const user = db.prepare('SELECT id, password_hash FROM users WHERE TRIM(email) = ? COLLATE NOCASE').get(email);

        if (!user) {
            return res.status(401).json({ error: 'Email ou mot de passe incorrect.' });
        }

        const passwordMatches = bcrypt.compareSync(password, user.password_hash);
        if (!passwordMatches) {
            return res.status(401).json({ error: 'Email ou mot de passe incorrect.' });
        }

        // Moulinette differee (voir marquerMoulinetteEnAttente/appliquerMoulinettePourJoueur) :
        // applique maintenant, avec les competences A JOUR, a chaque joueur de ce coach
        // qui attendait ce calcul depuis son dernier passage en S49 - peu importe la
        // saison/semaine de jeu atteinte entretemps (demande explicite de l'utilisateur,
        // 2026-08-25).
        db.prepare("SELECT * FROM players WHERE user_id = ? AND moulinette_en_attente = 1").all(user.id)
            .forEach(function (player) { appliquerMoulinettePourJoueur(player); });

        poserCookieSession(req, res, creerSession(user.id));
        res.json({ success: true, userId: user.id });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/deconnexion', (req, res) => {
    const token = req.cookies.session_token;
    if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    res.clearCookie('session_token', { path: '/' });
    res.json({ success: true });
});

// Suppression de son propre compte (lien en bas d'accueil.html, 2026-11-16, demande
// explicite de l'utilisateur). Mot de passe obligatoire. Choix de l'utilisateur :
// le compte est ANONYMISE et non efface de la base - e-mail, mot de passe, pseudo,
// discord, IP, jetons et sessions sont effaces (connexion impossible, l'e-mail et
// l'IP sont liberes pour une eventuelle reinscription), mais ses personnages restent
// en base pour que leurs matchs passes, palmares, face-a-face et points restent
// coherents chez les autres. Ils sont retires de tout ce qui est A VENIR (ordres
// planifies, coeurs, inscriptions a des tournois pas encore tires, candidature au
// capitanat de la saison) et ne jouent plus que les tableaux deja tires, comme un
// coach absent. Bio et photo (contenu ecrit par le coach) sont effacees.
// Suppression d'un compte (anonymisation), partagee par /api/compte/supprimer et les
// suppressions demandees par l'admin (2026-12-18) : personnages retires des tournois a
// venir, donnees personnelles effacees, sessions fermees.
function anonymiserCompte(user) {
    const players = db.prepare('SELECT id, photo_avatar FROM players WHERE user_id = ?').all(user.id);
    const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    const saison = nombreSaisonAffichee();
    const photos = [];

    db.transaction(function () {
        players.forEach(function (p) {
            // Inscriptions a des tournois pas encore tires (le tableau se rebalance,
            // un rival reprend la place) - les tableaux deja tires restent tels quels.
            db.prepare(`
                SELECT t.* FROM tournoi_liste_attente tla
                JOIN tournois t ON t.calendrier_id = tla.calendrier_id AND t.semaine = tla.semaine
                WHERE tla.player_id = ? AND t.statut = 'inscriptions'
            `).all(p.id).forEach(function (t) {
                retirerInscriptionTournoi(p.id, t);
                tracerInscription(p.id, user.id, t.calendrier_id, t.semaine, 'desinscription', 'compte_supprime', 'ok');
            });
            db.prepare('DELETE FROM tournoi_liste_attente WHERE player_id = ? AND semaine > ?').run(p.id, etat.semaine_actuelle);
            db.prepare('DELETE FROM tournoi_favoris WHERE player_id = ?').run(p.id);
            db.prepare('DELETE FROM plannings WHERE player_id = ?').run(p.id);
            db.prepare('DELETE FROM coupe_candidatures WHERE player_id = ? AND saison = ?').run(p.id, saison);
            db.prepare('DELETE FROM coupe_votes WHERE candidat_player_id = ? AND saison = ?').run(p.id, saison);
            db.prepare('UPDATE players SET bio = NULL, photo_avatar = NULL WHERE id = ?').run(p.id);
            if (p.photo_avatar) photos.push(p.photo_avatar);
        });

        // Mot de passe remplace par l'empreinte d'une valeur aleatoire jamais
        // conservee : plus aucune connexion possible. E-mail unique (contrainte
        // UNIQUE NOT NULL) mais en .invalid, qui ne peut jamais recevoir de courrier.
        db.prepare(`
            UPDATE users SET email = ?, password_hash = ?, pseudo = ?, discord = NULL, ip_inscription = NULL,
                reset_token = NULL, reset_token_expire = NULL, est_redacteur = 0, est_beta_testeur = 0,
                renommage_requis_type = NULL, renommage_requis_motif = NULL,
                supprime = 1, date_suppression = ?
            WHERE id = ?
        `).run('compte-supprime-' + user.id + '@supprime.invalid',
            bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10),
            'Compte supprimé #' + user.id, new Date().toISOString(), user.id);
        forumDiscord.oublier(user.id);
        avatarCoach.oublier(user.id);
        collectionAvent.oublierEchanges(user.id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    })();

    photos.forEach(function (photo) { fs.unlink(path.join(DOSSIER_DONNEES, photo), function () {}); });
    // Le pseudo du coach apparait dans des resultats mis en cache (classements...).
    _memoLourd.clear();
    console.log('[compte_supprime] user ' + user.id + ' anonymise, ' + players.length + ' personnage(s) retires du jeu a venir');
}

app.post('/api/compte/supprimer', (req, res) => {
    try {
        const password = String((req.body && req.body.password) || '');
        if (!password) return res.status(400).json({ error: 'Mot de passe requis.' });

        const user = db.prepare('SELECT id, role, password_hash, supprime FROM users WHERE id = ?').get(req.userId);
        if (!user || user.supprime) return res.status(404).json({ error: 'Compte introuvable.' });
        if (user.role === 'admin') {
            return res.status(403).json({ error: 'Un compte administrateur ne peut pas etre supprime depuis le site.' });
        }
        if (!bcrypt.compareSync(password, user.password_hash)) {
            return res.status(401).json({ error: 'Mot de passe incorrect.' });
        }

        anonymiserCompte(user);

        res.clearCookie('session_token', { path: '/' });
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Duree de validite d'un jeton de reinitialisation de mot de passe.
const EXPIRATION_RESET_MOT_DE_PASSE_MS = 60 * 60 * 1000; // 1 heure

// Diagnostic (admin) d'un cas "je ne recois pas le mail de reinitialisation" :
// verifie si le compte existe (exact ET insensible a la casse - users.email n'a pas
// de COLLATE NOCASE, une casse differente donnerait "aucun compte" silencieusement),
// puis tente un VRAI envoi Resend en attendant sa reponse (contrairement a la vraie
// route qui l'envoie sans attendre et n'affiche l'erreur que dans les logs serveur) -
// renvoie l'erreur Resend telle quelle si l'envoi echoue. Demande explicite de
// l'utilisateur, 2026-09-28 (cas de florian.szynal@gmail.com).
app.post('/api/admin/diagnostic-reset-email', async (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const email = String(req.body.email || '').trim();
        if (!email) return res.status(400).json({ error: 'Adresse e-mail requise.' });

        const exact = db.prepare('SELECT id, email FROM users WHERE email = ?').get(email);
        // "insensible" = comme la vraie route desormais (TRIM + COLLATE NOCASE) - trouve
        // le compte meme si l'e-mail stocke a un espace superflu ou une casse differente
        // (bug reel trouve le 2026-09-28 : COLLATE NOCASE seul ne suffisait pas, un espace
        // en fin d'e-mail stocke passait au travers).
        const insensible = db.prepare('SELECT id, email FROM users WHERE TRIM(email) = ? COLLATE NOCASE').get(email);

        const resultat = {
            emailRecherche: email,
            longueurRecherchee: email.length,
            compteTrouveExact: !!exact,
            compteTrouveTrimCasseInsensible: !!insensible,
            // Longueur de l'e-mail stocke en base : si elle differe de longueurRecherchee
            // alors que emailStocke semble identique a l'oeil, c'est un espace invisible.
            emailStocke: insensible ? insensible.email : null,
            longueurStockee: insensible ? insensible.email.length : null,
            resendConfigure: !!resend
        };

        if (resend) {
            try {
                const envoi = await resend.emails.send({
                    from: 'Tennis Web Manager <noreply@tenniswebmanager.com>',
                    to: [email],
                    subject: '[Diagnostic] Test envoi Tennis Web Manager',
                    html: '<p>Ceci est un e-mail de test pour verifier que les envois fonctionnent bien.</p>'
                });
                resultat.envoiTest = { succes: !envoi.error, reponse: envoi };
            } catch (erreurEnvoi) {
                resultat.envoiTest = { succes: false, erreur: erreurEnvoi.message, details: erreurEnvoi };
            }
        }

        res.json({ success: true, resultat });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Meme chose, mais ouvrable directement dans le navigateur (GET) et avec une duree
// choisie (?heures=24 par defaut, 72 max) - demande de l'utilisateur 2026-12-02.
app.get('/api/admin/lien-reset/:email', (req, res) => {
    try {
        if (!estAdmin(req.userId)) return res.status(403).send('Acces reserve a l administrateur.');
        const email = String(req.params.email || '').trim();
        const user = db.prepare('SELECT id, email FROM users WHERE TRIM(email) = ? COLLATE NOCASE').get(email);
        if (!user) return res.status(404).send('Aucun compte ne correspond a cette adresse.');
        const heures = Math.min(72, Math.max(1, Number(req.query.heures) || 24));
        const token = crypto.randomBytes(32).toString('hex');
        const expire = new Date(Date.now() + heures * 3600 * 1000);
        const utilisations = Math.min(5, Math.max(1, Number(req.query.utilisations) || 3));
        db.prepare('UPDATE users SET reset_token = ?, reset_token_expire = ?, reset_token_utilisations = ? WHERE id = ?').run(token, expire.toISOString(), utilisations, user.id);
        const lien = SITE_URL + '/reinitialiser-mot-de-passe.html?token=' + token;
        const fin = expire.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'full', timeStyle: 'short' });
        res.set('Content-Type', 'text/html; charset=utf-8').send('<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Lien de réinitialisation</title></head>' +
            '<body style="font-family:system-ui,sans-serif;background:#0A1628;color:#E6EBF0;margin:16px;word-break:break-all">' +
            '<p>Compte : <b>' + user.email.replace(/</g, '&lt;') + '</b></p><p>Lien valable ' + heures + ' h (jusqu\'au ' + fin + ', heure de Paris), utilisable ' + utilisations + ' fois :</p>' +
            '<p><a style="color:#D4F000" href="' + lien + '">' + lien + '</a></p>' +
            '<p style="color:#8B98A5">Recharger cette page génère un nouveau lien et rend l\'ancien inutilisable.</p></body></html>');
    } catch (err) {
        console.error(err);
        res.status(500).send('ERREUR : ' + err.message);
    }
});

// Genere un vrai lien de reinitialisation (meme token/expiration que la vraie route)
// et le renvoie DIRECTEMENT a l'admin, sans passer par l'e-mail - depannage pour un
// coach dont la livraison echoue (ex. fournisseur qui bounce temporairement un
// domaine tout juste verifie) : l'admin transmet alors le lien lui-meme (Discord,
// SMS...). Demande explicite de l'utilisateur, 2026-09-28 (cas de David Szynal,
// david.szynal@laposte.net).
app.post('/api/admin/generer-lien-reset', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const email = String(req.body.email || '').trim();
        if (!email) return res.status(400).json({ error: 'Adresse e-mail requise.' });

        const user = db.prepare('SELECT id, email FROM users WHERE TRIM(email) = ? COLLATE NOCASE').get(email);
        if (!user) return res.status(404).json({ error: 'Aucun compte ne correspond a cette adresse.' });

        const token = crypto.randomBytes(32).toString('hex');
        const expire = new Date(Date.now() + EXPIRATION_RESET_MOT_DE_PASSE_MS).toISOString();
        db.prepare('UPDATE users SET reset_token = ?, reset_token_expire = ?, reset_token_utilisations = NULL WHERE id = ?').run(token, expire, user.id);

        res.json({ success: true, emailStocke: user.email, lien: SITE_URL + '/reinitialiser-mot-de-passe.html?token=' + token, expire });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/mot-de-passe-oublie', (req, res) => {
    try {
        // Meme normalisation que /api/connexion (espaces + casse) - sinon une adresse
        // tapee legerement differemment de celle stockee ne trouve silencieusement
        // aucun compte, sans jamais avertir le coach (bug signale par l'utilisateur,
        // 2026-09-28 : un coach ne recevait jamais le mail malgre un compte existant).
        const email = String(req.body.email || '').trim();
        if (!email) {
            return res.status(400).json({ error: 'Adresse e-mail requise.' });
        }

        const user = db.prepare('SELECT id, email FROM users WHERE TRIM(email) = ? COLLATE NOCASE').get(email);

        // Reponse identique que le compte existe ou non, pour ne jamais reveler
        // si une adresse e-mail est inscrite (enumeration de comptes).
        if (user) {
            const token = crypto.randomBytes(32).toString('hex');
            const expire = new Date(Date.now() + EXPIRATION_RESET_MOT_DE_PASSE_MS).toISOString();
            db.prepare('UPDATE users SET reset_token = ?, reset_token_expire = ?, reset_token_utilisations = NULL WHERE id = ?').run(token, expire, user.id);

            const lienReset = SITE_URL + '/reinitialiser-mot-de-passe.html?token=' + token;
            if (resend) {
                resend.emails.send({
                    // Domaine tenniswebmanager.com verifie dans Resend le 2026-09-28
                    // (avant : onboarding@resend.dev, qui ne delivrait reellement qu'aux
                    // adresses de test Resend, jamais aux vrais coachs - bug signale par
                    // l'utilisateur, aucun e-mail de reinitialisation jamais recu).
                    from: 'Tennis Web Manager <noreply@tenniswebmanager.com>',
                    to: [user.email],
                    subject: 'Réinitialisation de ton mot de passe',
                    html: `
                        <p>Tu as demandé la réinitialisation de ton mot de passe sur Tennis Web Manager.</p>
                        <p><a href="${lienReset}">Clique ici pour choisir un nouveau mot de passe</a> (lien valable 1 heure).</p>
                        <p>Si tu n'es pas à l'origine de cette demande, ignore simplement cet e-mail.</p>
                    `
                }).catch(function (err) { console.error('Erreur envoi e-mail reset :', err); });
            } else {
                console.log('[RESEND_API_KEY absente] Lien de reinitialisation pour ' + user.email + ' : ' + lienReset);
            }
        }

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/reinitialiser-mot-de-passe', (req, res) => {
    try {
        const { token, password } = req.body;
        if (!token || !password) {
            return res.status(400).json({ error: 'Jeton et nouveau mot de passe requis.' });
        }
        if (password.length < 6) {
            return res.status(400).json({ error: 'Le mot de passe doit faire au moins 6 caractères.' });
        }

        const user = db.prepare('SELECT id, reset_token_expire, reset_token_utilisations FROM users WHERE reset_token = ?').get(token);
        if (!user || new Date(user.reset_token_expire) < new Date()) {
            return res.status(400).json({ error: 'Ce lien de réinitialisation est invalide ou a expiré.' });
        }

        const passwordHash = bcrypt.hashSync(password, 10);
        // lien admin a plusieurs utilisations : on garde le jeton tant qu'il en reste
        if ((user.reset_token_utilisations || 1) > 1) {
            db.prepare('UPDATE users SET password_hash = ?, reset_token_utilisations = ? WHERE id = ?').run(passwordHash, user.reset_token_utilisations - 1, user.id);
        } else {
            db.prepare('UPDATE users SET password_hash = ?, reset_token = NULL, reset_token_expire = NULL, reset_token_utilisations = NULL WHERE id = ?').run(passwordHash, user.id);
        }

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/joueurs/:userId', (req, res) => {
    try {
        const userId = req.userId;
        const players = db.prepare('SELECT * FROM players WHERE user_id = ?').all(userId);

        players.forEach(function (player) {
            SURFACES.forEach(function (surface) {
                // "niveau" = points ordinaires (forme comptee). "niveau_mental" = points
                // importants : la forme est retiree et le mental prend sa place (regle PDF),
                // il ne s'y ajoute pas.
                const niveauBase = niveauNormal(player, surface);
                player['surface_' + surface + '_niveau'] = Math.round(niveauBase * 100) / 100;
                player['surface_' + surface + '_niveau_mental'] = Math.round((niveauBase - player.forme + player.mental_courant) * 100) / 100;

                const niveauDoubleBase = niveauDouble(player, surface);
                player['surface_' + surface + '_niveau_double'] = Math.round(niveauDoubleBase * 100) / 100;
                player['surface_' + surface + '_niveau_mental_double'] = Math.round((niveauDoubleBase - player.forme + player.mental_courant) * 100) / 100;
            });
            player.drapeau = drapeau(player.nationalite);
        });

        // Classement Live a la fin de la semaine precedente (photo classement_historique
        // prise a chaque changement de semaine) : permet a l'appli mobile d'afficher la
        // fleche d'evolution du classement (▲3 / ▼2), en le comparant au classement
        // Live actuel (2026-11-21, demande de l'utilisateur). null si le joueur n'etait
        // pas classe la semaine precedente.
        const semaineActuelleJ = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
        const rangPrecedent = db.prepare('SELECT rang FROM classement_historique WHERE circuit = ? AND cle = ? AND semaine = ? ORDER BY id DESC LIMIT 1');
        players.forEach(function (player) {
            const ligne = rangPrecedent.get(player.type === 'joueur' ? 'ATP' : 'WTA', 'joueur:' + player.id, semaineActuelleJ - 1);
            player.rang_live_precedent = ligne ? ligne.rang : null;
        });

        res.json({ success: true, players });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Avatar personnalise d'un joueur reel : remplace la photo existante s'il y en
// avait deja une (ancien fichier supprime du disque, pas seulement ecrase en
// base). Le proprietaire du joueur peut gerer sa propre photo ; un admin peut en
// plus le faire sur N'IMPORTE QUEL joueur (seul l'admin doit pouvoir poser une
// photo sur la fiche d'un joueur qui n'est pas le sien, demande explicite de
// l'utilisateur 2026-08-22).
// Reserve a l'admin, meme pour SES PROPRES joueurs (demande explicite de
// l'utilisateur, 2026-09-14 - avant, un coach pouvait gerer l'avatar de ses
// propres joueurs sans etre admin). Etendu le 2026-09-27 (demande explicite de
// l'utilisateur) aux coachs "redacteurs" (users.est_redacteur, accorde par l'admin),
// sur N'IMPORTE QUEL joueur, comme l'admin.
function peutGererAvatars(userId) {
    if (estAdmin(userId)) return true;
    const user = db.prepare('SELECT est_redacteur FROM users WHERE id = ?').get(userId);
    return !!(user && user.est_redacteur);
}

function joueurGerableParAvatar(playerId, userId) {
    if (!peutGererAvatars(userId)) return null;
    return db.prepare('SELECT id, photo_avatar FROM players WHERE id = ?').get(playerId);
}

app.post('/api/joueur/avatar/:playerId', function (req, res) {
    uploadAvatar.single('photo')(req, res, function (erreurUpload) {
        if (erreurUpload) {
            return res.status(400).json({ error: erreurUpload.code === 'LIMIT_FILE_SIZE' ? 'Image trop volumineuse (5 Mo maximum).' : erreurUpload.message });
        }
        try {
            const { playerId } = req.params;
            const player = joueurGerableParAvatar(playerId, req.userId);
            if (!player) {
                if (req.file) fs.unlink(req.file.path, function () {});
                return res.status(404).json({ error: 'Joueur introuvable.' });
            }
            if (!req.file) {
                return res.status(400).json({ error: 'Aucune image envoyée.' });
            }
            if (player.photo_avatar) {
                fs.unlink(path.join(DOSSIER_DONNEES, player.photo_avatar), function () {});
            }
            const photoAvatar = '/uploads/avatars/' + req.file.filename;
            db.prepare('UPDATE players SET photo_avatar = ? WHERE id = ?').run(photoAvatar, playerId);
            res.json({ success: true, photoAvatar });
        } catch (err) {
            console.error(err);
            res.status(500).json({ error: 'ERREUR : ' + err.message });
        }
    });
});

app.delete('/api/joueur/avatar/:playerId', (req, res) => {
    try {
        const { playerId } = req.params;
        const player = joueurGerableParAvatar(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        if (player.photo_avatar) {
            fs.unlink(path.join(DOSSIER_DONNEES, player.photo_avatar), function () {});
        }
        db.prepare('UPDATE players SET photo_avatar = NULL WHERE id = ?').run(playerId);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Bio du joueur (texte libre, visible par tous sur sa fiche) : modifiable UNIQUEMENT
// par son propre coach - l'identite vient de la session (req.userId), jamais du
// client. Texte brut, echappe a l'affichage cote page. Demande utilisateur 2026-10-02.
const BIO_LONGUEUR_MAX = 1500;
app.post('/api/joueur/bio/:playerId', (req, res) => {
    try {
        const player = db.prepare('SELECT id, user_id FROM players WHERE id = ?').get(Number(req.params.playerId));
        if (!player || Number(player.user_id) !== Number(req.userId)) {
            return res.status(403).json({ error: 'Seul le coach de ce joueur peut modifier sa présentation.' });
        }
        const bio = String((req.body && req.body.bio) || '').replace(/\r\n/g, '\n').trim();
        if (bio.length > BIO_LONGUEUR_MAX) {
            return res.status(400).json({ error: 'Présentation trop longue (' + BIO_LONGUEUR_MAX + ' caractères maximum).' });
        }
        db.prepare('UPDATE players SET bio = ? WHERE id = ?').run(bio || null, player.id);
        res.json({ success: true, bio: bio });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Tenue et style du personnage en 3D (page « Tenue et style » de la refonte, 2026-12-22) :
// JSON a plat, chaque champ verifie (liste de choix, couleur #rrggbb, nombre borne) ; tout
// champ inconnu ou invalide est simplement ignore. Lisible par tous via /api/joueurs et les
// fiches ; modifiable uniquement par le coach du personnage.
const APPARENCE_CHOIX = {
    cheveux: ['court', 'ondules', 'longs', 'queue', 'dreads', 'aucun'], barbe: ['aucune', 'courte', 'pleine'],
    tenue: ['short', 'robe', 'jupe'], motif: ['uni', 'rayures', 'fleurs', 'pois'], coiffe: ['aucun', 'visiere', 'bandeau'],
    poignets: ['aucun', 'D', 'G', 'deux'],
    modele: ['joueur-classique', 'joueur-dreads', 'joueur-attaches', 'joueur-tshirt', 'joueuse-classique', 'joueuse-dreads', 'joueuse-jupe', 'joueuse-short'] // modèles Seed3D (refonte/seed3d.js)
};
const APPARENCE_COULEURS = ['peau', 'yeux', 'couleurCheveux', 'pointes', 'c1', 'c2', 'lisere', 'bas', 'chaussettes', 'chaussures', 'semelle', 'couleurCoiffe', 'chouchou', 'couleurPoignets'];
const APPARENCE_NOMBRES = { carrure: [0.85, 1.15], longueur: [0, 1] };
function nettoyerApparence(brut) {
    const a = {};
    if (!brut || typeof brut !== 'object') return a;
    for (const [k, l] of Object.entries(APPARENCE_CHOIX)) if (l.includes(brut[k])) a[k] = brut[k];
    for (const k of APPARENCE_COULEURS) if (typeof brut[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(brut[k])) a[k] = brut[k].toUpperCase();
    for (const [k, [mn, mx]] of Object.entries(APPARENCE_NOMBRES)) { const v = Number(brut[k]); if (Number.isFinite(v)) a[k] = Math.round(Math.min(mx, Math.max(mn, v)) * 100) / 100; }
    for (const k of ['taches', 'manches', 'avecLisere']) if (typeof brut[k] === 'boolean') a[k] = brut[k];
    return a;
}
app.post('/api/joueur/apparence/:playerId', (req, res) => {
    try {
        const player = db.prepare('SELECT id, user_id FROM players WHERE id = ?').get(Number(req.params.playerId));
        if (!player || Number(player.user_id) !== Number(req.userId)) {
            return res.status(403).json({ error: 'Seul le coach de ce personnage peut modifier sa tenue.' });
        }
        const apparence = nettoyerApparence(req.body && req.body.apparence);
        db.prepare('UPDATE players SET apparence = ? WHERE id = ?').run(Object.keys(apparence).length ? JSON.stringify(apparence) : null, player.id);
        res.json({ success: true, apparence });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/utilisateur/:userId', (req, res) => {
    try {
        const userId = req.userId;
        const user = db.prepare('SELECT id, email, pseudo, role, est_redacteur, avatar_coach, avatar_coach_attente, dernier_refus_motif, dernier_refus_date, renommage_requis_type, renommage_requis_motif FROM users WHERE id = ?').get(userId);

        if (!user) {
            return res.status(404).json({ error: 'Utilisateur introuvable.' });
        }
        user.pseudoEnConflit = pseudoEnConflitPourUtilisateur(userId);

        res.json({ success: true, user });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

function estAdmin(adminId) {
    const user = db.prepare('SELECT role FROM users WHERE id = ?').get(adminId);
    return user && user.role === 'admin';
}

app.get('/api/admin/maintenance', (req, res) => {
    if (!estAdmin(req.userId)) return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
    const etat = db.prepare('SELECT maintenance FROM jeu_etat WHERE id = 1').get();
    res.json({ success: true, active: !!(etat && etat.maintenance) });
});

app.post('/api/admin/maintenance', (req, res) => {
    if (!estAdmin(req.userId)) return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
    db.prepare('UPDATE jeu_etat SET maintenance = ? WHERE id = 1').run(req.body.activer ? 1 : 0);
    res.json({ success: true, active: !!req.body.activer });
});

// --- Synchronisation prod -> copie de test (2026-09-11) ---
// Ces 2 routes ne passent JAMAIS par l'authentification de session normale
// (req.userId) - elles sont pensees pour un appel machine-a-machine entre les 2
// instances Railway, protegees uniquement par STAGING_SYNC_SECRET (verification
// a temps constant, cf. secretSyncValide). Volontairement disponibles meme sans
// STAGING_SYNC_SECRET configuree (secretSyncValide renvoie alors toujours false),
// pour ne jamais planter une instance ou ces variables ne sont pas definies.

// Instantane coherent de la base courante (better-sqlite3 Database#backup, API de
// sauvegarde SQLite native - ne bloque jamais les ecritures en cours, contrairement
// a une simple copie du fichier qui risquerait de capturer un etat incoherent en
// plein milieu d'une transaction). Toujours exposee (prod ET copie de test) : la
// copie de test elle-meme pourrait un jour servir de source a une 3e instance.
app.get('/api/interne/snapshot-db', async (req, res) => {
    if (!secretSyncValide(req)) return res.status(403).end();
    const cheminTemp = path.join(DOSSIER_DONNEES, 'snapshot-temp-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex') + '.db');
    try {
        await db.backup(cheminTemp);
        res.download(cheminTemp, 'tennis-manager.db', function () {
            fs.unlink(cheminTemp, function () {});
        });
    } catch (err) {
        fs.unlink(cheminTemp, function () {});
        console.error('[snapshot-db] echec :', err.message);
        res.status(500).json({ error: err.message });
    }
});

// Recoit le signal "une semaine vient de s'ecouler sur la prod" : va chercher un
// instantane frais via SOURCE_SNAPSHOT_URL (reseau prive Railway), remplace le
// fichier local, puis redemarre le processus (process.exit) - Railway relance
// automatiquement le service, qui rouvre alors la base fraichement copiee et
// reapplique aussitot le gel de l'avancement automatique (bloc MODE_STAGING plus
// bas). Repond immediatement (avant meme d'avoir fini) : la prod ne doit jamais
// attendre la fin de la synchronisation pour continuer son propre traitement.
app.post('/api/interne/synchroniser', (req, res) => {
    if (!MODE_STAGING) return res.status(404).end();
    if (!secretSyncValide(req)) return res.status(403).end();

    const sourceUrl = process.env.SOURCE_SNAPSHOT_URL;
    if (!sourceUrl) {
        return res.status(500).json({ error: 'SOURCE_SNAPSHOT_URL non configuree sur cette instance.' });
    }
    res.json({ success: true, statut: 'synchronisation lancee en arriere-plan' });

    (async function () {
        try {
            const reponse = await fetch(sourceUrl, { headers: { 'X-Sync-Secret': STAGING_SYNC_SECRET } });
            if (!reponse.ok) throw new Error('reponse ' + reponse.status + ' de la source');
            const octets = Buffer.from(await reponse.arrayBuffer());
            const cheminDb = path.join(DOSSIER_DONNEES, 'tennis-manager.db');
            const cheminTemp = cheminDb + '.nouveau';
            fs.writeFileSync(cheminTemp, octets);
            // Ferme la connexion AVANT de remplacer le fichier : sur certains systemes
            // de fichiers (Windows notamment), renommer par-dessus un fichier encore
            // ouvert par ce meme processus echoue (EPERM) - fermer d'abord rend
            // l'operation sure partout, la connexion n'ayant plus d'utilite de toute
            // facon puisque le processus va se terminer juste apres.
            db.close();
            fs.renameSync(cheminTemp, cheminDb);
            console.log('[staging] synchronisation reussie (' + octets.length + ' octets) - redemarrage du processus.');
            arreterProprement(0);
        } catch (err) {
            console.error('[staging] echec de la synchronisation :', err.message);
        }
    })();
});

// Repartition des actions planifiees (repos/entrainement/coaching mental/tournoi)
// pour une semaine donnee, a partir de journal_semaine_joueur.action_prevue -
// demande explicite de l'utilisateur, 2026-09-14. Semaine actuelle par defaut ;
// ?semaine=N pour une semaine ABSOLUE precise ; ?position=N (1-49) pour "la Ne
// semaine de tournoi de la saison EN COURS" sans avoir a calculer le numero
// absolu correspondant (source de confusion constatee - S1 absolu est tres loin
// dans le passe, jamais ce que l'utilisateur veut dire par "semaine 1"). Lecture
// seule.
// Resout ?semaine=N (absolu) ou ?position=N (1-49, semaine de tournoi de la
// SAISON EN COURS) en une semaine absolue - factorise pour les 2 outils de
// diagnostic admin qui en ont besoin (stats-actions-semaine, verifier-calendrier).
function resoudreSemaineDepuisRequete(req, semaineActuelle) {
    if (req.query.position) {
        const numeroSaisonBrut = Math.floor((semaineActuelle - 1) / LONGUEUR_SAISON) + 1;
        return (numeroSaisonBrut - 1) * LONGUEUR_SAISON + Number(req.query.position) + 2;
    }
    return req.query.semaine ? Number(req.query.semaine) : semaineActuelle;
}

// Statistiques de balles de break sur tous les matchs de tournoi reellement joues,
// recomptees a partir du deroule enregistre (tournoi_matchs.evenements) - aucune
// ecriture. Un match avec un joueur reel garde son deroule dans matchs (via
// match_id - une seule des 2 perspectives d'un reel-vs-reel, pour ne pas le compter
// 2 fois), un match 100% bots directement dans tournoi_matchs. Tie-breaks exclus du compte des jeux (pas de balle de break possible).
// Demande utilisateur 2026-10-01 : comparer le reel au calcul theorique (~60% des
// jeux avec au moins une balle de break a niveau egal, pas d'avantage au service).
app.get('/api/admin/stats-balles-break', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        function compteurVide() {
            return { matchs: 0, jeux: 0, jeuxAvecBalleBreak: 0, jeuxBreakes: 0, ballesBreak: 0, ballesBreakSauvees: 0, ballesBreakConverties: 0, repartitionParJeu: {} };
        }
        const total = compteurVide();
        const avecReel = compteurVide();

        const lignes = db.prepare(`
            SELECT COALESCE(tournoi_matchs.evenements, m.evenements) AS evenements,
                   COALESCE(j1.est_reel, 0) AS reel1, COALESCE(j2.est_reel, 0) AS reel2
            FROM tournoi_matchs
            LEFT JOIN tournoi_joueurs j1 ON j1.id = tournoi_matchs.joueur1_id
            LEFT JOIN tournoi_joueurs j2 ON j2.id = tournoi_matchs.joueur2_id
            LEFT JOIN matchs m ON m.id = tournoi_matchs.match_id
            WHERE COALESCE(tournoi_matchs.evenements, m.evenements) IS NOT NULL
        `).all();

        lignes.forEach(function (l) {
            let evenements;
            try { evenements = JSON.parse(l.evenements); } catch (e) { return; }
            if (!Array.isArray(evenements) || evenements.length === 0) return;
            const cibles = (l.reel1 || l.reel2) ? [total, avecReel] : [total];
            cibles.forEach(function (c) { c.matchs++; });

            let bbDansJeu = 0;
            evenements.forEach(function (ev) {
                const texte = ev.texte || '';
                if (ev.type === 'point_important') {
                    if (texte.indexOf('Balle de break') === 0) {
                        bbDansJeu++;
                        cibles.forEach(function (c) { c.ballesBreak++; });
                    } else if (texte.indexOf('Break sauve par') === 0) {
                        cibles.forEach(function (c) { c.ballesBreakSauvees++; });
                    } else if (texte.indexOf('Break ') === 0) {
                        cibles.forEach(function (c) { c.ballesBreakConverties++; c.jeuxBreakes++; });
                    }
                } else if (ev.type === 'jeu') {
                    cibles.forEach(function (c) {
                        c.jeux++;
                        if (bbDansJeu > 0) c.jeuxAvecBalleBreak++;
                        c.repartitionParJeu[bbDansJeu] = (c.repartitionParJeu[bbDansJeu] || 0) + 1;
                    });
                    bbDansJeu = 0;
                } else if (ev.type === 'tie_break_debut' || ev.type === 'set_debut') {
                    bbDansJeu = 0;
                }
            });
        });

        function resumer(c) {
            const pct = function (a, b) { return b > 0 ? Math.round(a / b * 1000) / 10 : null; };
            return Object.assign({}, c, {
                pctJeuxAvecBalleBreak: pct(c.jeuxAvecBalleBreak, c.jeux),
                pctJeuxBreakes: pct(c.jeuxBreakes, c.jeux),
                pctConversion: pct(c.ballesBreakConverties, c.ballesBreak),
                ballesBreakParJeu: c.jeux > 0 ? Math.round(c.ballesBreak / c.jeux * 100) / 100 : null,
                ballesBreakParMatch: c.matchs > 0 ? Math.round(c.ballesBreak / c.matchs * 10) / 10 : null
            });
        }
        res.json({ success: true, tousLesMatchs: resumer(total), matchsAvecJoueurReel: resumer(avecReel) });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

// Niveaux de jeu enregistres lors des derniers matchs d'un joueur reel contre un
// adversaire donne (recherche par nom, partielle, insensible a la casse) - lecture
// seule. niveau_joueur = niveau normal du reel (dispositions + mise d'energie
// incluses), niveau_adversaire = niveau normal de l'adversaire. Ni les styles de
// jeu (appliques set par set) ni le malus de condition physique (jeu par jeu) n'y
// sont : ce sont les niveaux de depart du match. Le niveau "points importants"
// d'un bot vaut niveau + BONUS_POINTS_IMPORTANTS_BOT (+100 pour les matchs joues
// avant le 2026-10-01, cf. la constante) ; celui d'un reel n'est pas enregistre.
// Demande utilisateur 2026-10-01.
// Comparaison semaine par semaine de deux joueurs (2026-12-01, demande explicite :
// comprendre comment un joueur blesse rattrape un autre). Lecture seule, admin.
// :a / :b = numero de joueur OU morceau de nom. Par semaine : action, XP d'entrainement
// credites, total des 8 competences apres la semaine (inclut les XP de tournoi
// places), forme, energie, mental, etat de sante, automatismes terre.
app.get('/api/admin/comparer-journaux/:a/:b', (req, res) => {
    try {
        if (!estAdmin(req.userId)) return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        const trouver = function (cle) {
            if (/^\d+$/.test(cle)) return db.prepare('SELECT id, prenom, nom FROM players WHERE id = ?').get(Number(cle)) || null;
            const c = cle.toLowerCase();
            const l = db.prepare("SELECT id, prenom, nom FROM players WHERE statut = 'valide'").all()
                .filter(function (p) { return (p.prenom + ' ' + p.nom).toLowerCase().indexOf(c) !== -1; });
            return l.length === 1 ? l[0] : (l.length > 1 ? { plusieurs: l.map(function (p) { return p.id + ' ' + p.prenom + ' ' + p.nom; }) } : null);
        };
        const A = trouver(req.params.a), B = trouver(req.params.b);
        for (const x of [A, B]) {
            if (!x) return res.status(404).json({ error: 'Joueur introuvable.' });
            if (x.plusieurs) return res.status(400).json({ error: 'Plusieurs joueurs correspondent', joueurs: x.plusieurs });
        }
        const COMP = ['service', 'retour', 'coup_droit_revers', 'effet', 'volee', 'deplacement', 'puissance', 'resistance'];
        const resume = function (r) {
            if (!r) return null;
            const total = function (s) { return COMP.reduce(function (t, c) { return r[c + s] == null ? t : t + r[c + s]; }, 0); };
            return {
                action: r.action_prevue, tournoi: r.tournoi_nom, xpEntrainement: r.xp_credite,
                competencesAvant: total('_avant') || null, competencesApres: total('_apres') || null,
                forme: r.forme_apres, energie: r.energie_apres, mental: r.mental_apres, mentalMax: r.mental_max_apres,
                usure: r.usure_apres, etat: r.condition_apres, automatismesTerre: r.automatismes_terre_apres
            };
        };
        const jA = new Map(db.prepare('SELECT * FROM journal_semaine_joueur WHERE player_id = ?').all(A.id).map(function (r) { return [r.semaine, r]; }));
        const jB = new Map(db.prepare('SELECT * FROM journal_semaine_joueur WHERE player_id = ?').all(B.id).map(function (r) { return [r.semaine, r]; }));
        const semaines = Array.from(new Set([].concat(Array.from(jA.keys()), Array.from(jB.keys())))).sort(function (x, y) { return x - y; });
        const lignes = semaines.map(function (s) {
            const ph = phaseAffichee(s);
            const a = resume(jA.get(s)), b = resume(jB.get(s));
            return {
                semaine: s, libelle: ph.type === 'tournoi' ? 'S' + ph.positionSemaine : ph.type,
                a: a, b: b,
                ecartCompetences: a && b && a.competencesApres != null && b.competencesApres != null ? a.competencesApres - b.competencesApres : null
            };
        });
        res.json({ success: true, a: A.prenom + ' ' + A.nom, b: B.prenom + ' ' + B.nom, lignes: lignes });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// XP PLACES chaque semaine par plusieurs joueurs, en tableau HTML lisible (2026-12-01,
// demande explicite). Au passage de semaine : erosion (-4 %, arrondi par defaut, sauf
// Pre-saison / Semaine 0) PUIS ajout des XP programmes (plafond MAX_COMPETENCE) ; donc
// XP places = somme sur les 8 competences de (apres - erodee(avant)). Inclut les XP
// de tournoi (meme reserve que l'entrainement). :ids = numeros ou noms separes par des virgules.
app.get('/api/admin/xp-places/:ids', (req, res) => {
    try {
        if (!estAdmin(req.userId)) return res.status(403).send('Acces reserve a l administrateur.');
        const COMP = ['service', 'retour', 'coup_droit_revers', 'effet', 'volee', 'deplacement', 'puissance', 'resistance'];
        const esc = function (t) { return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
        const joueurs = [];
        for (const cle of req.params.ids.split(',').map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 8)) {
            let p = /^\d+$/.test(cle) ? db.prepare('SELECT id, prenom, nom FROM players WHERE id = ?').get(Number(cle)) : null;
            if (!p) {
                const l = db.prepare("SELECT id, prenom, nom FROM players WHERE statut = 'valide'").all()
                    .filter(function (x) { return (x.prenom + ' ' + x.nom).toLowerCase().indexOf(cle.toLowerCase()) !== -1; });
                if (l.length !== 1) return res.status(400).send(esc('"' + cle + '" : ' + (l.length ? 'plusieurs joueurs (' + l.map(function (x) { return x.id + ' ' + x.prenom + ' ' + x.nom; }).join(', ') + ')' : 'introuvable')));
                p = l[0];
            }
            joueurs.push(p);
        }
        const ACTIONS = { generique: 'Entr. générique', surface_dur: 'Entr. dur', surface_terre: 'Entr. terre', surface_herbe: 'Entr. herbe', repos: 'Repos', coaching_mental: 'Coaching mental', tournoi: 'Tournoi', afk: 'Rien (AFK)' };
        const journaux = joueurs.map(function (p) { return new Map(db.prepare('SELECT * FROM journal_semaine_joueur WHERE player_id = ?').all(p.id).map(function (r) { return [r.semaine, r]; })); });
        const semaines = Array.from(new Set([].concat.apply([], journaux.map(function (j) { return Array.from(j.keys()); })))).sort(function (a, b) { return a - b; });
        // Fonctionnement du moteur (executerAvancementSemaine) :
        //  - la ligne de journal de la semaine s porte les XP GAGNES pendant s (xp_credite :
        //    8 pour un entrainement generique, 0 s'il etait blesse en le commencant, 0 pour
        //    repos/surface/coaching mental, + XP du tournoi verses pendant s) ;
        //  - ces XP sont places par le coach et appliques au passage s -> s+1, apres
        //    l'erosion (floor(valeur * 0.04) par competence, seulement si s etait une semaine
        //    de tournoi) : place = somme des (apres - avant erode) de la ligne s+1 ;
        //  - ce qui n'a pas ete place a ce moment-la est perdu.
        const totaux = joueurs.map(function () { return { gagnes: 0, places: 0, perdus: 0 }; });
        const lignes = semaines.map(function (s) {
            const ph = phaseAffichee(s);
            const erosion = phaseDeSemaine(s).type === 'tournoi';
            const cellules = journaux.map(function (j, i) {
                const r = j.get(s);
                if (!r) return '<td class="vide" colspan="3">—</td>';
                const blesseAuDepart = r.condition_avant === 'blesse';
                let action = (ACTIONS[r.action_prevue] || r.action_prevue || '—') + (r.tournoi_nom ? ' : ' + r.tournoi_nom : '');
                let note = '';
                if (r.action_prevue === 'generique' && blesseAuDepart) note = ' <b class="blesse">blessé : entraînement sans XP</b>';
                else if (r.condition_apres === 'blesse' || blesseAuDepart) note = ' <b class="blesse">blessé</b>';
                // Pre-saison / S0 : pas d'XP a gagner ni a placer (demande utilisateur 2026-12-01)
                if (ph.type !== 'tournoi') return '<td>' + esc(action) + '</td><td class="n vide">—</td><td class="n vide">—</td>';
                const gagnes = r.xp_credite || 0;
                const suiv = j.get(s + 1);
                let cellPlaces;
                if (!suiv) {
                    cellPlaces = '<td class="n attente"><b>…</b><small>à placer</small></td>';
                } else if (suiv.service_avant == null || suiv.service_apres == null) {
                    cellPlaces = '<td class="n vide">?</td>';
                } else {
                    let places = 0, plafond = false;
                    COMP.forEach(function (c) {
                        const avant = suiv[c + '_avant'];
                        places += suiv[c + '_apres'] - (erosion ? avant - Math.floor(avant * 0.04) : avant);
                        if (suiv[c + '_apres'] >= MAX_COMPETENCE) plafond = true;
                    });
                    const perdus = Math.max(0, gagnes - places);
                    totaux[i].gagnes += gagnes; totaux[i].places += places; totaux[i].perdus += perdus;
                    const classe = gagnes === 0 ? '' : (perdus === 0 ? ' ok' : (places === 0 ? ' zero' : ' partiel'));
                    cellPlaces = '<td class="n' + classe + '"><b>' + places + '</b>' +
                        (perdus > 0 ? '<small class="perdu">' + perdus + ' non placé' + (perdus > 1 ? 's' : '') + (plafond ? ' (plafond ' + MAX_COMPETENCE + ' atteint ?)' : '') + '</small>' : '') + '</td>';
                }
                const total = r.service_apres == null ? '' : '<small>total ' + COMP.reduce(function (t, c) { return t + r[c + '_apres']; }, 0) + '</small>';
                return '<td>' + esc(action) + note + total + '</td><td class="n g"><b>' + gagnes + '</b></td>' + cellPlaces;
            }).join('');
            return '<tr><th>' + (ph.type === 'tournoi' ? 'S' + ph.positionSemaine : (ph.type === 's0' ? 'S0' : 'Pré-saison')) + '</th>' + cellules + '</tr>';
        }).join('');
        res.set('Content-Type', 'text/html; charset=utf-8').send('<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>XP placés</title><style>' +
            'body{font-family:system-ui,sans-serif;background:#0A1628;color:#E6EBF0;margin:16px}h1{font-size:20px}p{color:#8B98A5;font-size:13px;max-width:820px}' +
            'table{border-collapse:collapse;font-size:13px}th,td{border:1px solid #23384f;padding:5px 8px;text-align:left;vertical-align:top}thead th{background:#13304D}' +
            'td.n{text-align:right;min-width:56px}td.n b{font-size:15px;display:block}td small{color:#8B98A5;display:block}td.g b{color:#E6EBF0}' +
            'td.ok b{color:#7CE08A}td.partiel b{color:#FFC857}td.zero b{color:#FF8A80}small.perdu{color:#FF8A80!important}td.attente b{color:#8B98A5}td.vide{color:#5B6876;text-align:center}' +
            '.blesse{color:#FF8A80}tfoot td,tfoot th{background:#13304D;font-weight:700}</style></head><body>' +
            '<h1>XP gagnés et placés chaque semaine</h1><p><b>Gagnés</b> = XP obtenus pendant la semaine : 8 pour un entraînement générique (0 si le joueur était blessé au départ), 0 pour repos / surface / coaching mental, ou les XP du tournoi joué. ' +
            '<b>Placés</b> = ce que le coach a réellement ajouté aux compétences avec ces XP (appliqué au changement de semaine suivant, érosion déjà retirée du calcul). ' +
            'En vert : tout placé. En orange : une partie oubliée. En rouge : rien placé. Les XP non placés sont perdus.</p>' +
            '<table><thead><tr><th rowspan="2">Semaine</th>' + joueurs.map(function (p) { return '<th colspan="3">' + esc(p.prenom + ' ' + p.nom) + '</th>'; }).join('') + '</tr><tr>' +
            joueurs.map(function () { return '<th>Action</th><th>Gagnés</th><th>Placés</th>'; }).join('') + '</tr></thead><tbody>' + lignes + '</tbody>' +
            '<tfoot><tr><th>Total</th>' + totaux.map(function (t) { return '<td colspan="3" style="text-align:right">' + t.gagnes + ' gagnés · <span style="color:#7CE08A">' + t.places + ' placés</span> · <span style="color:#FF8A80">' + t.perdus + ' perdus</span></td>'; }).join('') + '</tr></tfoot></table></body></html>');
    } catch (err) {
        console.error(err);
        res.status(500).send('ERREUR : ' + err.message);
    }
});

app.get('/api/admin/niveaux-confrontation/:playerId/:adversaire', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        // :playerId = numero OU morceau de nom ("stakhan") - 2026-10-05.
        let player = /^\d+$/.test(req.params.playerId)
            ? db.prepare('SELECT id, prenom, nom, disposition_indoor FROM players WHERE id = ?').get(Number(req.params.playerId))
            : null;
        if (!player) {
            const cherche = req.params.playerId.toLowerCase();
            const trouves = db.prepare("SELECT id, prenom, nom, disposition_indoor FROM players WHERE statut = 'valide'").all()
                .filter(function (p) { return (p.prenom + ' ' + p.nom).toLowerCase().indexOf(cherche) !== -1; });
            if (trouves.length > 1) return res.status(400).json({ error: 'Plusieurs joueurs correspondent', joueurs: trouves.map(function (p) { return p.id + ' ' + p.prenom + ' ' + p.nom; }) });
            player = trouves[0];
        }
        if (!player) return res.status(404).json({ error: 'Joueur introuvable.' });
        const recherche = '%' + req.params.adversaire.toLowerCase() + '%';

        const matchs = db.prepare(`
            SELECT matchs.id, matchs.semaine, matchs.surface, matchs.numero_tour, matchs.score, matchs.vainqueur, matchs.date_creation,
                   matchs.niveau_joueur, matchs.niveau_adversaire, matchs.niveau_mental_joueur, matchs.niveau_mental_adversaire, tournois.nom AS tournoi,
                   tournois.calendrier_id,
                   CASE WHEN tj1.player_id = matchs.player_id THEN tj2.player_id ELSE tj1.player_id END AS adversaire_player_id,
                   CASE WHEN tj1.player_id = matchs.player_id THEN tj2.nom ELSE tj1.nom END AS adversaire_nom,
                   CASE WHEN tj1.player_id = matchs.player_id THEN tj2.est_reel ELSE tj1.est_reel END AS adversaire_reel
            FROM matchs
            JOIN tournois ON tournois.id = matchs.tournoi_id
            JOIN tournoi_matchs AS tm ON tm.match_id = matchs.id OR tm.match_id_j2 = matchs.id
            LEFT JOIN tournoi_joueurs AS tj1 ON tj1.id = tm.joueur1_id
            LEFT JOIN tournoi_joueurs AS tj2 ON tj2.id = tm.joueur2_id
            WHERE matchs.player_id = ?
              AND LOWER(CASE WHEN tj1.player_id = matchs.player_id THEN tj2.nom ELSE tj1.nom END) LIKE ?
            ORDER BY matchs.id DESC
            LIMIT 10
        `).all(player.id, recherche).map(function (m) {
            // Disposition Indoor : bonus inclus dans les niveaux enregistres si le
            // tournoi est en salle. Calcule avec les points ACTUELS (ils ont pu
            // changer depuis le match, ex. coaching mental). Un bot n'a pas de
            // disposition.
            const entreeCal = CALENDRIER_TOURNOIS.find(function (e) { return e.id === m.calendrier_id; });
            const indoor = !!(entreeCal && entreeCal.indoor);
            const adv = m.adversaire_reel && m.adversaire_player_id
                ? db.prepare('SELECT disposition_indoor FROM players WHERE id = ?').get(m.adversaire_player_id) : null;
            const bonusMoi = indoor ? bonusDisposition(player.disposition_indoor) : 0;
            const bonusAdv = indoor && adv ? bonusDisposition(adv.disposition_indoor) : 0;
            const moins = function (v, b) { return v === null || v === undefined ? null : v - b; };
            return Object.assign({}, m, {
                tournoi_indoor: indoor,
                indoor_joueur: { points: player.disposition_indoor || 0, bonus: bonusMoi },
                indoor_adversaire: adv ? { points: adv.disposition_indoor || 0, bonus: bonusAdv } : null,
                niveau_joueur_sans_indoor: moins(m.niveau_joueur, bonusMoi),
                niveau_adversaire_sans_indoor: moins(m.niveau_adversaire, bonusAdv),
                niveau_mental_joueur_sans_indoor: moins(m.niveau_mental_joueur, bonusMoi),
                niveau_mental_adversaire_sans_indoor: moins(m.niveau_mental_adversaire, bonusAdv),
                saison: phaseAffichee(m.semaine).numeroSaison,
                semaine_saison: positionSemaineAffichee(m.semaine),
                // Enregistres directement depuis le 2026-10-01 ; avant, seul celui d'un
                // bot se deduit (bonus fixe de l'epoque), celui d'un reel est inconnu.
                niveau_points_importants_joueur: m.niveau_mental_joueur,
                niveau_points_importants_adversaire: m.niveau_mental_adversaire !== null ? m.niveau_mental_adversaire
                    : (m.adversaire_reel ? null : m.niveau_adversaire + (m.date_creation < '2026-10-01 21:30:00' ? 100 : BONUS_POINTS_IMPORTANTS_BOT))
            });
        });

        res.json({ success: true, joueur: player.prenom + ' ' + player.nom, matchs });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

// Relance par e-mail des coachs AFK (campagne unique du 2026-10-05, textes valides
// par l'utilisateur). 3 versions selon la situation du coach, liste de pseudos
// arretee avec l'utilisateur a partir de /api/admin/joueurs-afk. GET sans parametre =
// apercu (destinataires + texte exact, RIEN n'est envoye) ; ?envoyer=OUI = envoi
// reel via Resend. Chaque coach ne recoit la campagne qu'UNE fois (table
// relances_email) : recharger la page d'envoi ne renvoie rien.
const CAMPAGNE_RELANCE_AFK = 'afk-2026-10-05';
const COACHS_RELANCE_AFK = {
    1: ['angelo', 'Frost', 'gleps', 'Jean-Eudes RUEL', 'Mervvyn', 'Milo', 'Sorikai', 'Thabo', 'Gropoto', 'MaxLCT', 'Tempaah', 'Gustave Ricou', 'LUCIO2A', 'Laojun'],
    2: ['alphacho', 'Thomas Grandjean', 'Jerem', 'Capteno', 'Rebardinho', 'Viken'],
    3: ['Fabio Carrasco', 'Jules Dumoret']
};
const LIEN_SITE_RELANCE = 'https://www.tenniswebmanager.com';
const LIEN_DISCORD_RELANCE = 'https://discord.gg/FFXan3H9x';

function echapperHtmlMail(t) {
    return String(t).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
}

// Contenu d'une version : liste de blocs { type: 'p'|'ul'|'ol', ... } rendue en
// HTML et en texte brut (meme contenu).
function contenuRelance(version, pseudo, noms, nbSemaines, autrePersoActif) {
    const listeNoms = noms.length > 1 ? noms.slice(0, -1).join(', ') + ' et ' + noms[noms.length - 1] : noms[0];
    const pluriel = noms.length > 1;
    const blocXp = { type: 'p', html: '⚠️ <strong>Attention :</strong> les points d\'entraînement (XP) gagnés doivent quand même être <strong>répartis chaque semaine</strong> sur la fiche de ton joueur. Sinon, ils sont perdus.' };
    const lienSite = { type: 'p', html: '👉 <a href="' + LIEN_SITE_RELANCE + '">' + LIEN_SITE_RELANCE.replace('https://', '') + '</a>' };
    const discord = '<a href="' + LIEN_DISCORD_RELANCE + '">' + LIEN_DISCORD_RELANCE + '</a>';
    const n = echapperHtmlMail(listeNoms);
    let sujet, blocs;
    if (version === 1) {
        sujet = listeNoms + (pluriel ? ' t\'attendent' : ' t\'attend') + ' sur le circuit 🎾';
        blocs = [
            { type: 'p', html: 'Salut ' + echapperHtmlMail(pseudo) + ',' },
            { type: 'p', html: (autrePersoActif
                ? n + ' n\'a pas reçu de consignes depuis quelques semaines sur Tennis Web Manager.'
                : 'Ça fait quelques semaines qu\'on ne t\'a pas vu sur Tennis Web Manager, et ' + (pluriel ? 'tes deux protégés, ' + n + ', n\'ont' : n + ' n\'a') + ' pas reçu de consignes depuis.') + ' Une semaine sans planification est une semaine perdue : pas d\'entraînement, pas d\'XP, et pendant ce temps l\'érosion continue de grignoter ' + (pluriel ? 'leurs' : 'ses') + ' compétences.' },
            { type: 'p', html: 'Pour ne plus rien perdre :' },
            { type: 'ul', items: [
                '<strong>« Planifier toute la saison »</strong> (bouton « Voir plus » sur la fiche de ton joueur) : tu fixes tous les entraînements de la saison d\'un coup, et ils s\'appliquent tout seuls.',
                '<strong>Le ♥ sur la page Tournois</strong> : mets en favori les tournois qui te tentent, ton joueur y est inscrit automatiquement à l\'ouverture des inscriptions.'
            ] },
            blocXp, lienSite,
            { type: 'p', html: 'Une question, un souci ? Retrouve-nous sur le Discord : ' + discord },
            { type: 'p', html: 'À bientôt sur les courts,<br>Team Tennis Web Manager' }
        ];
    } else if (version === 2) {
        sujet = 'Petite astuce pour ne plus perdre de semaines';
        blocs = [
            { type: 'p', html: 'Salut ' + echapperHtmlMail(pseudo) + ',' },
            { type: 'p', html: 'Merci de faire vivre ' + n + ' sur le circuit ! Petit constat : il ' + (pluriel ? 'leur' : 'lui') + ' est arrivé de passer ' + nbSemaines + ' semaine' + (nbSemaines > 1 ? 's' : '') + ' sans consigne. Une semaine non planifiée est une semaine perdue, sans entraînement ni XP.' },
            { type: 'p', html: 'Pour que ça n\'arrive plus :' },
            { type: 'ul', items: [
                '<strong>« Planifier toute la saison »</strong> (bouton « Voir plus » sur la fiche de ton joueur) : tu fixes les entraînements à l\'avance, et ils s\'appliquent même si tu ne passes pas.',
                '<strong>Le ♥ sur la page Tournois</strong> : inscription automatique aux tournois qui t\'intéressent.'
            ] },
            blocXp, lienSite,
            { type: 'p', html: 'Bon jeu, et à bientôt sur le Discord : ' + discord },
            { type: 'p', html: 'Team Tennis Web Manager' }
        ];
    } else {
        sujet = 'Bienvenue sur Tennis Web Manager ! Par où commencer';
        blocs = [
            { type: 'p', html: 'Salut ' + echapperHtmlMail(pseudo) + ',' },
            { type: 'p', html: 'Bienvenue sur le circuit ! ' + n + (pluriel ? ' sont prêts' : ' est prêt') + ', il ne ' + (pluriel ? 'leur' : 'lui') + ' manque plus que tes consignes. Pour l\'instant, ' + (pluriel ? 'leurs' : 'ses') + ' premières semaines sont passées sans planification, donc sans entraînement ni XP.' },
            { type: 'p', html: 'Pour bien démarrer :' },
            { type: 'ol', items: [
                'Sur la fiche de ton joueur, choisis l\'entraînement des prochaines semaines, ou clique sur « Voir plus » pour <strong>planifier toute la saison</strong> d\'un coup.',
                'Chaque semaine, <strong>répartis les points d\'entraînement (XP)</strong> gagnés dans les compétences de ton joueur. Sinon, ils sont perdus.',
                'Sur la page <strong>Tournois</strong>, inscris-toi aux tournois de ton niveau, ou mets-les en ♥ pour une inscription automatique.',
                'La page <strong>Règles</strong> explique tout le reste : surfaces, styles de jeu, énergie…'
            ] },
            lienSite,
            { type: 'p', html: 'Si tu bloques sur quoi que ce soit, passe sur le Discord, on t\'aidera avec plaisir : ' + discord },
            { type: 'p', html: 'À très vite sur les courts,<br>Team Tennis Web Manager' }
        ];
    }
    const html = blocs.map(function (b) {
        if (b.type === 'p') return '<p>' + b.html + '</p>';
        const tag = b.type;
        return '<' + tag + '>' + b.items.map(function (i) { return '<li>' + i + '</li>'; }).join('') + '</' + tag + '>';
    }).join('\n');
    const versTexte = function (h) { return h.replace(/<br>/g, '\n').replace(/<a href="([^"]+)">[^<]*<\/a>/g, '$1').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"); };
    const texte = blocs.map(function (b) {
        if (b.type === 'p') return versTexte(b.html);
        return b.items.map(function (i, k) { return (b.type === 'ol' ? (k + 1) + '. ' : '- ') + versTexte(i); }).join('\n');
    }).join('\n\n');
    return { sujet: sujet, html: '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;">' + html + '</div>', texte: texte };
}

app.get('/api/admin/relances-afk', async (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        db.exec('CREATE TABLE IF NOT EXISTS relances_email (user_id INTEGER NOT NULL, campagne TEXT NOT NULL, date_envoi TEXT NOT NULL, PRIMARY KEY (user_id, campagne))');
        const envoyer = req.query.envoyer === 'OUI';
        const journal = db.prepare("SELECT COUNT(*) AS n FROM journal_semaine_joueur WHERE player_id = ? AND action_prevue = 'afk'");
        const destinataires = [];
        const introuvables = [];
        [1, 2, 3].forEach(function (version) {
            COACHS_RELANCE_AFK[version].forEach(function (pseudoCible) {
                const user = db.prepare('SELECT id, pseudo, email FROM users WHERE TRIM(pseudo) = ? COLLATE NOCASE').get(pseudoCible);
                if (!user) { introuvables.push(pseudoCible); return; }
                const persos = db.prepare("SELECT id, prenom, nom, type FROM players WHERE user_id = ? AND statut = 'valide' ORDER BY type").all(user.id)
                    .map(function (p) { return { nom: (p.prenom + ' ' + p.nom).replace(/\s+/g, ' ').trim(), afk: journal.get(p.id).n }; });
                // Versions 1/2 : seulement les personnages qui ont ete AFK (un coach
                // dont l'autre personnage est actif ne recoit pas un message faux).
                const concernes = version === 3 ? persos : persos.filter(function (p) { return p.afk > 0; });
                if (concernes.length === 0) { introuvables.push(pseudoCible + ' (aucun personnage concerne)'); return; }
                const nbSemaines = Math.max.apply(null, concernes.map(function (p) { return p.afk; }));
                const contenu = contenuRelance(version, user.pseudo, concernes.map(function (p) { return p.nom; }), nbSemaines, concernes.length < persos.length);
                const dejaEnvoye = !!db.prepare('SELECT 1 FROM relances_email WHERE user_id = ? AND campagne = ?').get(user.id, CAMPAGNE_RELANCE_AFK);
                destinataires.push({ userId: user.id, pseudo: user.pseudo, email: String(user.email).trim(), version: version, dejaEnvoye: dejaEnvoye, sujet: contenu.sujet, texte: contenu.texte, _html: contenu.html });
            });
        });

        const resultats = [];
        if (envoyer) {
            if (!resend) return res.status(500).json({ error: 'RESEND_API_KEY absente : aucun envoi possible.' });
            for (const d of destinataires) {
                if (d.dejaEnvoye) { resultats.push({ pseudo: d.pseudo, statut: 'deja envoye, ignore' }); continue; }
                try {
                    const envoi = await resend.emails.send({
                        from: 'Tennis Web Manager <noreply@tenniswebmanager.com>',
                        to: [d.email],
                        subject: d.sujet,
                        html: d._html,
                        text: d.texte
                    });
                    if (envoi.error) {
                        resultats.push({ pseudo: d.pseudo, email: d.email, statut: 'ECHEC', erreur: envoi.error });
                    } else {
                        db.prepare('INSERT OR IGNORE INTO relances_email (user_id, campagne, date_envoi) VALUES (?, ?, ?)').run(d.userId, CAMPAGNE_RELANCE_AFK, new Date().toISOString());
                        resultats.push({ pseudo: d.pseudo, email: d.email, statut: 'envoye' });
                    }
                } catch (e) {
                    resultats.push({ pseudo: d.pseudo, email: d.email, statut: 'ECHEC', erreur: e.message });
                }
                // Resend limite le debit (quelques envois/seconde) : petite pause.
                await new Promise(function (r) { setTimeout(r, 600); });
            }
        }

        res.json({
            success: true,
            mode: envoyer ? 'ENVOI REEL' : 'APERCU (rien n\'a ete envoye)',
            nbDestinataires: destinataires.length,
            introuvables: introuvables,
            resultatsEnvoi: envoyer ? resultats : undefined,
            destinataires: destinataires.map(function (d) { return { pseudo: d.pseudo, email: d.email, version: d.version, dejaEnvoye: d.dejaEnvoye, sujet: d.sujet, texte: d.texte }; })
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Joueurs AFK (lecture seule, demande utilisateur 2026-10-05) : a partir du journal
// hebdomadaire (action_prevue = 'afk' = aucune planification et aucun tournoi cette
// semaine-la). "Toujours AFK" = toutes ses semaines journalisees sont afk depuis sa
// creation (jamais rien fait) ; "AFK actuellement" = ses 3 dernieres semaines
// journalisees sont afk (meme seuil que le budget de creation, cf. plus haut).
app.get('/api/admin/joueurs-afk', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const joueurs = db.prepare(`
            SELECT p.id, p.prenom, p.nom, p.type, p.user_id, u.pseudo AS coach
            FROM players p JOIN users u ON u.id = p.user_id
            WHERE p.statut = 'valide'
        `).all();
        const journal = db.prepare('SELECT action_prevue FROM journal_semaine_joueur WHERE player_id = ? ORDER BY semaine DESC');
        const lignes = joueurs.map(function (p) {
            const actions = journal.all(p.id).map(function (r) { return r.action_prevue; });
            const nbAfk = actions.filter(function (a) { return a === 'afk'; }).length;
            const trois = actions.slice(0, 3);
            return {
                id: p.id, nom: p.prenom + ' ' + p.nom, circuit: p.type === 'joueur' ? 'ATP' : 'WTA', coach: p.coach,
                semainesJournalisees: actions.length, semainesAfk: nbAfk,
                toujoursAfk: actions.length > 0 && nbAfk === actions.length,
                afkActuellement: trois.length === 3 && trois.every(function (a) { return a === 'afk'; })
            };
        });
        const toujours = lignes.filter(function (l) { return l.toujoursAfk; });
        const actuellement = lignes.filter(function (l) { return l.afkActuellement; });
        const auMoinsUneFois = lignes.filter(function (l) { return l.semainesAfk > 0; })
            .sort(function (a, b) { return (b.semainesAfk - a.semainesAfk) || String(a.coach || '').localeCompare(String(b.coach || '')); })
            .map(function (l) { return { nom: l.nom.replace(/\s+/g, ' ').trim(), circuit: l.circuit, coach: l.coach, semainesAfk: l.semainesAfk, semainesJournalisees: l.semainesJournalisees }; });
        const coachsToujoursAfk = new Set();
        const parCoach = new Map();
        lignes.forEach(function (l) {
            if (!parCoach.has(l.coach)) parCoach.set(l.coach, []);
            parCoach.get(l.coach).push(l);
        });
        parCoach.forEach(function (persos, coach) { if (persos.every(function (l) { return l.toujoursAfk; })) coachsToujoursAfk.add(coach); });
        res.json({
            success: true,
            totalJoueursValides: lignes.length,
            nbToujoursAfk: toujours.length,
            nbAfkActuellement: actuellement.length,
            nbCoachsToujoursAfk: coachsToujoursAfk.size,
            nbAfkAuMoinsUneFois: auMoinsUneFois.length,
            toujoursAfk: toujours,
            afkActuellement: actuellement,
            // Tous ceux ayant au moins 1 semaine AFK, du plus AFK au moins AFK.
            afkAuMoinsUneFois: auMoinsUneFois
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/admin/stats-actions-semaine', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaine = resoudreSemaineDepuisRequete(req, etat.semaine_actuelle);

        const rows = db.prepare('SELECT action_prevue, COUNT(*) AS n FROM journal_semaine_joueur WHERE semaine = ? GROUP BY action_prevue').all(semaine);
        const compte = {};
        rows.forEach(function (r) { compte[r.action_prevue === null ? 'aucune' : r.action_prevue] = r.n; });

        res.json({
            success: true,
            semaine,
            phase: phaseAffichee(semaine),
            generique: compte.generique || 0,
            coaching_mental: compte.coaching_mental || 0,
            tournoi: compte.tournoi || 0,
            surface_dur: compte.surface_dur || 0,
            surface_terre: compte.surface_terre || 0,
            surface_herbe: compte.surface_herbe || 0,
            surfaceTotal: (compte.surface_dur || 0) + (compte.surface_terre || 0) + (compte.surface_herbe || 0),
            repos: compte.repos || 0,
            afk: compte.afk || 0,
            aucune: compte.aucune || 0,
            totalJoueurs: rows.reduce(function (s, r) { return s + r.n; }, 0)
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Compare ce que le calendrier STATIQUE (CALENDRIER_TOURNOIS) dit devoir exister
// pour un circuit/une semaine, avec ce qui existe REELLEMENT dans la table
// tournois - demande explicite de l'utilisateur, 2026-09-14 (tournoi WTA semaine 7
// et Rotterdam ATP disparus). Pour chaque tournoi attendu, remonte TOUT son
// historique dans tournois (pas seulement la semaine demandee) : un
// tournoiDejaCreeCetteSaison qui bloquerait a tort une recreation a cause d'une
// ligne perimee a une autre semaine devient ainsi visible d'un coup d'oeil.
// Lecture seule. ?circuit=ATP|WTA (obligatoire) + ?position=N ou ?semaine=N.
app.get('/api/admin/verifier-calendrier', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const circuit = req.query.circuit === 'WTA' ? 'WTA' : 'ATP';
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaine = resoudreSemaineDepuisRequete(req, etat.semaine_actuelle);
        const phase = phaseDeSemaine(semaine);

        if (phase.type !== 'tournoi') {
            return res.json({ success: true, semaine, phase, attendus: [], message: 'Cette semaine n\'est pas une semaine de tournoi (Pre-saison ou Semaine 0).' });
        }

        const attendus = CALENDRIER_TOURNOIS
            .filter(function (t) { return t.circuit === circuit && t.semaine_debut === phase.positionSemaine; })
            .map(function (t) {
                const historique = db.prepare('SELECT id, semaine, statut, tour_actuel FROM tournois WHERE calendrier_id = ? ORDER BY semaine DESC').all(t.id);
                // Nombre d'inscrits (reels/total) par edition historique - indispensable
                // pour statuer sur un doublon sans risquer d'effacer une inscription
                // reelle (2026-09-14, cas Rotterdam : 2 editions 'inscriptions' a la fois).
                historique.forEach(function (h) {
                    h.nbInscritsTotal = db.prepare('SELECT COUNT(*) AS n FROM tournoi_joueurs WHERE tournoi_id = ?').get(h.id).n;
                    h.nbInscritsReels = db.prepare('SELECT COUNT(*) AS n FROM tournoi_joueurs WHERE tournoi_id = ? AND est_reel = 1').get(h.id).n;
                    h.inscritsReels = db.prepare(`
                        SELECT tj.nom, u.pseudo AS coach FROM tournoi_joueurs tj
                        LEFT JOIN players p ON p.id = tj.player_id
                        LEFT JOIN users u ON u.id = p.user_id
                        WHERE tj.tournoi_id = ? AND tj.est_reel = 1
                    `).all(h.id);
                    h.nbListeAttente = db.prepare('SELECT COUNT(*) AS n FROM tournoi_liste_attente WHERE calendrier_id = ? AND semaine = ?').get(t.id, h.semaine).n;
                });
                const surCetteSemaine = historique.find(function (h) { return h.semaine === semaine; });
                return {
                    calendrierId: t.id,
                    nom: t.nom,
                    dejaCreeCetteSaison: tournoiDejaCreeCetteSaison(t.id, semaine),
                    existeSurCetteSemaine: !!surCetteSemaine,
                    surCetteSemaine: surCetteSemaine || null,
                    historiqueComplet: historique
                };
            });

        res.json({ success: true, semaine, phase, attendus });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Recherche d'un joueur reel (admin) - utilitaire de diagnostic pour les
// corrections ponctuelles de donnees (age, nationalite...). Retourne les valeurs
// exactes stockees (prenom/nom sans reformatage) pour cibler une migration.
app.get('/api/admin/chercher-joueur', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const q = '%' + String(req.query.q || '').trim() + '%';
        const lignes = db.prepare(`
            SELECT p.id, p.type, p.prenom, p.nom, p.age, p.taille, p.nationalite, p.statut,
                   u.id AS user_id, u.pseudo AS coach
            FROM players p JOIN users u ON u.id = p.user_id
            WHERE p.prenom LIKE ? COLLATE NOCASE OR p.nom LIKE ? COLLATE NOCASE OR u.pseudo LIKE ? COLLATE NOCASE
            ORDER BY p.nom, p.prenom
        `).all(q, q, q);
        res.json({ success: true, joueurs: lignes });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Historique (admin) des inscriptions/desinscriptions/coeurs d'un joueur reel, plus
// recent en premier (table inscription_historique, 2026-11-12).
app.get('/api/admin/inscription-historique/:playerId', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const lignes = db.prepare('SELECT * FROM inscription_historique WHERE player_id = ? ORDER BY id DESC LIMIT 500').all(Number(req.params.playerId))
            .map(function (l) {
                const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === l.calendrier_id; });
                return Object.assign({}, l, { tournoi: entree ? entree.nom : l.calendrier_id, semaineAffichee: l.semaine != null ? positionSemaineAffichee(l.semaine) : null });
            });
        res.json({ success: true, historique: lignes });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Diagnostic (admin) de la planification d'un joueur reel : ce qui a ete soumis
// (planning_historique, trace permanente), ce qui est encore en attente (plannings),
// ce que le moteur a reellement credite (journal_semaine_joueur) et pourquoi une
// semaine pourrait etre consideree "engagee" (tournoi tire non termine) - sert a
// comprendre un entrainement "pas pris en compte" (2026-09-21, joueur id 121).
app.get('/api/admin/diagnostic-planning/:playerId', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const id = Number(req.params.playerId);
        const joueur = db.prepare('SELECT id, prenom, nom, type, user_id, points_experience, condition, xp_repartition_en_attente, service, retour, coup_droit_revers, effet, volee, deplacement, puissance, resistance FROM players WHERE id = ?').get(id);
        if (!joueur) return res.status(404).json({ error: 'Joueur introuvable.' });
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        res.json({
            success: true, joueur, semaineActuelle: etat.semaine_actuelle, phase: phaseAffichee(etat.semaine_actuelle),
            soumissions: db.prepare('SELECT semaine, action, horodatage FROM planning_historique WHERE player_id = ? ORDER BY id DESC LIMIT 30').all(id),
            planningsEnAttente: db.prepare('SELECT semaine, action FROM plannings WHERE player_id = ? ORDER BY semaine').all(id),
            validationsXp: db.prepare('SELECT semaine, repartition, total, points_experience, horodatage FROM xp_repartition_historique WHERE player_id = ? ORDER BY id DESC LIMIT 20').all(id),
            journal: db.prepare(`SELECT semaine, action_prevue, tournoi_nom, xp_credite, horodatage,
                service_avant, service_apres, retour_avant, retour_apres, coup_droit_revers_avant, coup_droit_revers_apres,
                effet_avant, effet_apres, volee_avant, volee_apres, deplacement_avant, deplacement_apres,
                puissance_avant, puissance_apres, resistance_avant, resistance_apres
                FROM journal_semaine_joueur WHERE player_id = ? ORDER BY semaine DESC LIMIT 12`).all(id),
            tournoisEngages: db.prepare(`
                SELECT t.id, t.nom, t.semaine, t.statut, t.tour_actuel, tj.tour_elimine
                FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
                WHERE tj.player_id = ? AND tj.est_reel = 1 AND t.statut != 'termine' ORDER BY t.semaine
            `).all(id),
            // Favoris (coeur "Programmer l'inscription des l'ouverture") : la ligne reste
            // visible tant qu'elle n'a pas ete convertie en inscription reelle
            // (tournoi_liste_attente) - jamais supprimee automatiquement en cas d'echec
            // (cf. commentaire dans executerAvancementSemaine, "Auto-inscription des favoris").
            favoris: db.prepare('SELECT calendrier_id, semaine FROM tournoi_favoris WHERE player_id = ? ORDER BY semaine').all(id)
                .map(function (f) {
                    const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === f.calendrier_id; });
                    return Object.assign({}, f, {
                        nom: entree ? entree.nom : f.calendrier_id,
                        inscrit: !!db.prepare('SELECT 1 FROM tournoi_liste_attente WHERE calendrier_id = ? AND semaine = ? AND player_id = ?').get(f.calendrier_id, f.semaine, id),
                        tournoiStatut: (db.prepare('SELECT statut FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(f.calendrier_id, f.semaine) || {}).statut || null
                    });
                }),
            // Condition/blessure a chacune des semaines ou l'inscription automatique
            // aurait pu/du se declencher (utile pour un favori qui n'a jamais pris :
            // "blesse" a ce moment-la bloque l'inscription, cf. inscrireJoueurAuTournoi).
            conditionParSemaine: db.prepare('SELECT semaine, condition_avant, condition_apres FROM journal_semaine_joueur WHERE player_id = ? ORDER BY semaine DESC LIMIT 12').all(id)
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// ---------- Scouting perso (admin) ----------
// Outil de suivi prive de l'admin (jamais un onglet du menu, jamais accessible a un
// coach normal) : classement XP + fiche match par match. Pour SES PROPRES joueurs
// (players.user_id = req.userId), toutes les valeurs sont exactes (l'admin a de
// toute facon acces a tout). Pour tout AUTRE joueur, uniquement des estimations
// reconstruites a partir de donnees deja publiques (scores de match, tours
// atteints, surface jouee) et des regles connues du jeu (erosion, automatismes,
// perte de forme par style) - jamais une lecture directe de forme/mental_courant/
// niveau reels d'un joueur qui n'est pas le sien, par choix explicite de
// l'utilisateur, 2026-09-28, meme si l'admin pourrait techniquement y acceder.

// Total XP credite (entrainement + tournoi, meme pool) sur la saison en cours,
// semaine par semaine - alimente les puces "Parcours" et le total "XP au plus".
// "semaine > debutSaison" (jamais BETWEEN, borne inclusive) : debutSaison est
// l'absolu de la Semaine 0 elle-meme (borne EXCLUE, meme convention que partout
// ailleurs dans server.js, ex. /api/classement/:userId) - une comparaison
// inclusive faisait apparaitre une semaine "Snull" (positionSemaineAffichee rend
// null pour la Pre-saison/S0, bug signale par l'utilisateur, 2026-09-28).
function xpParSemaineSaison(playerId, debutSaison, semaineActuelle) {
    return db.prepare(`
        SELECT semaine, xp_credite, action_prevue, tournoi_nom FROM journal_semaine_joueur
        WHERE player_id = ? AND semaine > ? AND semaine <= ? ORDER BY semaine
    `).all(playerId, debutSaison, semaineActuelle);
}

// Jeux totaux d'un score ("6-3, 7-5" -> 21) - utilise pour estimer la perte de
// forme (totalJeux x taux) sans jamais lire la forme reelle d'un adversaire.
function jeuxTotalDuScore(score) {
    if (!score) return 0;
    return score.split(',').reduce(function (somme, set) {
        const parts = set.trim().split('-').map(Number);
        if (parts.length !== 2 || parts.some(isNaN)) return somme;
        return somme + parts[0] + parts[1];
    }, 0);
}

// Mental max ESTIME pour un joueur qui n'est pas le mien : rejoue la formule
// reelle (appliquerEtatPostMatch : mental_max += pointsImportants * 0.1, taux
// "Mental d'acier" 0.15 ignore car le style est confidentiel) a partir du
// TELETEXTE de chacun de ses matchs de tournoi cette saison - matchs.evenements
// est deja public pour tout match de tournoi (bracket consultable par n'importe
// quel coach, cf. /api/matchs/detail), donc compter les evenements de type
// "point_important" ne lit rien de prive. Rejoue aussi la reduction globale de
// fin de Grand Chelem (evenements_globaux, -2/3 de l'exces au-dela de 100),
// appliquee a TOUT le monde a la meme semaine, donc elle aussi publique. Part
// d'une base de 100 (valeur de creation, remise a ce niveau chaque Pre-saison).
// Mental max ET mental courant ESTIMES ensemble (le second a besoin du premier au
// fil de l'eau, pas seulement au final : un "repos" restaure le mental courant au
// niveau du mental max DU MOMENT - cf. executerAvancementSemaine, ordre.action ===
// 'repos' -> mentalCourant = player.mental_max). Perte de mental courant par match
// = bareme reel PERTE_MENTAL_COURANT(categorie du tournoi, tour atteint), lu
// directement sur matchs.numero_tour (public, deja affiche sur toute fiche de
// tournoi) - jamais une approximation la ou la vraie donnee est disponible.
// Meme repartition semaine 1/semaine 2 que automatismesEstimes pour les tournois
// 2 semaines (matchs.semaine porte toujours la semaine de DEBUT) : les 3 premiers
// tours joues en semaine 1, le reste en semaine 2 (deroulement sequentiel reel du
// moteur, CRENEAUX_TOUR_2_SEMAINES_S1/_S2).
function mentalEstime(playerId, debutSaison, semaineActuelle) {
    const lignes = db.prepare(`
        SELECT m.id, m.tournoi_id, m.semaine, m.numero_tour, m.evenements, t.categorie, t.calendrier_id
        FROM matchs m JOIN tournois t ON t.id = m.tournoi_id
        WHERE m.player_id = ? AND m.tournoi_id IS NOT NULL AND m.semaine > ? AND m.semaine <= ?
        ORDER BY m.tournoi_id, m.id
    `).all(playerId, debutSaison, semaineActuelle);

    const parTournoi = new Map();
    lignes.forEach(function (l) {
        if (!parTournoi.has(l.tournoi_id)) parTournoi.set(l.tournoi_id, []);
        parTournoi.get(l.tournoi_id).push(l);
    });

    const parSemaine = new Map();
    function bucket(semaine) {
        if (!parSemaine.has(semaine)) parSemaine.set(semaine, { points: 0, perte: 0 });
        return parSemaine.get(semaine);
    }
    parTournoi.forEach(function (matchsTournoi) {
        const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === matchsTournoi[0].calendrier_id; });
        const duree = entree ? entree.duree : 1;
        matchsTournoi.forEach(function (m, index) {
            const semaineReelle = (duree > 1 && index >= 3) ? m.semaine + 1 : m.semaine;
            if (semaineReelle <= debutSaison || semaineReelle > semaineActuelle) return;
            let ev = [];
            try { ev = JSON.parse(m.evenements) || []; } catch (e) { ev = []; }
            const n = ev.filter(function (e) { return e && e.type === 'point_important'; }).length;
            const b = bucket(semaineReelle);
            b.points += n;
            b.perte += perteMentalCourant(m.categorie, m.numero_tour);
        });
    });

    const reductionsParSemaine = new Set(
        db.prepare('SELECT DISTINCT semaine FROM evenements_globaux WHERE semaine > ? AND semaine <= ?').all(debutSaison, semaineActuelle)
            .map(function (r) { return r.semaine; })
    );
    const reposParSemaine = new Set(
        db.prepare("SELECT DISTINCT semaine FROM journal_semaine_joueur WHERE player_id = ? AND action_prevue = 'repos' AND semaine > ? AND semaine <= ?")
            .all(playerId, debutSaison, semaineActuelle).map(function (r) { return r.semaine; })
    );

    let mentalMax = 100, mentalCourant = 100;
    for (let s = debutSaison + 1; s <= semaineActuelle; s++) {
        const b = parSemaine.get(s);
        if (b) {
            mentalMax += b.points * 0.1;
            mentalCourant = Math.max(0, mentalCourant - b.perte);
        }
        if (reductionsParSemaine.has(s) && mentalMax > 100) mentalMax -= (mentalMax - 100) * (2 / 3);
        if (reposParSemaine.has(s)) mentalCourant = mentalMax;
    }
    return {
        mentalMax: Math.round(mentalMax * 10) / 10,
        mentalCourant: Math.round(mentalCourant * 10) / 10
    };
}

// Automatismes ESTIMES (dur/terre/herbe) pour un joueur qui n'est pas le mien :
// regle simplifiee demandee explicitement par l'utilisateur (2026-09-28) - +3 par
// match de tournoi joue sur cette surface CETTE semaine-la (jamais +15, qui
// suppose un entrainement de surface non public ; jamais +6 "Reperage", style
// confidentiel), -5 les semaines sans match sur cette surface. Part de 0 (valeur
// de creation, remise a ce niveau chaque Pre-saison). Plafonne 0-30 comme en jeu.
// IMPORTANT : matchs.semaine porte TOUJOURS la semaine de DEBUT du tournoi, meme
// pour un tour joue durant sa 2e semaine (Grand Chelem, M1000 96 places) - sans
// corriger ca, la 2e semaine d'un tel tournoi paraissait "sans match" et perdait
// 5 au lieu de gagner 3, y compris pour un joueur qui venait de LE REMPORTER (bug
// signale par l'utilisateur, 2026-09-28, cas de David Heinzo vainqueur de l'Open
// d'Australie affiche a 0 partout). On etale donc chaque match sur TOUTES les
// semaines couvertes par la duree reelle du tournoi (CALENDRIER_TOURNOIS.duree).
function automatismesEstimes(playerId, debutSaison, semaineActuelle) {
    // parSemaine : semaine -> { surface: nombre de matchs joues cette semaine-la }.
    // Le +3 s'applique PAR MATCH (regle explicite de l'utilisateur), pas par semaine :
    // un tournoi 1 semaine a 5-6 tours doit compter jusqu'a 5-6 fois +3, pas 1 seule fois.
    const parSemaine = new Map();
    function ajouter(semaine, surface, nombre) {
        if (semaine <= debutSaison || semaine > semaineActuelle || nombre <= 0) return;
        if (!parSemaine.has(semaine)) parSemaine.set(semaine, {});
        const bucket = parSemaine.get(semaine);
        bucket[surface] = (bucket[surface] || 0) + nombre;
    }

    // Compte les vrais matchs (pas DISTINCT sur semaine/surface, qui ecrasait a tort
    // tous les tours d'un meme tournoi joues la meme semaine en une seule occurrence).
    const parTournoi = new Map();
    db.prepare(`
        SELECT m.tournoi_id, m.semaine, m.surface, t.calendrier_id FROM matchs m
        JOIN tournois t ON t.id = m.tournoi_id
        WHERE m.player_id = ? AND m.tournoi_id IS NOT NULL AND m.semaine > ? AND m.semaine <= ?
    `).all(playerId, debutSaison, semaineActuelle).forEach(function (r) {
        if (!parTournoi.has(r.tournoi_id)) {
            parTournoi.set(r.tournoi_id, { semaine: r.semaine, surface: r.surface, calendrier_id: r.calendrier_id, nombre: 0 });
        }
        parTournoi.get(r.tournoi_id).nombre++;
    });

    parTournoi.forEach(function (info) {
        const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === info.calendrier_id; });
        const duree = entree ? entree.duree : 1;
        if (duree <= 1) {
            ajouter(info.semaine, info.surface, info.nombre);
        } else {
            // matchs.semaine porte toujours la semaine de DEBUT du tournoi, meme pour
            // les tours joues en 2e semaine (bug deja corrige une fois pour la marque
            // "joue"/"pas joue" - ici il faut en plus repartir le VRAI nombre de tours).
            // Le moteur (CRENEAUX_TOUR_2_SEMAINES_S1/_S2) joue toujours les tours 1-3 en
            // semaine 1 puis les suivants en semaine 2, donc le parcours sequentiel d'un
            // joueur se decoupe forcement pareil : les 3 premiers tours en semaine 1, le
            // reste en semaine 2.
            const semaine1 = Math.min(info.nombre, 3);
            const semaine2 = info.nombre - semaine1;
            ajouter(info.semaine, info.surface, semaine1);
            ajouter(info.semaine + 1, info.surface, semaine2);
        }
    });

    const valeurs = { dur: 0, terre: 0, herbe: 0 };
    for (let s = debutSaison + 1; s <= semaineActuelle; s++) {
        const jouees = parSemaine.get(s) || {};
        SURFACES.forEach(function (surf) {
            const n = jouees[surf] || 0;
            valeurs[surf] = n > 0 ? Math.min(30, valeurs[surf] + 3 * n) : Math.max(0, valeurs[surf] - 5);
        });
    }
    return valeurs;
}

// Semaine absolue a partir de laquelle jeu_etat.budget_creation_accumule existe
// reellement (fonctionnalite ajoutee le 2026-09-02 - avant, le budget de creation
// valait toujours 120 pile, l'accumulateur n'existant pas encore). Calibre via
// semaines_reelles (ancrage reel <-> semaine absolue), jamais suppose, pour ne
// jamais faire gonfler a tort un budget reconstruit sur une periode ou la regle
// n'existait pas.
function semaineLancementAccumulateur() {
    const row = db.prepare("SELECT MAX(semaine) AS s FROM semaines_reelles WHERE debut_reel <= '2026-09-02T00:00:00.000Z'").get();
    return (row && row.s) || 1;
}

// Reconstruit la valeur qu'avait REELEMENT jeu_etat.budget_creation_accumule au
// debut d'une semaine passee - meme formule exacte que executerAvancementSemaine
// (moulinette a l'entree en Pre-saison, +70% de la moyenne des XP credites la
// semaine precedente aux joueurs reels actifs sur une transition tournoi->tournoi),
// rejouee ici a partir de journal_semaine_joueur (deja accessible en entier en tant
// qu'admin - un total agrege sur TOUS les joueurs, jamais une valeur privee d'un
// seul). La colonne live ne donne que la valeur ACTUELLE, jamais son historique -
// indispensable pour reconstituer le budget de creation d'un joueur inscrit il y a
// plusieurs semaines. Memoise par semaine (identique pour tout le monde).
const _cacheBudgetAccumule = new Map();
function budgetAccumuleALaSemaine(semaineCible) {
    if (_cacheBudgetAccumule.has(semaineCible)) return _cacheBudgetAccumule.get(semaineCible);
    let accumulateur = 0;
    for (let s = semaineLancementAccumulateur(); s < semaineCible; s++) {
        const phaseActuelle = phaseDeSemaine(s);
        const phaseSuivante = phaseDeSemaine(s + 1);
        if (phaseSuivante.type === 'presaison') {
            accumulateur = moulinetteDeLaValeur(accumulateur);
        } else if (phaseActuelle.type === 'tournoi' && phaseSuivante.type === 'tournoi') {
            const lignes = db.prepare(`
                SELECT jsj.player_id, jsj.xp_credite FROM journal_semaine_joueur jsj
                JOIN players p ON p.id = jsj.player_id
                WHERE jsj.semaine = ? AND p.statut = 'valide'
            `).all(s);
            const actifs = lignes.filter(function (l) {
                const dernieres = db.prepare(`
                    SELECT action_prevue FROM journal_semaine_joueur
                    WHERE player_id = ? AND semaine <= ? ORDER BY semaine DESC LIMIT ?
                `).all(l.player_id, s, SEMAINES_INACTIVITE_EXCLUSION);
                if (dernieres.length < SEMAINES_INACTIVITE_EXCLUSION) return true;
                return !dernieres.every(function (d) { return d.action_prevue === 'afk'; });
            });
            if (actifs.length > 0) {
                const moyenne = actifs.reduce(function (s2, l) { return s2 + (l.xp_credite || 0); }, 0) / actifs.length;
                accumulateur += RATIO_BUDGET_RATTRAPAGE * moyenne;
            }
        }
    }
    _cacheBudgetAccumule.set(semaineCible, accumulateur);
    return accumulateur;
}

// Estimation des 8 competences techniques d'un joueur qui n'est pas le mien, par
// PALIERS DE 24 (regle simplifiee donnee explicitement par l'utilisateur,
// 2026-09-28) : point de depart = budget de creation reconstruit (voir
// budgetAccumuleALaSemaine) a sa semaine d'inscription (premiere ligne trouvee
// dans journal_semaine_joueur), reparti a parts EGALES sur les 8 competences -
// seule hypothese neutre possible, la vraie repartition choisie a la creation
// n'etant jamais publique. Chaque semaine ensuite, dans l'ordre exact du moteur
// (erosion puis XP) : erosion d'1 point par tranche de 24 deja acquise sur chaque
// competence (floor(valeur/24), jamais sous 0), puis l'XP reellement credite cette
// semaine-la (deja public) reparti a parts egales sur les 8 (plafond 100 chacune,
// hypothese neutre egalement - impossible de savoir ou un coach a vraiment mis son
// XP). Approximation valable "en moyenne", jamais une vraie valeur individuelle.
function competencesEstimees(playerId, semaineActuelle) {
    const premiereSemaine = db.prepare('SELECT MIN(semaine) AS s FROM journal_semaine_joueur WHERE player_id = ?').get(playerId).s;
    if (!premiereSemaine) return null;

    const phaseInscription = phaseDeSemaine(premiereSemaine);
    const budgetDepart = phaseInscription.type === 'tournoi'
        ? BUDGET_POINTS + Math.round(budgetAccumuleALaSemaine(premiereSemaine))
        : BUDGET_POINTS;
    const depart = budgetDepart / 8;
    const valeurs = {};
    COMPETENCES.forEach(function (c) { valeurs[c] = depart; });

    const xpParSemaine = new Map(
        db.prepare('SELECT semaine, xp_credite FROM journal_semaine_joueur WHERE player_id = ? AND semaine > ?').all(playerId, premiereSemaine)
            .map(function (r) { return [r.semaine, r.xp_credite || 0]; })
    );

    let erosionTotale = 0;
    for (let s = premiereSemaine + 1; s <= semaineActuelle; s++) {
        if (phaseDeSemaine(s - 1).type === 'tournoi') {
            COMPETENCES.forEach(function (c) {
                const perte = Math.floor(valeurs[c] / 24);
                erosionTotale += perte;
                valeurs[c] = Math.max(0, valeurs[c] - perte);
            });
        }
        const part = (xpParSemaine.get(s) || 0) / 8;
        COMPETENCES.forEach(function (c) { valeurs[c] = Math.min(MAX_COMPETENCE, valeurs[c] + part); });
    }

    const parCompetence = {};
    COMPETENCES.forEach(function (c) { parCompetence[c] = Math.round(valeurs[c] * 10) / 10; });
    const total = Math.round(COMPETENCES.reduce(function (s, c) { return s + valeurs[c]; }, 0));
    return { parCompetence, total, semaineInscription: premiereSemaine, erosionTotale };
}

// Erosion REELLE (pas estimee) pour un joueur qui EST le mien : rejoue la vraie
// formule du moteur (floor(valeur * 0.04) par competence, uniquement quand la
// semaine quittee etait une semaine de tournoi) a partir des vraies valeurs
// "avant" deja enregistrees chaque semaine dans journal_semaine_joueur - jamais
// une estimation la ou l'historique exact existe deja.
function erosionExacte(playerId, semaineActuelle) {
    const lignes = db.prepare(`
        SELECT semaine, service_avant, retour_avant, coup_droit_revers_avant, effet_avant,
               volee_avant, deplacement_avant, puissance_avant, resistance_avant
        FROM journal_semaine_joueur WHERE player_id = ? AND semaine <= ? ORDER BY semaine
    `).all(playerId, semaineActuelle);
    let total = 0;
    lignes.forEach(function (l) {
        if (phaseDeSemaine(l.semaine - 1).type !== 'tournoi') return;
        COMPETENCES.forEach(function (c) {
            const val = l[c + '_avant'];
            if (val === null || val === undefined) return;
            total += Math.floor(val * 0.04);
        });
    });
    return total;
}

// Historique hebdomadaire (journal_semaine_joueur) d'UN joueur, avec la colonne
// "*_apres" corrigee - cf. commentaire detaille dans /api/admin/scouting/joueur/
// ci-dessous, qui utilisait cette logique en ligne avant qu'elle ne soit factorisee
// ici pour etre reutilisee aussi par la Simulation de saison (semaines deja jouees
// de la saison en cours, affichees avant les semaines simulees).
const CHAMPS_AVANT_APRES = [
    'forme', 'mental', 'mental_max', 'usure', 'energie', 'condition',
    'automatismes_dur', 'automatismes_terre', 'automatismes_herbe'
].concat(COMPETENCES);
function historiqueCorrigeDuJoueur(player) {
    const historique = db.prepare('SELECT * FROM journal_semaine_joueur WHERE player_id = ? ORDER BY semaine').all(player.id);
    const valeurLive = {
        forme: player.forme, mental: player.mental_courant, mental_max: player.mental_max,
        usure: player.usure, energie: player.points_energie, condition: player.condition,
        automatismes_dur: player.surface_dur_automatismes, automatismes_terre: player.surface_terre_automatismes,
        automatismes_herbe: player.surface_herbe_automatismes
    };
    COMPETENCES.forEach(function (c) { valeurLive[c] = player[c]; });
    return historique.map(function (h, i) {
        const suivant = historique[i + 1];
        const corrige = Object.assign({}, h);
        CHAMPS_AVANT_APRES.forEach(function (champ) {
            const cleAvant = champ + '_avant';
            const cleApres = champ + '_apres';
            if (suivant && suivant[cleAvant] !== null && suivant[cleAvant] !== undefined) {
                corrige[cleApres] = suivant[cleAvant];
            } else {
                corrige[cleApres] = valeurLive[champ];
            }
        });
        return corrige;
    });
}

// Alertes kine (matchs.kine_intervenu, pose a la degradation REELLE de condition -
// narre publiquement dans le teletexte de tout match de tournoi, jamais une donnee
// confidentielle) : nombre recu dans la saison en cours, et depuis le dernier repos
// (jamais avant le debut de la saison, qui remet de toute facon la condition a "en
// forme" - un repos d'une saison precedente n'a plus de sens comme point de depart).
// Toujours EXACT, pour n'importe quel joueur (jamais une estimation, cf. commentaire
// ci-dessus sur la nature publique de cette donnee).
// Compte les ALERTES (pas les matchs) : un meme match peut en contenir plusieurs
// (ex. Fatigue puis Diminue), chacune ecrite comme un evenement 'kine' (ou
// 'abandon' si elle mene a la blessure) au nom de "Toi" = le joueur de la ligne
// matchs (la ligne miroir d'un reel-vs-reel a deja Toi/Adversaire inverses).
// Avant le 2026-11-13, comptait 1 par match (kine_intervenu), d'ou "1 alerte"
// affiche pour un match qui en avait eu 2 (signale par l'utilisateur).
function nbAlertesKineDansMatch(evenementsJson) {
    let evenements = [];
    try { evenements = JSON.parse(evenementsJson || '[]'); } catch (e) { return 1; }
    const n = evenements.filter(function (e) {
        return e && (e.type === 'kine' || e.type === 'abandon') && /\bToi\b/.test(e.texte || '');
    }).length;
    return Math.max(1, n); // kine_intervenu = 1 garantit au moins une alerte
}

function alertesKine(playerId, debutSaison) {
    const dernierRepos = db.prepare("SELECT MAX(semaine) AS s FROM journal_semaine_joueur WHERE player_id = ? AND action_prevue = 'repos'").get(playerId).s;
    const depuisRepos = Math.max(dernierRepos || 0, debutSaison);
    const lignes = db.prepare('SELECT semaine, evenements FROM matchs WHERE player_id = ? AND kine_intervenu = 1').all(playerId)
        .map(function (r) { return { semaine: r.semaine, n: nbAlertesKineDansMatch(r.evenements) }; });
    const somme = function (seuil) {
        return lignes.reduce(function (total, l) { return total + (l.semaine > seuil ? l.n : 0); }, 0);
    };
    return { saison: somme(debutSaison), depuisRepos: somme(depuisRepos) };
}

app.get('/api/admin/scouting/classement/:circuit', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const circuit = req.params.circuit === 'WTA' ? 'WTA' : 'ATP';
        const type = circuit === 'WTA' ? 'joueuse' : 'joueur';
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;
        const positionSaisonBrute = ((semaineActuelle - 1) % LONGUEUR_SAISON) + 1;
        const debutSaison = semaineActuelle - positionSaisonBrute + 2;
        const rangs = calculerRangsLiveGlobal(circuit);

        const joueurs = db.prepare("SELECT * FROM players WHERE type = ? AND statut = 'valide'").all(type);
        const classement = joueurs.map(function (p) {
            const estMoi = Number(p.user_id) === Number(req.userId);
            const xpSemaines = xpParSemaineSaison(p.id, debutSaison, semaineActuelle);
            const xpTotal = xpSemaines.reduce(function (s, l) { return s + (l.xp_credite || 0); }, 0);

            const matchsSaison = db.prepare('SELECT surface, vainqueur, score, tournoi_id FROM matchs WHERE player_id = ? AND semaine > ? AND semaine <= ? AND tournoi_id IS NOT NULL')
                .all(p.id, debutSaison, semaineActuelle);
            const victoires = matchsSaison.filter(function (m) { return m.vainqueur === 'joueur'; }).length;
            const defaites = matchsSaison.length - victoires;
            const tournois = new Set(matchsSaison.map(function (m) { return m.tournoi_id; })).size;
            // Forme perdue ESTIMEE (taux "normal" par defaut, le style choisi etant
            // confidentiel pour un adversaire) - jamais lue depuis players.forme.
            const formePerdueEstimee = estMoi ? null : Math.round(matchsSaison.reduce(function (s, m) { return s + jeuxTotalDuScore(m.score) * 0.10; }, 0) * 10) / 10;
            const mentalEstimation = estMoi ? null : mentalEstime(p.id, debutSaison, semaineActuelle);
            const kine = alertesKine(p.id, debutSaison);

            return {
                id: p.id, nom: p.prenom + ' ' + p.nom, estMoi,
                classementLive: rangs.get('joueur:' + p.id) || null,
                xpTotalSaison: xpTotal,
                // action : 'repos'/'generique'/'afk'/'tournoi'/... - le journal hebdomadaire
                // n'est jamais expose a un autre coach dans le jeu normal, mais cet outil est
                // reserve a l'admin et deja construit sur ce meme journal (XP), demande
                // explicite de l'utilisateur, 2026-09-28 ("comment savoir quand y'a un repos").
                xpParSemaine: xpSemaines.map(function (l) {
                    return {
                        semaine: positionSemaineAffichee(l.semaine), xp: l.xp_credite,
                        action: l.action_prevue,
                        actionLibelle: l.action_prevue === 'tournoi' ? 'Tournoi : ' + l.tournoi_nom : (LABELS_ACTION_COURTS[l.action_prevue] || l.action_prevue || '?')
                    };
                }),
                tournois, victoires, defaites,
                formePerdueEstimee,
                alertesKineSaison: kine.saison, alertesKineDepuisRepos: kine.depuisRepos,
                // Exact uniquement pour ses propres joueurs - estime (jamais lu tel quel)
                // pour tout autre joueur, voir commentaire en tete de section.
                formeActuelle: estMoi ? p.forme : null,
                mentalMax: estMoi ? p.mental_max : mentalEstimation.mentalMax,
                mentalCourant: estMoi ? p.mental_courant : mentalEstimation.mentalCourant,
                automatismes: estMoi
                    ? { dur: p.surface_dur_automatismes, terre: p.surface_terre_automatismes, herbe: p.surface_herbe_automatismes }
                    : automatismesEstimes(p.id, debutSaison, semaineActuelle),
                competences: estMoi
                    ? { total: COMPETENCES.reduce(function (s, c) { return s + p[c]; }, 0), parCompetence: null, estime: false }
                    : (function () { const e = competencesEstimees(p.id, semaineActuelle); return e ? Object.assign({ estime: true }, e) : null; })(),
                // Total de points perdus a l'erosion hebdomadaire depuis l'inscription -
                // exact pour ses propres joueurs (rejoue a partir des vraies valeurs
                // "avant" du journal), estime pour les autres (meme simplification que
                // la case Competences, voir competencesEstimees).
                erosion: estMoi
                    ? { total: erosionExacte(p.id, semaineActuelle), estime: false }
                    : (function () { const e = competencesEstimees(p.id, semaineActuelle); return e ? { total: e.erosionTotale, estime: true } : null; })()
            };
        }).sort(function (a, b) { return b.xpTotalSaison - a.xpTotalSaison; });

        res.json({ success: true, circuit, saison: phaseAffichee(semaineActuelle).numeroSaison, semaineActuelle, classement });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Fiche detaillee Scouting (admin) : match par match / semaine par semaine, mais
// RESERVEE aux propres joueurs de l'admin (demande explicite de l'utilisateur -
// meme en tant qu'admin, on ne se donne pas ce niveau de detail sur un joueur qui
// n'est pas le sien, cf. classement Scouting ci-dessus qui reste, lui, ouvert a
// tout le monde en estimation). Tout ici est exact (donnees reelles, jamais estimees).
app.get('/api/admin/scouting/joueur/:playerId', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const player = db.prepare('SELECT * FROM players WHERE id = ?').get(Number(req.params.playerId));
        if (!player) return res.status(404).json({ error: 'Joueur introuvable.' });
        if (Number(player.user_id) !== Number(req.userId)) {
            return res.status(403).json({ error: 'Cette fiche detaillee est reservee a tes propres joueurs.' });
        }

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;
        const positionSaisonBrute = ((semaineActuelle - 1) % LONGUEUR_SAISON) + 1;
        const debutSaison = semaineActuelle - positionSaisonBrute + 2;
        const circuit = player.type === 'joueuse' ? 'WTA' : 'ATP';
        const rangs = calculerRangsLiveGlobal(circuit);

        const kine = alertesKine(player.id, debutSaison);

        // "*_apres" corrige (bug avant=apres injustifie sur une semaine avec matchs
        // joues) - cf. commentaire detaille sur historiqueCorrigeDuJoueur.
        const historiqueCorrige = historiqueCorrigeDuJoueur(player);

        // Courbes Niveau / Points importants par surface, semaine par semaine - meme
        // formule exacte que le moteur (niveauNormal, COEFFICIENTS_SURFACE ; niveau
        // "points importants" = niveau normal - forme + mental courant, cf. CLAUDE.md),
        // rejouee a partir de l'etat de fin de semaine corrige ci-dessus (jamais une
        // estimation, c'est son propre joueur).
        const courbes = { niveau: [], pointsImportants: [] };
        historiqueCorrige.forEach(function (h) {
            const semaineAffichee = positionSemaineAffichee(h.semaine);
            // Semaine de Pre-saison/Semaine 0 (pas de position affichable, "S--" sinon) :
            // exclue des courbes, qui n'ont de sens que semaine de tournoi par semaine
            // de tournoi (reste dans le tableau "Historique hebdomadaire", lui, complet).
            if (semaineAffichee === null) return;
            const pointNiveau = { semaine: semaineAffichee };
            const pointMental = { semaine: semaineAffichee };
            SURFACES.forEach(function (surf) {
                const coefs = COEFFICIENTS_SURFACE[surf];
                let total = 0;
                COMPETENCES.forEach(function (c) { total += (h[c + '_apres'] || 0) * coefs[c]; });
                total += (h.forme_apres || 0) + (h.energie_apres || 0) + (h['automatismes_' + surf + '_apres'] || 0);
                pointNiveau[surf] = Math.round(total * 10) / 10;
                pointMental[surf] = Math.round((total - (h.forme_apres || 0) + (h.mental_apres || 0)) * 10) / 10;
            });
            courbes.niveau.push(pointNiveau);
            courbes.pointsImportants.push(pointMental);
        });

        const matchsBruts = db.prepare(`
            SELECT matchs.id, matchs.tournoi_id, matchs.semaine, matchs.surface, matchs.vainqueur, matchs.score, matchs.numero_tour, matchs.evenements,
                   tournois.nom AS tournoi_nom, tournois.categorie AS tournoi_categorie,
                   tj1.player_id AS tj1_player_id, tj1.nom AS tj1_nom, tj1.nationalite AS tj1_nationalite,
                   tj2.player_id AS tj2_player_id, tj2.nom AS tj2_nom, tj2.nationalite AS tj2_nationalite
            FROM matchs
            JOIN tournois ON tournois.id = matchs.tournoi_id
            LEFT JOIN tournoi_matchs AS tm ON tm.match_id = matchs.id OR tm.match_id_j2 = matchs.id
            LEFT JOIN tournoi_joueurs AS tj1 ON tj1.id = tm.joueur1_id
            LEFT JOIN tournoi_joueurs AS tj2 ON tj2.id = tm.joueur2_id
            WHERE matchs.player_id = ? AND matchs.tournoi_id IS NOT NULL
            ORDER BY matchs.id
        `).all(player.id);

        // Style de l'ADVERSAIRE a ce match precis (uniquement pour detecter "Marathonien",
        // qui majore de 50% la perte de forme de son adversaire, regle PDF) - reconstruit
        // depuis SON PROPRE style_choisi, indexe par le nombre de ses vrais matchs deja
        // joues dans ce tournoi avant celui-ci (meme convention que styleDuMatch, cf.
        // appliquerEtatPostMatch qui passe exactement ce style comme styleAdversaire pour
        // un adversaire reel - jamais pour un bot/rival, qui n'a pas de style_choisi).
        // N'expose jamais le style complet d'un autre coach ailleurs que ce diagnostic
        // interne au calcul de la forme perdue de SON PROPRE joueur.
        const stylesAdversaireCache = new Map();
        function styleAdversaireDuMatch(tournoiId, adversairePlayerId, monMatchId) {
            if (!adversairePlayerId) return null;
            const cle = tournoiId + ':' + adversairePlayerId;
            if (!stylesAdversaireCache.has(cle)) {
                const ligne = db.prepare('SELECT style_choisi FROM tournoi_joueurs WHERE tournoi_id = ? AND player_id = ? AND est_reel = 1').get(tournoiId, adversairePlayerId);
                let styles = [];
                try { styles = ligne && ligne.style_choisi ? JSON.parse(ligne.style_choisi) : []; } catch (e) { styles = []; }
                stylesAdversaireCache.set(cle, styles);
            }
            const index = db.prepare('SELECT COUNT(*) AS n FROM matchs WHERE tournoi_id = ? AND player_id = ? AND id < ?').get(tournoiId, adversairePlayerId, monMatchId).n;
            return stylesAdversaireCache.get(cle)[index] || null;
        }

        // Style de jeu utilise a CHAQUE match, reconstitue depuis
        // tournoi_joueurs.style_choisi (tableau choisi a l'avance, un style par tour -
        // cf. /api/tournois/styles) : le Nieme match deja joue par le joueur dans un
        // tournoi correspond a l'index N (0-based) de ce tableau, meme logique que
        // styleDuTourCourant utilisee par le moteur pour le PROCHAIN tour. Toujours
        // exact (jamais confidentiel pour ses propres joueurs).
        const stylesParTournoi = new Map();
        const compteurParTournoi = new Map();
        function styleDuMatch(tournoiId) {
            if (!stylesParTournoi.has(tournoiId)) {
                const ligne = db.prepare('SELECT style_choisi FROM tournoi_joueurs WHERE tournoi_id = ? AND player_id = ? AND est_reel = 1').get(tournoiId, player.id);
                let styles = [];
                try { styles = ligne && ligne.style_choisi ? JSON.parse(ligne.style_choisi) : []; } catch (e) { styles = []; }
                stylesParTournoi.set(tournoiId, styles);
                compteurParTournoi.set(tournoiId, 0);
            }
            const index = compteurParTournoi.get(tournoiId);
            compteurParTournoi.set(tournoiId, index + 1);
            return stylesParTournoi.get(tournoiId)[index] || null;
        }

        res.json({
            success: true,
            joueur: {
                id: player.id, nom: player.prenom + ' ' + player.nom, type: player.type,
                nationalite: player.nationalite, drapeau: drapeau(player.nationalite),
                classementLive: rangs.get('joueur:' + player.id) || null,
                forme: player.forme, mentalCourant: player.mental_courant, mentalMax: player.mental_max,
                usure: player.usure, energie: player.points_energie, condition: player.condition,
                automatismes: { dur: player.surface_dur_automatismes, terre: player.surface_terre_automatismes, herbe: player.surface_herbe_automatismes },
                competences: COMPETENCES.reduce(function (o, c) { o[c] = player[c]; return o; }, {})
            },
            erosionTotale: erosionExacte(player.id, semaineActuelle),
            alertesKineSaison: kine.saison,
            alertesKineDepuisRepos: kine.depuisRepos,
            courbes,
            historique: historiqueCorrige.map(function (h) {
                return {
                    semaine: positionSemaineAffichee(h.semaine),
                    action: h.action_prevue,
                    actionLibelle: h.action_prevue === 'tournoi' ? 'Tournoi : ' + h.tournoi_nom : (LABELS_ACTION_COURTS[h.action_prevue] || h.action_prevue || '?'),
                    xp: h.xp_credite,
                    forme: { avant: h.forme_avant, apres: h.forme_apres },
                    mentalCourant: { avant: h.mental_avant, apres: h.mental_apres },
                    mentalMax: { avant: h.mental_max_avant, apres: h.mental_max_apres },
                    condition: { avant: h.condition_avant, apres: h.condition_apres },
                    automatismes: {
                        dur: { avant: h.automatismes_dur_avant, apres: h.automatismes_dur_apres },
                        terre: { avant: h.automatismes_terre_avant, apres: h.automatismes_terre_apres },
                        herbe: { avant: h.automatismes_herbe_avant, apres: h.automatismes_herbe_apres }
                    }
                };
            }),
            matchs: matchsBruts.map(function (m) {
                // meme regle que /api/matchs/:userId (jeSuisTj1) : la seule comparaison
                // fiable pour determiner qui je suis dans le duel est le player_id (un
                // lambda/bot n'a jamais de player_id).
                const jeSuisTj1 = m.tj1_player_id === player.id;
                const adversaireNom = jeSuisTj1 ? m.tj2_nom : m.tj1_nom;
                const adversaireNationalite = jeSuisTj1 ? m.tj2_nationalite : m.tj1_nationalite;
                const adversairePlayerId = jeSuisTj1 ? m.tj2_player_id : m.tj1_player_id;

                const monStyle = styleDuMatch(m.tournoi_id);
                const adversaireStyle = styleAdversaireDuMatch(m.tournoi_id, adversairePlayerId, m.id);
                const totalJeux = jeuxTotalDuScore(m.score);
                const tauxPerteForme = (monStyle === 'prudence' ? 0.08 : (monStyle === 'en_avant' ? 0.12 : 0.10)) * (adversaireStyle === 'marathonien' ? 1.5 : 1);
                const formePerdue = Math.round(totalJeux * tauxPerteForme * 10) / 10;

                let evenements = [];
                try { evenements = m.evenements ? JSON.parse(m.evenements) : []; } catch (e) { evenements = []; }
                const pointsImportants = evenements.filter(function (e) { return e && e.type === 'point_important'; }).length;
                const tauxGainMentalMax = monStyle === 'mental_acier' ? 0.15 : 0.1;
                const mentalMaxGagne = Math.round(pointsImportants * tauxGainMentalMax * 10) / 10;

                return {
                    semaine: positionSemaineAffichee(m.semaine), tournoi: m.tournoi_nom, tour: m.numero_tour,
                    surface: m.surface, victoire: m.vainqueur === 'joueur', score: m.score,
                    adversaireNom: adversaireNom || '?', adversaireDrapeau: drapeau(adversaireNationalite),
                    style: monStyle, formePerdue, mentalMaxGagne,
                    adversaireMarathonien: adversaireStyle === 'marathonien'
                };
            })
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Donnees de reference pour l'outil "Simulation" (admin, uniquement ses propres
// joueurs) : etat actuel du joueur + calendrier REEL des tournois de son circuit
// pour chaque semaine restante de la saison en cours (lu directement dans
// CALENDRIER_TOURNOIS, le vrai gabarit recurrent - les instances de tournois futures
// n'existent pas encore en base tant que leur semaine de tirage n'est pas arrivee).
// Le calcul semaine par semaine de la simulation elle-meme se fait cote client (JS),
// pour rester interactif comme un tableur, a partir de ces donnees + des constantes
// de regle dupliquees dans la page (meme convention "aucun fichier JS partage" que
// le reste du site).
app.get('/api/admin/scouting/simulation-data/:playerId', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const player = db.prepare('SELECT * FROM players WHERE id = ?').get(Number(req.params.playerId));
        if (!player) return res.status(404).json({ error: 'Joueur introuvable.' });
        if (Number(player.user_id) !== Number(req.userId)) {
            return res.status(403).json({ error: 'Cette simulation est reservee a tes propres joueurs.' });
        }

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;
        const positionSaisonBrute = ((semaineActuelle - 1) % LONGUEUR_SAISON) + 1;
        const debutSaison = semaineActuelle - positionSaisonBrute + 2;
        const circuit = player.type === 'joueuse' ? 'WTA' : 'ATP';
        const derniereSemainePlanifiable = finSaisonAbsolue(semaineActuelle);

        // Semaines DEJA JOUEES de la saison en cours (S1 a maintenant), affichees en
        // lecture seule avant les semaines simulees - demande explicite de l'utilisateur
        // pour voir la progression depuis le vrai debut de saison, pas seulement a
        // partir d'aujourd'hui. Tout est exact (donnees reelles), meme regle d'erosion
        // -4%/floor que le reste de l'outil (pas d'approximation necessaire ici, les
        // valeurs par semaine sont deja connues).
        let xpCumuleSaison = 0;
        const historiquePasse = historiqueCorrigeDuJoueur(player)
            .filter(function (h) { return h.semaine > debutSaison && h.semaine <= semaineActuelle; })
            .map(function (h) {
                xpCumuleSaison += h.xp_credite || 0;
                let erosionSemaine = 0;
                if (phaseDeSemaine(h.semaine - 1).type === 'tournoi') {
                    COMPETENCES.forEach(function (c) {
                        const val = h[c + '_avant'];
                        if (val !== null && val !== undefined) erosionSemaine += Math.floor(val * 0.04);
                    });
                }
                const xpTotal = Math.round(COMPETENCES.reduce(function (s, c) { return s + (h[c + '_apres'] || 0); }, 0));
                return {
                    semaine: h.semaine, position: positionSemaineAffichee(h.semaine),
                    actionLibelle: h.action_prevue === 'tournoi' ? 'Tournoi : ' + h.tournoi_nom : (LABELS_ACTION_COURTS[h.action_prevue] || h.action_prevue || '?'),
                    // Energie en DEBUT de semaine (energie de fin de semaine precedente +
                    // regeneration S5/S9/..., meme regle que executerAvancementSemaine) -
                    // pas energie_apres "corrige" (= fin de semaine, cout du tournoi deja
                    // deduit), pour rester coherent avec les semaines simulees.
                    xp: h.xp_credite, xpCumule: xpCumuleSaison, xpTotal, erosionSemaine,
                    energie: (h.energie_avant !== null && h.energie_avant !== undefined)
                        ? Math.min(100, h.energie_avant + (function () { const p = positionSemaineAffichee(h.semaine); return (p !== null && p >= 5 && (p - 5) % 4 === 0) ? 5 : 0; })())
                        : h.energie_apres
                };
            });

        const semaines = [];
        for (let s = semaineActuelle + 1; s <= derniereSemainePlanifiable; s++) {
            const phase = phaseDeSemaine(s);
            if (phase.type !== 'tournoi') continue;
            const tournoisSemaine = CALENDRIER_TOURNOIS.filter(function (t) {
                return t.circuit === circuit && t.semaine_debut === phase.positionSemaine;
            }).map(function (t) {
                const labels = calculerLabelsTours(t.taille_tableau, t.format);
                return {
                    id: t.id, nom: t.nom, categorie: String(t.categorie), surface: t.surface,
                    duree: t.duree, nbTours: labels.length, labelsTours: labels
                };
            });
            semaines.push({ semaine: s, position: phase.positionSemaine, tournois: tournoisSemaine });
        }

        // Semaines ou le mental max de TOUS les joueurs reels perd les 2/3 de son exces
        // au-dela de 100 (PDF, a l'issue de Miami/Wimbledon/US Open - cf.
        // EVENEMENTS_REDUCTION_MENTAL) : signalees au client pour les mettre en evidence
        // ET pour appliquer la meme reduction dans la projection (jusqu'ici absente de
        // la simulation, qui pouvait donc surestimer le mental max projete). Positions
        // dans la saison (comme s.position), pas des semaines absolues.
        // +duree (pas -1) : l'evenement se produit REELLEMENT pendant la 2e semaine du
        // tournoi (semaine_debut + duree - 1), mais cette semaine-la est une ligne
        // "Suite du tournoi (verrouillee)" qui n'affiche aucun etat - la marque visuelle
        // est donc placee sur la PREMIERE semaine suivante ou l'effet est effectivement
        // visible (demande explicite de l'utilisateur, "la ou l'effet est visible").
        const positionsReductionMental = ['miami', 'wimbledon', 'us-open'].map(function (nom) {
            const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.circuit === circuit && t.id === circuit.toLowerCase() + '-' + nom; });
            return entree ? entree.semaine_debut + entree.duree : null;
        }).filter(function (p) { return p !== null; });

        const ligneSauvegarde = db.prepare('SELECT plan FROM simulations_scouting WHERE player_id = ?').get(player.id);
        let planSauvegarde = null;
        if (ligneSauvegarde) {
            try { planSauvegarde = JSON.parse(ligneSauvegarde.plan); } catch (e) { planSauvegarde = null; }
        }

        res.json({
            success: true,
            joueur: {
                id: player.id, nom: player.prenom + ' ' + player.nom, type: player.type, circuit,
                forme: player.forme, mentalCourant: player.mental_courant, mentalMax: player.mental_max,
                usure: player.usure, energie: player.points_energie, condition: player.condition,
                automatismes: { dur: player.surface_dur_automatismes, terre: player.surface_terre_automatismes, herbe: player.surface_herbe_automatismes },
                competences: COMPETENCES.reduce(function (o, c) { o[c] = player[c]; return o; }, {}),
                xpEnAttente: player.points_experience
            },
            semaineActuelle,
            derniereSemainePlanifiable,
            historiquePasse,
            xpCumuleSaison,
            semaines,
            positionsReductionMental,
            planSauvegarde
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Sauvegarde/ecrase le plan en cours d'edition de la Simulation de saison (bouton
// dedie) - un seul brouillon par joueur. Demande explicite de l'utilisateur : la
// planification d'une saison entiere se perdait des qu'il quittait la page.
app.post('/api/admin/scouting/simulation-data/:playerId/sauvegarder', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const player = db.prepare('SELECT id, user_id FROM players WHERE id = ?').get(Number(req.params.playerId));
        if (!player) return res.status(404).json({ error: 'Joueur introuvable.' });
        if (Number(player.user_id) !== Number(req.userId)) {
            return res.status(403).json({ error: 'Cette simulation est reservee a tes propres joueurs.' });
        }
        const plan = req.body.plan;
        if (!plan || typeof plan !== 'object') {
            return res.status(400).json({ error: 'Plan invalide.' });
        }
        db.prepare(`
            INSERT INTO simulations_scouting (player_id, plan, date_maj) VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(player_id) DO UPDATE SET plan = excluded.plan, date_maj = CURRENT_TIMESTAMP
        `).run(player.id, JSON.stringify(plan));
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Diagnostic (admin) du "dernier carre" (4 joueurs ayant le plus progresse) d'un
// tournoi a elimination directe, avec leur niveau de jeu sur la surface du tournoi -
// le niveau est normalement confidentiel (jamais expose a un autre coach), cette route
// reste donc reservee a l'admin. Demande explicite de l'utilisateur, 2026-09-25.
app.get('/api/admin/derniers-carres/:calendrierId', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const calendrierId = req.params.calendrierId;
        const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === calendrierId; });
        if (!entree) return res.status(404).json({ error: 'Tournoi introuvable dans le calendrier.' });

        // Le plus recent d'abord (l'edition en cours ou la derniere jouee).
        const tournoi = db.prepare("SELECT * FROM tournois WHERE calendrier_id = ? AND statut != 'inscriptions' ORDER BY semaine DESC LIMIT 1").get(calendrierId);
        if (!tournoi) return res.status(404).json({ error: 'Aucune edition tiree au sort pour ce tournoi.' });

        const labelsTours = calculerLabelsTours(tournoi.taille_tableau, tournoi.format);
        function profondeur(tourElimine) {
            if (tourElimine === 'Vainqueur') return labelsTours.length;
            if (tourElimine === null) return labelsTours.length - 1; // encore en lice = suppose aussi loin que possible
            const idx = labelsTours.indexOf(tourElimine);
            return idx === -1 ? -1 : idx;
        }

        const joueurs = db.prepare("SELECT * FROM tournoi_joueurs WHERE tournoi_id = ? AND nom != 'BYE'").all(tournoi.id);
        const classes = joueurs.map(function (j) {
            return {
                nom: j.nom, estReel: !!j.est_reel, tourElimine: j.tour_elimine,
                profondeur: profondeur(j.tour_elimine),
                niveau: j.est_reel
                    ? (function () {
                        const p = db.prepare('SELECT * FROM players WHERE id = ?').get(j.player_id);
                        return p ? Math.round(niveauNormal(p, tournoi.surface) * 10) / 10 : null;
                    })()
                    : j.niveau
            };
        }).sort(function (a, b) { return b.profondeur - a.profondeur; });

        res.json({ success: true, calendrierId, tournoi: { id: tournoi.id, semaine: tournoi.semaine, statut: tournoi.statut, surface: tournoi.surface }, dernierCarre: classes.slice(0, 4), classementComplet: classes });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Diagnostic (admin) DE TOUT LE CALENDRIER en une seule requete : balaie chaque entree
// de CALENDRIER_TOURNOIS et signale toute entree dont au moins une instance
// 'inscriptions'/'a_venir' n'est PAS a sa position attendue cette saison (meme defaut
// que Rotterdam Open/Qatar Open Doha, corrige le 2026-09-24) - sert a verifier le
// calendrier entier d'un coup plutot que tournoi par tournoi. N'inclut jamais les
// instances 'termine' (Saison 0/bots ou editions deja jouees, jamais concernees).
app.get('/api/admin/diagnostic-calendrier-complet', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const toutes = db.prepare("SELECT id, calendrier_id, semaine, statut, tour_actuel FROM tournois WHERE statut != 'termine'").all();
        const parCalendrierId = new Map();
        toutes.forEach(function (t) {
            if (!parCalendrierId.has(t.calendrier_id)) parCalendrierId.set(t.calendrier_id, []);
            parCalendrierId.get(t.calendrier_id).push(t);
        });

        const suspects = [];
        const manquants = [];
        const debut = etat.semaine_actuelle + 1;
        const finOuvert = debut + 4;

        CALENDRIER_TOURNOIS.forEach(function (entree) {
            const instances = parCalendrierId.get(entree.id) || [];
            instances.forEach(function (t) {
                t.phase = phaseAffichee(t.semaine);
                t.positionEcart = t.phase.type === 'tournoi' ? t.phase.positionSemaine - entree.semaine_debut : null;
            });
            const enDefaut = instances.filter(function (t) { return t.positionEcart !== 0; });
            if (enDefaut.length > 0) {
                suspects.push({
                    calendrierId: entree.id, nom: entree.nom, circuit: entree.circuit, positionAttendue: entree.semaine_debut,
                    instances: instances.map(function (t) {
                        return {
                            semaine: t.semaine, statut: t.statut, positionEcart: t.positionEcart,
                            nbReels: db.prepare('SELECT COUNT(*) AS n FROM tournoi_joueurs WHERE tournoi_id = ? AND est_reel = 1').get(t.id).n
                        };
                    })
                });
            }
            // Signale aussi une entree qui DEVRAIT deja avoir un pool ouvert cette saison
            // (sa position tombe dans la fenetre des 5 prochaines semaines) mais n'en a
            // AUCUNE instance a la bonne position - autre symptome possible d'un decalage
            // de calendrier (jamais cree faute de correspondance de position). Categorie
            // 'finals' exclue (creee a S-1 seulement, cf. genererEntrantsFinals).
            if (entree.categorie !== 'finals') {
                let positionDansLaFenetre = false;
                for (let s = debut; s <= finOuvert; s++) {
                    const ph = phaseDeSemaine(s);
                    if (ph.type === 'tournoi' && ph.positionSemaine === entree.semaine_debut) { positionDansLaFenetre = true; break; }
                }
                const aLaBonnePosition = instances.some(function (t) { return t.positionEcart === 0; });
                if (positionDansLaFenetre && !aLaBonnePosition) {
                    manquants.push({ calendrierId: entree.id, nom: entree.nom, circuit: entree.circuit, positionAttendue: entree.semaine_debut });
                }
            }
        });

        res.json({ success: true, semaineActuelle: etat.semaine_actuelle, phaseActuelle: phaseAffichee(etat.semaine_actuelle), fenetreVisible: { debut, finOuvert }, nbEntreesCalendrier: CALENDRIER_TOURNOIS.length, suspects, manquants });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Diagnostic (admin) de toutes les instances d'un meme calendrier_id (toutes saisons/
// semaines confondues) : sert a comprendre un tournoi qui "disparait" du calendrier
// browsable (/api/tournois/calendrier, filtre par tournoiDejaCreeCetteSaison) tout en
// restant verrouille sur la fiche joueur (qui lit directement tournoi_joueurs/tournois,
// jamais ce filtre) - signale par l'utilisateur, 2026-09-24 (Rotterdam Open).
app.get('/api/admin/diagnostic-tournoi/:calendrierId', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const calendrierId = req.params.calendrierId;
        const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === calendrierId; });
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();

        const instances = db.prepare('SELECT id, semaine, statut, tour_actuel FROM tournois WHERE calendrier_id = ? ORDER BY semaine').all(calendrierId);
        instances.forEach(function (t) {
            t.phase = phaseAffichee(t.semaine);
            t.positionAttendue = entree ? entree.semaine_debut : null;
            t.positionEcart = entree ? (t.phase.type === 'tournoi' ? t.phase.positionSemaine - entree.semaine_debut : null) : null;
            t.reels = db.prepare(`
                SELECT p.id, p.prenom, p.nom, tj.est_reel FROM tournoi_joueurs tj JOIN players p ON p.id = tj.player_id
                WHERE tj.tournoi_id = ? AND tj.est_reel = 1
            `).all(t.id);
            // Reproduction exacte du filtre de /api/tournois/calendrier : masque cette
            // instance de la liste browsable si une AUTRE ligne (calendrier_id identique)
            // existe a moins de LONGUEUR_SAISON/2 semaines d'ecart.
            t.masqueeDuCalendrier = instances.some(function (autre) { return autre.id !== t.id && autre.semaine !== undefined && Math.abs(autre.semaine - t.semaine) < LONGUEUR_SAISON / 2; });
        });

        res.json({ success: true, calendrierId, entree, semaineActuelle: etat.semaine_actuelle, phaseActuelle: phaseAffichee(etat.semaine_actuelle), longueurSaison: LONGUEUR_SAISON, instances });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Diagnostic (admin) du niveau des bots d'un tournoi : moyenne du niveau de jeu
// des joueurs reels REELLEMENT INSCRITS (celle qui calibre les bots), moyenne du
// circuit (repli), bande 50-70 % qui en decoule, et niveau stocke de chaque bot
// (fige au tirage par recalerNiveauxBotsTournoi).
app.get('/api/admin/tournoi-niveaux/:calendrierId/:semaine', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const tournoi = db.prepare('SELECT * FROM tournois WHERE calendrier_id = ? AND semaine = ?')
            .get(req.params.calendrierId, Number(req.params.semaine));
        if (!tournoi) {
            return res.status(404).json({ error: 'Tournoi introuvable pour ce calendrier_id / cette semaine.' });
        }

        const surface = tournoi.surface;
        const infoReel = function (p) {
            return { nom: p.prenom + ' ' + p.nom, nationalite: p.nationalite, niveauSurface: Math.round(niveauNormal(p, surface)) };
        };

        const type = tournoi.circuit === 'ATP' ? 'joueur' : 'joueuse';
        const reelsCircuit = db.prepare("SELECT * FROM players WHERE type = ? AND statut = 'valide'").all(type)
            .map(infoReel).sort(function (a, b) { return b.niveauSurface - a.niveauSurface; });
        const reelsInscrits = db.prepare(`
            SELECT p.* FROM tournoi_joueurs tj JOIN players p ON p.id = tj.player_id
            WHERE tj.tournoi_id = ? AND tj.est_reel = 1
        `).all(tournoi.id).map(infoReel).sort(function (a, b) { return b.niveauSurface - a.niveauSurface; });

        const moyenneCircuit = moyenneNiveauJeuReels(tournoi.circuit, surface);
        const moyenne = moyenneNiveauReelsTournoi(tournoi.id, tournoi.circuit, surface); // celle qui calibre
        const sourceReference = reelsInscrits.length > 0 ? 'inscrits du tournoi' : 'moyenne du circuit (aucun inscrit reel)';

        const rangs = calculerRangsLiveGlobal(tournoi.circuit);
        const bots = db.prepare("SELECT nom, nationalite, niveau, rival_id FROM tournoi_joueurs WHERE tournoi_id = ? AND est_reel = 0 AND nom != 'BYE'").all(tournoi.id)
            .map(function (b) { return { nom: b.nom, nationalite: b.nationalite, niveau: b.niveau, rangLive: b.rival_id ? (rangs.get('rival:' + b.rival_id) || null) : null }; })
            .sort(function (a, b) { return b.niveau - a.niveau; });

        res.json({
            success: true,
            tournoi: { id: tournoi.id, nom: tournoi.nom, circuit: tournoi.circuit, surface: surface, taille_tableau: tournoi.taille_tableau, semaine: tournoi.semaine, statut: tournoi.statut, tour_actuel: tournoi.tour_actuel },
            sourceReference,
            moyenneReference: Math.round(moyenne * 10) / 10,
            moyenneNiveauReelsInscrits: reelsInscrits.length ? Math.round((reelsInscrits.reduce(function (s, r) { return s + r.niveauSurface; }, 0) / reelsInscrits.length) * 10) / 10 : null,
            moyenneNiveauReelsCircuit: Math.round(moyenneCircuit * 10) / 10,
            bandeBots: { pourcentage: '50-70 %', bas: Math.round(moyenne * 0.50), haut: Math.round(moyenne * 0.70) },
            nbReelsInscrits: reelsInscrits.length,
            reelsInscrits,
            nbReelsCircuit: reelsCircuit.length,
            reelsCircuit,
            bots,
            botsStats: bots.length ? {
                min: Math.min.apply(null, bots.map(function (b) { return b.niveau; })),
                max: Math.max.apply(null, bots.map(function (b) { return b.niveau; })),
                moyenne: Math.round(bots.reduce(function (s, b) { return s + b.niveau; }, 0) / bots.length)
            } : null
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Simulation "dry-run" (admin) d'un tableau deja tire : rejoue le tournoi N fois
// EN MEMOIRE, sans jamais rien ecrire en base (aucun INSERT/UPDATE) - juste pour
// projeter des resultats plausibles a partir des inscrits/niveaux ACTUELS. Reprend
// la meme logique de niveau que le vrai moteur (niveauNormal + bonus de
// dispositions + style + mental sur les points importants pour un joueur reel,
// niveau stocke tel quel pour un bot), mais SIMPLIFIE la degradation physique
// d'un tour a l'autre au sein d'une meme simulation : seule la FORME baisse
// (meme formule que appliquerEtatPostMatch), le mental/l'usure/la condition
// restent figes a leur valeur actuelle du joueur - et rien de tout ca n'est
// jamais persiste, chaque simulation repart de l'etat REEL actuel. Les tournois
// en poules (Masters de fin de saison) ne sont pas geres ici.
function resoudreMatchDryRun(tournoi, j1, j2, label, tourIndex, meilleurDe5, estIndoor, premiersToursMax, getSnapshotReel) {
    if (!j1.est_reel && !j2.est_reel) {
        const r = simulerMatch(j1.niveau, j1.niveau + BONUS_POINTS_IMPORTANTS_BOT, j2.niveau, j2.niveau + BONUS_POINTS_IMPORTANTS_BOT, null, undefined, null, undefined, 0, 0, meilleurDe5);
        return r.vainqueur === 'A' ? j1 : j2;
    }

    const contexteBase = { estDemiOuFinale: label === '1/2 finale' || label === 'Finale', tourIndex: tourIndex, premiersToursMax: premiersToursMax, estIndoor: estIndoor };

    if (j1.est_reel !== j2.est_reel) {
        const reel = j1.est_reel ? j1 : j2, bot = j1.est_reel ? j2 : j1;
        const snap = getSnapshotReel(reel.player_id);
        const niveauNormalBrut = niveauNormal(snap, tournoi.surface, (reel.energie_misee || 0) * 5);
        const bonus = calculerBonusDispositions(snap, bot, Object.assign({ esTeteDeSerie: !!reel.tete_de_serie, adversaireEsTeteDeSerie: !!bot.tete_de_serie }, contexteBase));
        const niveauNormalAvec = niveauNormalBrut + bonus.fixe;
        const niveauMental = niveauNormalAvec - snap.forme + snap.mental_courant;
        const style = styleDuTourCourant(tournoi.id, snap, reel, tourIndex);
        const r = simulerMatch(niveauNormalAvec, niveauMental, bot.niveau, bot.niveau + BONUS_POINTS_IMPORTANTS_BOT, style, snap.mental_courant, null, undefined, bonus.sangFroid, 0, meilleurDe5,
            { forme: snap.forme, pointsEnergie: snap.points_energie, condition: snap.condition, type: snap.type });
        const taux = style === 'prudence' ? 0.08 : (style === 'en_avant' ? 0.12 : 0.10);
        snap.forme = Math.max(0, snap.forme - r.totalJeux * taux);
        return r.vainqueur === 'A' ? reel : bot;
    }

    // 2 vrais joueurs (2 coachs differents dans le meme tableau).
    const snap1 = getSnapshotReel(j1.player_id), snap2 = getSnapshotReel(j2.player_id);
    const bonus1 = calculerBonusDispositions(snap1, j2, Object.assign({ esTeteDeSerie: !!j1.tete_de_serie, adversaireEsTeteDeSerie: !!j2.tete_de_serie }, contexteBase));
    const bonus2 = calculerBonusDispositions(snap2, j1, Object.assign({ esTeteDeSerie: !!j2.tete_de_serie, adversaireEsTeteDeSerie: !!j1.tete_de_serie }, contexteBase));
    const niveau1 = niveauNormal(snap1, tournoi.surface, (j1.energie_misee || 0) * 5) + bonus1.fixe;
    const niveau1Mental = niveau1 - snap1.forme + snap1.mental_courant;
    const niveau2 = niveauNormal(snap2, tournoi.surface, (j2.energie_misee || 0) * 5) + bonus2.fixe;
    const niveau2Mental = niveau2 - snap2.forme + snap2.mental_courant;
    const style1 = styleDuTourCourant(tournoi.id, snap1, j1, tourIndex), style2 = styleDuTourCourant(tournoi.id, snap2, j2, tourIndex);
    const r = simulerMatch(niveau1, niveau1Mental, niveau2, niveau2Mental, style1, snap1.mental_courant, style2, snap2.mental_courant, bonus1.sangFroid, bonus2.sangFroid, meilleurDe5,
        { forme: snap1.forme, pointsEnergie: snap1.points_energie, condition: snap1.condition, type: snap1.type },
        { forme: snap2.forme, pointsEnergie: snap2.points_energie, condition: snap2.condition, type: snap2.type });
    const taux1 = style1 === 'prudence' ? 0.08 : (style1 === 'en_avant' ? 0.12 : 0.10);
    const taux2 = style2 === 'prudence' ? 0.08 : (style2 === 'en_avant' ? 0.12 : 0.10);
    snap1.forme = Math.max(0, snap1.forme - r.totalJeux * taux1);
    snap2.forme = Math.max(0, snap2.forme - r.totalJeux * taux2);
    return r.vainqueur === 'A' ? j1 : j2;
}

// Une simulation complete du tableau (entrants fixes, position_tableau deja fige
// par le vrai tirage) -> Map entrant.id -> tour ou il est sorti ('Vainqueur' pour
// le champion). Les BYE sont sautes (jamais un vrai perdant).
function simulerBracketDryRun(tournoi, entrants, labelsTours, meilleurDe5, estIndoor, premiersToursMax) {
    const snapshots = new Map();
    function getSnapshotReel(playerId) {
        if (!snapshots.has(playerId)) snapshots.set(playerId, db.prepare('SELECT * FROM players WHERE id = ?').get(playerId));
        return snapshots.get(playerId);
    }

    let vivants = entrants.slice();
    const parcours = new Map();
    for (let tourIndex = 0; vivants.length > 1; tourIndex++) {
        const label = labelsTours[tourIndex];
        const suivants = [];
        for (let i = 0; i < vivants.length; i += 2) {
            const j1 = vivants[i], j2 = vivants[i + 1];
            let vainqueur;
            if (j1.nom === 'BYE') vainqueur = j2;
            else if (j2.nom === 'BYE') vainqueur = j1;
            else vainqueur = resoudreMatchDryRun(tournoi, j1, j2, label, tourIndex, meilleurDe5, estIndoor, premiersToursMax, getSnapshotReel);
            const perdant = vainqueur === j1 ? j2 : j1;
            if (perdant.nom !== 'BYE') parcours.set(perdant.id, label);
            suivants.push(vainqueur);
        }
        vivants = suivants;
    }
    if (vivants[0]) parcours.set(vivants[0].id, 'Vainqueur');
    return parcours;
}

app.get('/api/admin/simuler-bracket/:calendrierId/:semaine', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const tournoi = db.prepare('SELECT * FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(req.params.calendrierId, Number(req.params.semaine));
        if (!tournoi) {
            return res.status(404).json({ error: 'Tournoi introuvable pour ce calendrier_id / cette semaine.' });
        }
        if (tournoi.format === 'poules') {
            return res.status(400).json({ error: 'Simulation dry-run non disponible pour un format poules (Masters de fin de saison).' });
        }

        const n = Math.min(50, Math.max(1, parseInt(req.query.n, 10) || 20));
        const entree = CALENDRIER_TOURNOIS.find(function (e) { return e.id === tournoi.calendrier_id; });
        const labelsTours = calculerLabelsTours(tournoi.taille_tableau, tournoi.format);
        const nbTours = labelsTours.length;
        const meilleurDe5 = tournoi.circuit === 'ATP' && tournoi.categorie === 'slam';
        const estIndoor = !!(entree && entree.indoor);
        const premiersToursMax = nbTours === 7 ? 2 : 1;

        const entrants = db.prepare('SELECT * FROM tournoi_joueurs WHERE tournoi_id = ? ORDER BY position_tableau').all(tournoi.id);
        if (entrants.length < 2) {
            return res.status(400).json({ error: 'Ce tournoi n a pas encore de tableau (pas tire).' });
        }

        // Pour un joueur reel, tournoi_joueurs.niveau est fige a l'inscription (jamais
        // resynchronise) - on affiche plutot son niveauNormal ACTUEL sur la surface du
        // tournoi (celui reellement utilise par la simulation), pas cette valeur perimee.
        const infoEntrant = function (e) {
            if (!e) return null;
            let niveauAffiche = e.niveau;
            if (e.est_reel && e.player_id) {
                const p = db.prepare('SELECT * FROM players WHERE id = ?').get(e.player_id);
                if (p) niveauAffiche = Math.round(niveauNormal(p, tournoi.surface, (e.energie_misee || 0) * 5));
            }
            return { nom: e.nom, estReel: !!e.est_reel, niveau: niveauAffiche, nationalite: e.nationalite, teteDeSerie: e.tete_de_serie || null };
        };

        const resultats = [];
        for (let run = 0; run < n; run++) {
            const parcours = simulerBracketDryRun(tournoi, entrants, labelsTours, meilleurDe5, estIndoor, premiersToursMax);

            let vainqueur = null;
            let meilleurBot = null, meilleurBotIdx = -1, meilleurBotLabel = null;
            entrants.forEach(function (e) {
                const label = parcours.get(e.id);
                if (label === 'Vainqueur') vainqueur = e;
                if (e.est_reel || e.nom === 'BYE' || !label) return;
                const idx = label === 'Vainqueur' ? labelsTours.length : labelsTours.indexOf(label);
                if (idx > meilleurBotIdx) { meilleurBotIdx = idx; meilleurBot = e; meilleurBotLabel = label; }
            });

            resultats.push({
                vainqueur: infoEntrant(vainqueur),
                meilleurBot: meilleurBot ? Object.assign(infoEntrant(meilleurBot), { tourAtteint: meilleurBotLabel }) : null
            });
        }

        res.json({
            success: true,
            tournoi: { id: tournoi.id, nom: tournoi.nom, circuit: tournoi.circuit, categorie: tournoi.categorie, surface: tournoi.surface, taille_tableau: tournoi.taille_tableau, statut: tournoi.statut },
            n,
            resultats,
            avertissement: "Simulation en memoire uniquement : n'ecrit rien en base (jamais joue pour de vrai). Approximation : seule la forme d'un joueur reel baisse d'un tour a l'autre AU SEIN d'une simulation (meme formule que le vrai moteur) ; mental/usure/condition restent figes a leur valeur actuelle. Chaque simulation repart de l'etat reel actuel des joueurs."
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Liste les tournois 'termine' dont la semaine n'est pas encore arrivee dans la
// partie (tournoi.semaine > jeu_etat.semaine_actuelle) : empreinte exacte de la
// regression du filet d'ancre (2026-09-11, corrigee en commit 3282473) qui a fait
// jouer des tournois de semaine future instantanement au lieu d'attendre leur tour.
// Read-only, aucune ecriture.
app.get('/api/admin/tournois-suspects', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const suspects = db.prepare(`
            SELECT id, calendrier_id, nom, circuit, categorie, semaine, statut, tour_actuel
            FROM tournois
            WHERE statut = 'termine' AND semaine > ?
            ORDER BY semaine, circuit, nom
        `).all(etat.semaine_actuelle);
        res.json({ success: true, semaineActuelle: etat.semaine_actuelle, suspects });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Reparation d'un tournoi simule trop tot par erreur (regression du filet d'ancre,
// 2026-09-11) : ramene un tournoi 'termine' a son etat "vient d'etre tire" (comme
// s'il n'avait jamais ete joue), et tente de restaurer l'etat physique des vrais
// joueurs impliques.
//   - XP de tournoi et cout en energie (1 PE fixe + mise) : RETIRES au montant EXACT
//     et deterministe (bareme XP_TOURNOI pour le tour reellement atteint ; energie_misee
//     stockee sur l'entrant) - jamais besoin du journal pour ces deux-la.
//   - forme/usure/mental(_max)/condition/automatismes/competences : restaures depuis
//     journal_semaine_joueur (ecrit AVANT toute simulation de tour de la semaine,
//     donc *_apres y represente l'etat juste avant les matchs de CE tournoi) -
//     CHAMP PAR CHAMP, car une ligne de journal ancienne (creee avant l'ajout de
//     l'historique physique complet, 2026-08-25) peut n'avoir que forme_avant/apres
//     renseignes et tout le reste NULL (colonnes ajoutees apres coup, jamais
//     retro-remplies) : un champ NULL dans le journal laisse le champ du joueur
//     INCHANGE plutot que de l'ecraser par une valeur absente, et est signale en
//     avertissement.
// GET = apercu (RIEN ecrit) ; POST = applique reellement, dans une transaction.

// val si non-null/undefined, sinon repli (jamais null -> ne jamais ecraser par du vide).
function champOuRepli(val, repli) { return (val === null || val === undefined) ? repli : val; }

const CHAMPS_PHYSIQUES = [
    { cle: 'forme', colApres: 'forme_apres', colPlayer: 'forme' },
    { cle: 'usure', colApres: 'usure_apres', colPlayer: 'usure' },
    { cle: 'mentalCourant', colApres: 'mental_apres', colPlayer: 'mental_courant' },
    { cle: 'mentalMax', colApres: 'mental_max_apres', colPlayer: 'mental_max' },
    { cle: 'condition', colApres: 'condition_apres', colPlayer: 'condition' },
    { cle: 'automatismesDur', colApres: 'automatismes_dur_apres', colPlayer: 'surface_dur_automatismes' },
    { cle: 'automatismesTerre', colApres: 'automatismes_terre_apres', colPlayer: 'surface_terre_automatismes' },
    { cle: 'automatismesHerbe', colApres: 'automatismes_herbe_apres', colPlayer: 'surface_herbe_automatismes' },
    { cle: 'service', colApres: 'service_apres', colPlayer: 'service' },
    { cle: 'retour', colApres: 'retour_apres', colPlayer: 'retour' },
    { cle: 'coupDroitRevers', colApres: 'coup_droit_revers_apres', colPlayer: 'coup_droit_revers' },
    { cle: 'effet', colApres: 'effet_apres', colPlayer: 'effet' },
    { cle: 'volee', colApres: 'volee_apres', colPlayer: 'volee' },
    { cle: 'deplacement', colApres: 'deplacement_apres', colPlayer: 'deplacement' },
    { cle: 'puissance', colApres: 'puissance_apres', colPlayer: 'puissance' },
    { cle: 'resistance', colApres: 'resistance_apres', colPlayer: 'resistance' }
];

// Le journal de la semaine EXACTE demandee peut ne pas exister si le tournoi a
// ete simule alors que la partie n'avait pas encore atteint cette semaine
// (exactement le bug reparé ici : la ligne journal est ecrite au moment ou l'on
// ENTRE dans une semaine, pas au tirage du tournoi). Dans ce cas, la derniere
// ligne de journal connue AVANT cette semaine reste le bon etat de reference :
// rien d'autre n'a pu legitimement modifier forme/usure/mental entre-temps
// puisque la partie etait encore bloquee sur une semaine anterieure.
function dernierJournalAvant(playerId, semaine) {
    return db.prepare('SELECT * FROM journal_semaine_joueur WHERE player_id = ? AND semaine <= ? ORDER BY semaine DESC LIMIT 1').get(playerId, semaine);
}

// Calcule, champ par champ, l'etat physique restaure d'un joueur a partir d'une
// ligne de journal (ou null) - CHAMP PAR CHAMP car une ligne de journal ancienne
// (creee avant l'ajout de l'historique physique complet, 2026-08-25) peut n'avoir
// que forme_avant/apres renseignes et tout le reste NULL (colonnes ajoutees apres
// coup, jamais retro-remplies) : un champ NULL dans le journal laisse le champ du
// joueur INCHANGE plutot que de l'ecraser par une valeur absente.
function planPhysiqueDepuisJournal(player, journal) {
    const champs = {};
    const champsNonRestaures = [];
    CHAMPS_PHYSIQUES.forEach(function (c) {
        const valJournal = journal ? journal[c.colApres] : null;
        const apres = champOuRepli(valJournal, player[c.colPlayer]);
        if (valJournal === null || valJournal === undefined) champsNonRestaures.push(c.cle);
        champs[c.cle] = { avant: player[c.colPlayer], apres: apres };
    });
    return { champs, champsNonRestaures };
}

function planifierAnnulationTournoi(tournoiId) {
    const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
    if (!tournoi) return null;

    const labelsTours = calculerLabelsTours(tournoi.taille_tableau, tournoi.format);
    const nbTours = labelsTours.length;
    const entrants = db.prepare('SELECT * FROM tournoi_joueurs WHERE tournoi_id = ?').all(tournoiId);
    const nbMatchsTableau = db.prepare('SELECT COUNT(*) AS n FROM tournoi_matchs WHERE tournoi_id = ?').get(tournoiId).n;
    const nbPronosAEffacer = db.prepare('SELECT COUNT(*) AS n FROM pronostics WHERE tournoi_id = ? AND points_gagnes IS NOT NULL').get(tournoiId).n;

    const joueurs = [];
    const avertissements = [];

    entrants.forEach(function (e) {
        if (!e.est_reel || !e.player_id || !e.tour_elimine) return;
        const player = db.prepare('SELECT * FROM players WHERE id = ?').get(e.player_id);
        if (!player) { avertissements.push('tournoi_joueurs id ' + e.id + ' : joueur reel introuvable (player_id ' + e.player_id + ').'); return; }

        const idxTour = e.tour_elimine === 'Vainqueur' ? nbTours - 1 : labelsTours.indexOf(e.tour_elimine);
        const bareme = XP_TOURNOI[nbTours];
        const xpARetirer = bareme && idxTour >= 0 ? (bareme[idxTour] || 0) : 0;
        const energieARecrediter = 1 + (e.energie_misee || 0);

        const journal = dernierJournalAvant(e.player_id, tournoi.semaine);
        const nbAlertesKine = db.prepare('SELECT COUNT(*) AS n FROM matchs WHERE tournoi_id = ? AND player_id = ? AND kine_intervenu = 1').get(tournoiId, e.player_id).n;

        const { champs, champsNonRestaures } = planPhysiqueDepuisJournal(player, journal);

        if (!journal) {
            avertissements.push('Aucun journal_semaine_joueur pour ' + player.prenom + ' ' + player.nom + ' (semaine ' + tournoi.semaine + ') - forme/usure/mental/condition/automatismes/competences NE SERONT PAS restaures pour ce joueur (seuls XP et energie, deterministes, le seront).');
        } else if (champsNonRestaures.length) {
            avertissements.push(player.prenom + ' ' + player.nom + ' : journal incomplet (ancienne ligne) - champs NON restaures (laisses tels quels) : ' + champsNonRestaures.join(', ') + '.');
        }
        if (nbAlertesKine > 0) avertissements.push(player.prenom + ' ' + player.nom + ' : ' + nbAlertesKine + ' alerte(s) kine dans ce tournoi (1 caracteristique technique perdue au hasard a chaque fois) - restauree seulement si le journal couvre les competences (cf. ci-dessus).');

        joueurs.push(Object.assign({
            playerId: e.player_id,
            nom: player.prenom + ' ' + player.nom,
            tourAtteint: e.tour_elimine,
            xp: { avant: player.points_experience, retire: xpARetirer, apres: Math.max(0, player.points_experience - xpARetirer) },
            energie: { avant: player.points_energie, recredite: energieARecrediter, apres: player.points_energie + energieARecrediter },
            journalTrouve: !!journal,
            champsNonRestaures: champsNonRestaures
        }, champs));
    });

    return { tournoi, nbTours, nbEntrants: entrants.length, nbMatchsTableauASupprimer: nbMatchsTableau, nbPronosAReinitialiser: nbPronosAEffacer, joueurs, avertissements };
}

// Reparation ciblee d'UN joueur, independante d'un tournoi (2026-09-11) : utile
// quand /api/admin/annuler-tournoi a deja ete applique sur le tournoi fautif AVANT
// que le present correctif n'existe - le premier passage a deja remis
// tour_elimine a NULL sur tournoi_joueurs, donc planifierAnnulationTournoi ne
// retrouve plus qui etait concerne ni jusqu'ou. Ici on part directement du dernier
// journal_semaine_joueur connu (jusqu'a la semaine actuelle par defaut, ou une
// semaine limite explicite en query ?semaine=) et on restaure forme/usure/
// mental/condition/automatismes/competences champ par champ (meme logique que
// planPhysiqueDepuisJournal). Ne touche JAMAIS XP/energie (aucun moyen de savoir
// quel tournoi/combien en retirer une fois tournoi_joueurs deja reinitialise).
// GET = apercu (rien ecrit) ; POST = applique.
function planifierRestaurationJoueur(playerId, semaineLimite) {
    const player = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
    if (!player) return null;
    const journal = dernierJournalAvant(playerId, semaineLimite);
    const { champs, champsNonRestaures } = planPhysiqueDepuisJournal(player, journal);
    const avertissements = [];
    if (!journal) {
        avertissements.push('Aucun journal_semaine_joueur trouve pour ' + player.prenom + ' ' + player.nom + ' avant (ou a) la semaine ' + semaineLimite + ' - rien a restaurer.');
    } else if (champsNonRestaures.length) {
        avertissements.push(player.prenom + ' ' + player.nom + ' : journal incomplet (ligne du ' + journal.horodatage + ', semaine ' + journal.semaine + ') - champs NON restaures (laisses tels quels) : ' + champsNonRestaures.join(', ') + '.');
    }
    return {
        player: { id: player.id, nom: player.prenom + ' ' + player.nom, type: player.type },
        journalSemaine: journal ? journal.semaine : null,
        journalTrouve: !!journal,
        champs,
        champsNonRestaures,
        avertissements
    };
}

app.get('/api/admin/restaurer-physique-joueur/:playerId', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineLimite = req.query.semaine ? Number(req.query.semaine) : etat.semaine_actuelle;
        const plan = planifierRestaurationJoueur(Number(req.params.playerId), semaineLimite);
        if (!plan) return res.status(404).json({ error: 'Joueur introuvable.' });
        res.json({ success: true, apercu: true, appliqueRien: true, semaineLimite, plan });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/admin/restaurer-physique-joueur/:playerId', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineLimite = req.body.semaine ? Number(req.body.semaine) : etat.semaine_actuelle;
        const plan = planifierRestaurationJoueur(Number(req.params.playerId), semaineLimite);
        if (!plan) return res.status(404).json({ error: 'Joueur introuvable.' });

        db.prepare(`
            UPDATE players SET
                forme = ?, usure = ?, mental_courant = ?, mental_max = ?, condition = ?,
                surface_dur_automatismes = ?, surface_terre_automatismes = ?, surface_herbe_automatismes = ?,
                service = ?, retour = ?, coup_droit_revers = ?, effet = ?,
                volee = ?, deplacement = ?, puissance = ?, resistance = ?
            WHERE id = ?
        `).run(
            plan.champs.forme.apres, plan.champs.usure.apres, plan.champs.mentalCourant.apres, plan.champs.mentalMax.apres, plan.champs.condition.apres,
            plan.champs.automatismesDur.apres, plan.champs.automatismesTerre.apres, plan.champs.automatismesHerbe.apres,
            plan.champs.service.apres, plan.champs.retour.apres, plan.champs.coupDroitRevers.apres, plan.champs.effet.apres,
            plan.champs.volee.apres, plan.champs.deplacement.apres, plan.champs.puissance.apres, plan.champs.resistance.apres,
            plan.player.id
        );

        invaliderCachesLourds();
        res.json({ success: true, applique: true, semaineLimite, plan });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/admin/annuler-tournoi/:calendrierId/:semaine', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const tournoi = db.prepare('SELECT * FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(req.params.calendrierId, Number(req.params.semaine));
        if (!tournoi) {
            return res.status(404).json({ error: 'Tournoi introuvable pour ce calendrier_id / cette semaine.' });
        }
        const plan = planifierAnnulationTournoi(tournoi.id);
        res.json({ success: true, apercu: true, appliqueRien: true, plan: { tournoi: plan.tournoi, nbEntrants: plan.nbEntrants, nbMatchsTableauASupprimer: plan.nbMatchsTableauASupprimer, nbPronosAReinitialiser: plan.nbPronosAReinitialiser, joueurs: plan.joueurs, avertissements: plan.avertissements } });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/admin/annuler-tournoi/:calendrierId/:semaine', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const tournoi = db.prepare('SELECT * FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(req.params.calendrierId, Number(req.params.semaine));
        if (!tournoi) {
            return res.status(404).json({ error: 'Tournoi introuvable pour ce calendrier_id / cette semaine.' });
        }
        const plan = planifierAnnulationTournoi(tournoi.id);

        db.transaction(function () {
            db.prepare('UPDATE tournoi_joueurs SET tour_elimine = NULL, points_gagnes = NULL WHERE tournoi_id = ?').run(tournoi.id);
            db.prepare('DELETE FROM tournoi_matchs WHERE tournoi_id = ?').run(tournoi.id);
            db.prepare('DELETE FROM matchs WHERE tournoi_id = ?').run(tournoi.id);
            db.prepare('UPDATE pronostics SET points_gagnes = NULL WHERE tournoi_id = ?').run(tournoi.id);
            // ancre_reset = maintenant : evite que ce tournoi ne reutilise l'ancre
            // (potentiellement vieille de plusieurs jours) de la semaine ingame partagee
            // avec d'autres tournois, ce qui rendrait tous ses creneaux instantanement
            // "dus" et le ferait se re-simuler d'un coup au prochain passage automatique.
            db.prepare("UPDATE tournois SET statut = 'a_venir', tour_actuel = 0, ancre_reset = ? WHERE id = ?").run(new Date().toISOString(), tournoi.id);

            // plan.joueurs porte deja des valeurs "apres" surs pour chaque champ (XP et
            // energie toujours deterministes ; les champs physiques retombent sur la
            // valeur ACTUELLE du joueur - donc inchangee - la ou le journal manquait ou
            // avait une colonne NULL, cf. planifierAnnulationTournoi). Une seule UPDATE,
            // jamais besoin de relire le journal ici.
            const majJoueur = db.prepare(`
                UPDATE players SET
                    points_experience = ?, points_energie = ?, forme = ?, usure = ?,
                    mental_courant = ?, mental_max = ?, condition = ?,
                    surface_dur_automatismes = ?, surface_terre_automatismes = ?, surface_herbe_automatismes = ?,
                    service = ?, retour = ?, coup_droit_revers = ?, effet = ?,
                    volee = ?, deplacement = ?, puissance = ?, resistance = ?
                WHERE id = ?
            `);
            plan.joueurs.forEach(function (j) {
                majJoueur.run(
                    j.xp.apres, j.energie.apres, j.forme.apres, j.usure.apres,
                    j.mentalCourant.apres, j.mentalMax.apres, j.condition.apres,
                    j.automatismesDur.apres, j.automatismesTerre.apres, j.automatismesHerbe.apres,
                    j.service.apres, j.retour.apres, j.coupDroitRevers.apres, j.effet.apres,
                    j.volee.apres, j.deplacement.apres, j.puissance.apres, j.resistance.apres,
                    j.playerId
                );
            });
        })();

        invaliderCachesLourds();
        res.json({ success: true, applique: true, plan: { tournoi: plan.tournoi, nbEntrants: plan.nbEntrants, nbMatchsTableauSupprimes: plan.nbMatchsTableauASupprimer, nbPronosReinitialises: plan.nbPronosAReinitialiser, joueurs: plan.joueurs, avertissements: plan.avertissements } });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/admin/en-attente', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }

        const enAttente = db.prepare(`
            SELECT players.*, users.pseudo AS coach_pseudo
            FROM players
            JOIN users ON users.id = players.user_id
            WHERE players.statut = 'en_attente'
        `).all();
        enAttente.forEach(function (p) { p.coach_pseudo = capitaliserPrenom(p.coach_pseudo); });

        res.json({ success: true, players: enAttente });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Repartition des points de disposition gagnes (intersaison ou Coaching mental) :
// meme principe que /api/repartir-xp (pool consommable partiellement, le reste
// attend). Le plafond de 5/categorie ne s'applique qu'a la creation
// (dispositionsValides), mais deux plafonds DURS s'appliquent ici : 10 points max
// par disposition (MAX_PAR_DISPOSITION_ABSOLU) et 30 points max sur la somme des 7
// (MAX_TOTAL_DISPOSITIONS). Des points de reserve non placables faute de marge
// sont perdus a la prochaine avancee de semaine, comme les points d'XP non utilises.
// Brouillon, jamais applique immediatement (2026-09-14, signale par l'utilisateur :
// avant, valider ici ecrivait tout de suite et definitivement sur les dispositions,
// impossible de revenir dessus). Meme principe que /api/repartir-xp : stocke la
// repartition voulue dans dispositions_gain_en_attente, resoumettre REMPLACE le
// brouillon precedent. Applique reellement par executerAvancementSemaine.
app.post('/api/repartir-dispositions-gain', (req, res) => {
    try {
        const { playerId, repartition } = req.body;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }

        let total = 0;
        let sommeApres = 0;
        const valeurs = {};
        for (const cle of DISPOSITIONS) {
            const valeur = Number((repartition && repartition[cle]) || 0);
            if (!Number.isFinite(valeur) || valeur < 0) {
                return res.status(400).json({ error: 'Valeurs invalides.' });
            }
            const apres = player['disposition_' + cle] + valeur;
            if (apres > MAX_PAR_DISPOSITION_ABSOLU) {
                return res.status(400).json({ error: 'Chaque disposition est plafonnee a ' + MAX_PAR_DISPOSITION_ABSOLU + ' points (' + cle + ' arriverait a ' + apres + ').' });
            }
            sommeApres += apres;
            total += valeur;
            valeurs[cle] = valeur;
        }
        if (total > player.points_dispositions_a_gagner) {
            return res.status(400).json({ error: 'Pas assez de points de disposition disponibles.' });
        }
        if (sommeApres > MAX_TOTAL_DISPOSITIONS) {
            return res.status(400).json({ error: 'Le total des 7 dispositions est plafonne a ' + MAX_TOTAL_DISPOSITIONS + ' points (tu arriverais a ' + sommeApres + ').' });
        }

        db.prepare('UPDATE players SET dispositions_gain_en_attente = ? WHERE id = ?').run(JSON.stringify(valeurs), playerId);

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Retire le brouillon de repartition de points de disposition gagnes, sans rien
// placer - permet de revenir entierement sur son choix avant l'avancee de semaine.
app.post('/api/repartir-dispositions-gain/annuler', (req, res) => {
    try {
        const { playerId } = req.body;
        const player = db.prepare('SELECT id FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        db.prepare('UPDATE players SET dispositions_gain_en_attente = NULL WHERE id = ?').run(playerId);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Retrait obligatoire de points de disposition (perte d'intersaison) : contrairement
// au gain, la resolution doit etre complete en un seul appel (total exact, pas de
// reste en attente) puisqu'elle debloque un ecran obligatoire cote frontend.
app.post('/api/repartir-dispositions-perte', (req, res) => {
    try {
        const { playerId, repartition } = req.body;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }

        let total = 0;
        for (const cle of DISPOSITIONS) {
            const valeur = Number((repartition && repartition[cle]) || 0);
            if (!Number.isFinite(valeur) || valeur < 0) {
                return res.status(400).json({ error: 'Valeurs invalides.' });
            }
            if (player['disposition_' + cle] - valeur < 0) {
                return res.status(400).json({ error: 'Impossible de descendre sous 0 en ' + cle + '.' });
            }
            total += valeur;
        }
        if (total !== player.points_dispositions_a_retirer) {
            return res.status(400).json({ error: 'Le total doit correspondre exactement aux ' + player.points_dispositions_a_retirer + ' points a retirer.' });
        }

        const maj = db.prepare(`
            UPDATE players SET
                disposition_adversite = ?, disposition_coupeur_de_tetes = ?, disposition_dernier_carre = ?,
                disposition_premiers_tours = ?, disposition_sang_froid = ?, disposition_indoor = ?, disposition_rivalite = ?,
                points_dispositions_a_retirer = 0
            WHERE id = ?
        `);
        maj.run(
            player.disposition_adversite - Number((repartition && repartition.adversite) || 0),
            player.disposition_coupeur_de_tetes - Number((repartition && repartition.coupeur_de_tetes) || 0),
            player.disposition_dernier_carre - Number((repartition && repartition.dernier_carre) || 0),
            player.disposition_premiers_tours - Number((repartition && repartition.premiers_tours) || 0),
            player.disposition_sang_froid - Number((repartition && repartition.sang_froid) || 0),
            player.disposition_indoor - Number((repartition && repartition.indoor) || 0),
            player.disposition_rivalite - Number((repartition && repartition.rivalite) || 0),
            playerId
        );

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Repartition obligatoire du budget de competences de la moulinette d'intersaison
// (regle PDF) : contrairement au gain de dispositions, la resolution doit etre
// complete en un seul appel (total exact, pas de reste en attente), puisqu'elle
// debloque un ecran obligatoire cote frontend - meme principe que
// /api/repartir-dispositions-perte. Chaque competence est plafonnee par sa valeur
// de fin de saison (cap_*, deja a 0 pour une competence jamais remplie, ce qui
// interdit naturellement d'y placer des points).
app.post('/api/joueurs/repartir-competences-moulinette', (req, res) => {
    try {
        const { playerId, repartition } = req.body;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        if (player.points_competences_a_repartir <= 0) {
            return res.status(400).json({ error: 'Aucune repartition de moulinette en attente pour ce joueur.' });
        }

        let total = 0;
        const valeurs = {};
        for (const cle of COMPETENCES) {
            const valeur = Number((repartition && repartition[cle]) || 0);
            if (!Number.isFinite(valeur) || valeur < 0) {
                return res.status(400).json({ error: 'Valeurs invalides.' });
            }
            if (valeur > player['cap_' + cle]) {
                return res.status(400).json({ error: 'Impossible de depasser ' + player['cap_' + cle] + ' points en ' + cle + ' (valeur de fin de saison derniere).' });
            }
            valeurs[cle] = valeur;
            total += valeur;
        }
        if (total !== player.points_competences_a_repartir) {
            return res.status(400).json({ error: 'Le total doit correspondre exactement aux ' + player.points_competences_a_repartir + ' points a repartir.' });
        }

        const nouveauNiveau = COMPETENCES.reduce(function (s, c) { return s + valeurs[c]; }, 0) / COMPETENCES.length;

        db.prepare(`
            UPDATE players SET
                service = ?, retour = ?, coup_droit_revers = ?, effet = ?, volee = ?, deplacement = ?, puissance = ?, resistance = ?,
                niveau = ?, points_competences_a_repartir = 0,
                cap_service = 0, cap_retour = 0, cap_coup_droit_revers = 0, cap_effet = 0,
                cap_volee = 0, cap_deplacement = 0, cap_puissance = 0, cap_resistance = 0
            WHERE id = ?
        `).run(
            valeurs.service, valeurs.retour, valeurs.coup_droit_revers, valeurs.effet,
            valeurs.volee, valeurs.deplacement, valeurs.puissance, valeurs.resistance,
            Math.round(nouveauNiveau * 10) / 10,
            playerId
        );

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Deplacement d'1 point de disposition deja acquis (bonus "Coaching mental") : ne
// consomme pas le pool de gain, un compteur separe (points_dispositions_a_deplacer).
// Brouillon, jamais applique immediatement (2026-09-14, meme correctif que
// /api/repartir-dispositions-gain juste au-dessus). Resoumettre REMPLACE le
// brouillon precedent (un seul deplacement possible a la fois). Applique
// reellement par executerAvancementSemaine.
app.post('/api/deplacer-disposition', (req, res) => {
    try {
        const { playerId, depuis, vers } = req.body;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        if (!DISPOSITIONS.includes(depuis) || !DISPOSITIONS.includes(vers) || depuis === vers) {
            return res.status(400).json({ error: 'Categories invalides.' });
        }
        if (player.points_dispositions_a_deplacer <= 0) {
            return res.status(400).json({ error: 'Aucun deplacement disponible.' });
        }
        if (player['disposition_' + depuis] <= 0) {
            return res.status(400).json({ error: 'Cette categorie est deja a 0.' });
        }
        if (player['disposition_' + vers] + 1 > MAX_PAR_DISPOSITION_ABSOLU) {
            return res.status(400).json({ error: 'Chaque disposition est plafonnee a ' + MAX_PAR_DISPOSITION_ABSOLU + ' points, impossible d ajouter un point en ' + vers + '.' });
        }

        db.prepare('UPDATE players SET dispositions_deplacement_en_attente = ? WHERE id = ?').run(JSON.stringify({ depuis, vers }), playerId);

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Retire le brouillon de deplacement, sans rien deplacer.
app.post('/api/deplacer-disposition/annuler', (req, res) => {
    try {
        const { playerId } = req.body;
        const player = db.prepare('SELECT id FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        db.prepare('UPDATE players SET dispositions_deplacement_en_attente = NULL WHERE id = ?').run(playerId);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/admin/decision', (req, res) => {
    try {
        const { playerId, decision, motif } = req.body;

        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        if (decision !== 'valide' && decision !== 'refuse') {
            return res.status(400).json({ error: 'Decision invalide.' });
        }

        if (decision === 'refuse') {
            const player = db.prepare('SELECT user_id FROM players WHERE id = ?').get(playerId);
            if (!player) {
                return res.status(404).json({ error: 'Joueur introuvable.' });
            }
            // Un refus supprime le personnage refuse (et son eventuel binome encore en
            // attente) pour renvoyer le coach vers la creation de personnages plutot que
            // de le laisser bloque sur un statut "Refuse" sans issue. Un personnage deja
            // valide n'est jamais touche. Le motif (facultatif) est conserve sur le
            // compte - la ligne players elle-meme disparait, donc c'est le seul endroit
            // qui survit pour l'afficher au coach au retour sur creation-joueurs.html
            // (demande utilisateur, 2026-08-20).
            db.prepare("DELETE FROM players WHERE user_id = ? AND statut != 'valide'").run(player.user_id);
            db.prepare('UPDATE users SET dernier_refus_motif = ?, dernier_refus_date = ? WHERE id = ?')
                .run((motif || '').trim() || null, new Date().toISOString(), player.user_id);
        } else {
            db.prepare('UPDATE players SET statut = ? WHERE id = ?').run(decision, playerId);
        }

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Liste des coachs (tous les comptes non-admin) avec leur statut redacteur actuel,
// pour l'ecran admin qui accorde/retire ce statut.
app.get('/api/admin/redacteurs', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }

        const coachs = db.prepare("SELECT id, email, pseudo, est_redacteur FROM users WHERE role != 'admin' ORDER BY pseudo").all();
        coachs.forEach(function (c) { c.pseudo = capitaliserPrenom(c.pseudo); });
        res.json({ success: true, coachs });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/admin/redacteur', (req, res) => {
    try {
        const { userId, estRedacteur } = req.body;
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }

        db.prepare('UPDATE users SET est_redacteur = ? WHERE id = ?').run(estRedacteur ? 1 : 0, userId);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Decalage d'affichage du numero de saison (jeu_etat.saison_offset) : permet de
// faire jouer une "saison 0" (bots uniquement, avant toute vraie partie) sans que
// la vraie carriere d'un coach ne demarre visiblement a "Saison 2". N'affecte que
// l'AFFICHAGE et l'indexation des paliers d'intersaison (variationDispositionsIntersaison)
// - jamais les semaines absolues stockees en base ni les fenetres Live/Race, qui
// continuent de raisonner sur phaseDeSemaine brut.
function decalageSaison() {
    const etat = db.prepare('SELECT saison_offset FROM jeu_etat WHERE id = 1').get();
    return (etat && etat.saison_offset) || 0;
}

function phaseAffichee(semaine) {
    const phase = phaseDeSemaine(semaine);
    return Object.assign({}, phase, { numeroSaison: phase.numeroSaison - decalageSaison() });
}

// Position relative (1-52) d'une semaine absolue A L'INTERIEUR DE SA PROPRE SAISON
// - a utiliser partout ou un evenement passe (tournoi joue, palmares, match) affiche
// "Semaine X" a l'utilisateur : jamais le numero absolu brut, qui n'a de sens que
// pour l'implementation (fenetres Live/Race, calcul de saison). Retourne null pour
// une semaine de Pre-saison/Semaine 0 (pas de position de tournoi).
function positionSemaineAffichee(semaine) {
    const phase = phaseDeSemaine(semaine);
    return phase.type === 'tournoi' ? phase.positionSemaine : null;
}

app.get('/api/semaine', (req, res) => {
    try {
        const etat = db.prepare('SELECT semaine_actuelle, saison_lancee FROM jeu_etat WHERE id = 1').get();
        res.json({
            success: true, semaine_actuelle: etat.semaine_actuelle, phase: phaseAffichee(etat.semaine_actuelle),
            prochainAvancementAuto: prochaineEcheanceApres(new Date()).toISOString(),
            saisonLancee: !!etat.saison_lancee
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Semaines (dans [debut, fin]) ou ce joueur reel est selectionne dans la
// composition de sa nation pour une rencontre de Coupe Davis/Fed Cup non
// terminee - pas juste "sa nation joue cette semaine-la" (un joueur non retenu
// dans la composition garde sa planification normale). Utilise par
// /api/planification (fiche joueur) pour verrouiller la semaine, meme principe
// que les tournois individuels. Demande explicite de l'utilisateur, 2026-08-26.
function joueursEngagesCoupeDavis(player, debut, fin) {
    const circuit = player.type === 'joueur' ? 'ATP' : 'WTA';
    const ties = db.prepare(`
        SELECT * FROM coupe_equipes
        WHERE statut != 'termine' AND semaine BETWEEN ? AND ? AND circuit = ? AND (nation_domicile = ? OR nation_exterieur = ?)
    `).all(debut, fin, circuit, player.nationalite, player.nationalite);

    const nomCoupe = circuit === 'ATP' ? 'Coupe Davis' : 'Fed Cup';
    const resultats = [];
    ties.forEach(function (tie) {
        // Saison AFFICHEE de la semaine du match (pas tie.saison, qui peut etre fausse sur
        // une rencontre residuelle) : pas de Coupe Davis/Fed Cup en Saison 1.
        if (phaseAffichee(tie.semaine).numeroSaison <= 1) return;
        const compo = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(tie.id, player.nationalite);
        if (!compo) return;
        const postes = [['joueur_a_est_reel', 'joueur_a_id'], ['joueur_b_est_reel', 'joueur_b_id'], ['double_j1_est_reel', 'double_j1_id'], ['double_j2_est_reel', 'double_j2_id']];
        const selectionne = postes.some(function (poste) { return compo[poste[0]] && Number(compo[poste[1]]) === Number(player.id); });
        if (selectionne) resultats.push({ semaine: tie.semaine, nom: nomCoupe });
    });
    return resultats;
}

app.get('/api/planification/:playerId', (req, res) => {
    try {
        const { playerId } = req.params;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const debut = etat.semaine_actuelle + 1;
        const fin = debut + 4;

        const ordres = db.prepare('SELECT semaine, action FROM plannings WHERE player_id = ? AND semaine BETWEEN ? AND ?').all(playerId, debut, fin);

        // Semaines ou le joueur est reellement inscrit a un tournoi : la planification
        // (repos/entrainement) n'a pas sa place la, le tournoi occupe deja la semaine.
        const tournois = db.prepare(`
            SELECT tournois.semaine, tournois.nom, tournois.calendrier_id
            FROM tournois
            JOIN tournoi_joueurs ON tournoi_joueurs.tournoi_id = tournois.id
            WHERE tournois.semaine BETWEEN ? AND ?
              AND tournoi_joueurs.est_reel = 1 AND tournoi_joueurs.player_id = ?
        `).all(debut, fin, playerId);

        // 2e semaine d'un tournoi 2 semaines (Grand Chelem/M1000 96 places) dont la 1ere
        // semaine (celle qui est verrouillee ci-dessus) tombe juste avant la fenetre -
        // jamais garantie (elimination possible en semaine 1), donc PAS verrouillee :
        // reste planifiable, avec juste une note. duree max actuellement connue = 2,
        // un ecart d'1 semaine en arriere suffit donc a la retrouver. Corrige
        // l'incoherence signalee par l'utilisateur avec /api/planification-saison, qui
        // verrouillait purement et simplement cette meme semaine (2026-09-06).
        const tournoisConditionnels = {};
        db.prepare(`
            SELECT tournois.semaine, tournois.nom, tournois.calendrier_id
            FROM tournois
            JOIN tournoi_joueurs ON tournoi_joueurs.tournoi_id = tournois.id
            WHERE tournois.semaine BETWEEN ? AND ?
              AND tournoi_joueurs.est_reel = 1 AND tournoi_joueurs.player_id = ?
        `).all(Math.max(1, debut - 1), fin, playerId).forEach(function (ins) {
            const entree = CALENDRIER_TOURNOIS.find(function (e) { return e.id === ins.calendrier_id; });
            const duree = entree ? entree.duree : 1;
            for (let d = 1; d < duree; d++) {
                const s = ins.semaine + d;
                if (s >= debut && s <= fin) tournoisConditionnels[s] = ins.nom;
            }
        });

        // Meme principe pour une semaine de Coupe Davis/Fed Cup ou ce joueur est
        // selectionne dans la composition de sa nation (pas juste "sa nation joue" -
        // un joueur non retenu cette manche-la garde sa planification normale).
        // Demande explicite de l'utilisateur, 2026-08-26.
        const coupes = joueursEngagesCoupeDavis(player, debut, fin);

        // finDeSaison : derniere semaine de type "tournoi" du cycle = S50
        // (`LONGUEUR_SAISON - 2`), la semaine de la moulinette - aucun tournoi n'y
        // tombe jamais et il n'y a rien a y planifier, donc le select
        // repos/entrainement n'a pas de sens la, contrairement aux autres semaines
        // "tournoi" classiques (bug signale par l'utilisateur, 2026-08-24 : affichait
        // un select vide avec l'alerte "bientot trop tard" au lieu d'expliquer qu'il
        // n'y a rien a faire). Depuis le 2026-08-30 c'est S50 et non plus S49 (finale
        // de Coupe Davis).
        const phases = {};
        for (let s = debut; s <= fin; s++) {
            const p = phaseAffichee(s);
            phases[s] = Object.assign({}, p, { finDeSaison: p.type === 'tournoi' && p.positionSemaine === LONGUEUR_SAISON - 2 });
        }

        // Surface du tournoi (pastille affichee a cote du nom dans la programmation)
        tournois.forEach(function (t) {
            const c = CALENDRIER_TOURNOIS.find(function (x) { return x.id === t.calendrier_id; });
            if (c) { t.surface = c.surface; t.indoor = !!c.indoor; }
        });
        res.json({ success: true, semaine_actuelle: etat.semaine_actuelle, debut, fin, ordres, tournois, tournoisConditionnels, coupes, phases });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Derniere semaine absolue "planifiable" de la saison en cours : positionSaison
// LONGUEUR_SAISON - 1 (= S49, derniere semaine de type tournoi avant S50 qui est
// la semaine de la moulinette, sans rien a planifier).
function finSaisonAbsolue(semaineActuelle) {
    const pos = ((semaineActuelle - 1) % LONGUEUR_SAISON) + 1;
    return semaineActuelle - (pos - 1) + (LONGUEUR_SAISON - 2);
}

// Planification "longue portee" (page planification-saison.html) : memes donnees
// que /api/planification, mais sur toute la fin de la saison en cours au lieu de
// la fenetre glissante de 5 semaines. Les ordres poses ici vivent dans la meme
// table `plannings` et sont consommes de la meme facon par executerAvancementSemaine.
// Demande explicite de l'utilisateur, 2026-09-02.
app.get('/api/planification-saison/:playerId', (req, res) => {
    try {
        const { playerId } = req.params;
        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) return res.status(404).json({ error: 'Joueur introuvable.' });

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const debut = etat.semaine_actuelle + 1;
        const fin = finSaisonAbsolue(etat.semaine_actuelle);

        const ordres = fin >= debut
            ? db.prepare('SELECT semaine, action FROM plannings WHERE player_id = ? AND semaine BETWEEN ? AND ?').all(playerId, debut, fin)
            : [];

        // Verrous de tournoi, calcules EN PARCOURANT LE CALENDRIER (pas les lignes
        // tournoi_favoris/tournoi_liste_attente directement) : ces tables stockent une
        // semaine ABSOLUE figee au moment du clic, jamais remigree quand le modele de
        // saison change (ex. LONGUEUR_SAISON 51->52) ni purgee d'une saison a l'autre -
        // les lire telles quelles donnait des tournois decales, dupliques, poses sur des
        // semaines de Coupe Davis, avec le mauvais nom. On recale ici comme le fait deja
        // /api/tournois/calendrier : pour chaque semaine du calendrier, on ne verrouille
        // que si le joueur a une ligne EXACTE (meme calendrier_id + meme semaine absolue)
        // pour ce creneau precis. Une ligne qui ne retombe sur aucun creneau reel est
        // ignoree (elle sera de toute facon sans effet au moment venu).
        const circuit = player.type === 'joueur' ? 'ATP' : 'WTA';
        const tournoisVerrous = {}; // vraie inscription (tournoi_liste_attente = confirme OU liste d'attente)
        const favoris = {};         // coeur pose mais pas encore d'inscription (auto-inscription a S-5)
        // 2e (+) semaine d'un tournoi 2 semaines : jamais garantie (elimination possible
        // en semaine 1), donc plus verrouillee comme avant - juste signalee ici pour que
        // le front affiche une note, la semaine reste planifiable. Corrige l'incoherence
        // signalee par l'utilisateur avec /api/planification, qui laissait deja cette
        // semaine planifiable (sans aucune explication, faute d'y avoir seulement pense)
        // alors que cette route-ci la verrouillait purement et simplement (2026-09-06).
        const tournoisConditionnels = {};
        if (fin >= debut) {
            const cle = function (r) { return r.calendrier_id + '|' + r.semaine; };
            const inscritSet = new Set(db.prepare('SELECT calendrier_id, semaine FROM tournoi_liste_attente WHERE player_id = ? AND semaine BETWEEN ? AND ?').all(playerId, Math.max(1, debut - 1), fin).map(cle));
            const favoriSet = new Set(db.prepare('SELECT calendrier_id, semaine FROM tournoi_favoris WHERE player_id = ? AND semaine BETWEEN ? AND ?').all(playerId, Math.max(1, debut - 1), fin).map(cle));
            for (let s = Math.max(1, debut - 1); s <= fin; s++) {
                const phase = phaseDeSemaine(s);
                if (phase.type !== 'tournoi') continue;
                CALENDRIER_TOURNOIS
                    .filter(function (t) { return t.circuit === circuit && t.semaine_debut === phase.positionSemaine; })
                    .forEach(function (t) {
                        const k = t.id + '|' + s;
                        const dest = inscritSet.has(k) ? tournoisVerrous : (favoriSet.has(k) ? favoris : null);
                        if (!dest) return;
                        dest[s] = t.nom;
                        for (let d = 1; d < t.duree; d++) {
                            const s2 = s + d;
                            if (s2 >= debut && s2 <= fin) tournoisConditionnels[s2] = t.nom;
                        }
                    });
            }
        }
        // Complement indispensable (2026-09-12, bug signale par l'utilisateur) : une
        // fois un tournoi TIRE, tirerAuSort vide entierement tournoi_liste_attente pour
        // ce calendrier_id/semaine (les confirmes sont alors des lignes tournoi_joueurs
        // permanentes, les non-retenus n'auront jamais de slot) - la boucle ci-dessus,
        // qui ne regarde QUE tournoi_liste_attente, "perd" alors le verrou d'un joueur
        // pourtant bel et bien inscrit pour de vrai (le dropdown repos/entrainement
        // redevenait modifiable alors que le tournoi restait affiche en simple
        // indication). Complete ici via tournoi_joueurs.est_reel, seule source de
        // verite qui survit au tirage.
        if (fin >= debut) {
            db.prepare(`
                SELECT tournois.semaine, tournois.nom
                FROM tournois
                JOIN tournoi_joueurs ON tournoi_joueurs.tournoi_id = tournois.id
                WHERE tournois.semaine BETWEEN ? AND ?
                  AND tournoi_joueurs.est_reel = 1 AND tournoi_joueurs.player_id = ?
            `).all(debut, fin, playerId).forEach(function (t) { tournoisVerrous[t.semaine] = t.nom; });
        }

        // Une vraie inscription a la priorite sur un simple coeur pour la meme semaine ;
        // un verrou ferme (semaine 1, quelle que soit sa source) prime sur une simple note.
        Object.keys(tournoisVerrous).forEach(function (s) { delete favoris[s]; delete tournoisConditionnels[s]; });
        Object.keys(favoris).forEach(function (s) { delete tournoisConditionnels[s]; });

        const coupes = {};
        (fin >= debut ? joueursEngagesCoupeDavis(player, debut, fin) : []).forEach(function (c) { coupes[c.semaine] = c.nom; });

        const phases = {};
        for (let s = debut; s <= fin; s++) {
            const p = phaseAffichee(s);
            phases[s] = Object.assign({}, p, { finDeSaison: p.type === 'tournoi' && p.positionSemaine === LONGUEUR_SAISON - 2 });
        }

        res.json({ success: true, semaine_actuelle: etat.semaine_actuelle, debut, fin, ordres, tournoisVerrous, favoris, tournoisConditionnels, coupes, phases });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Tournoi qui occupe une semaine ingame donnee pour un joueur reel precis (couvre
// aussi les tournois sur 2 semaines, ex. Grand Chelem : semaine de depart + la
// suivante, via CALENDRIER_TOURNOIS.duree - tournois.semaine ne stocke que le
// depart). Utilise pour "Semaine en cours/prochaine" (joueur.html) et pourrait
// resservir ailleurs si besoin d'un aperçu similaire.
function tournoiCouvrantSemaine(playerId, semaine) {
    const lignes = db.prepare(`
        SELECT t.*
        FROM tournoi_joueurs tj
        JOIN tournois t ON t.id = tj.tournoi_id
        WHERE tj.player_id = ? AND tj.est_reel = 1 AND t.statut != 'termine'
    `).all(playerId);
    for (const t of lignes) {
        const entree = CALENDRIER_TOURNOIS.find(function (e) { return e.id === t.calendrier_id; });
        const duree = entree ? entree.duree : 1;
        if (semaine >= t.semaine && semaine <= t.semaine + duree - 1) return t;
    }
    return null;
}

const LABELS_ACTION_COURTS = {
    repos: 'Repos',
    generique: 'Entraînement générique',
    surface_dur: 'Entraînement surface Dur',
    surface_terre: 'Entraînement surface Terre battue',
    surface_herbe: 'Entraînement surface Herbe',
    coaching_mental: 'Coaching mental',
    afk: 'AFK'
};

app.get('/api/joueur/semaine-info/:playerId', (req, res) => {
    try {
        const { playerId } = req.params;

        const player = db.prepare('SELECT id FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;

        function infoPour(semaine) {
            // Un tournoi sur 2 semaines peut, dans l'absolu, deborder sur une Pre-saison/
            // Semaine 0 si son tour final tombe pile sur la derniere semaine de la saison -
            // priorite au tournoi (le joueur reste engage) avant de retomber sur le libelle
            // de phase neutre.
            // `tournoi` (calendrierId/semaine de debut/nom) permet a joueur.html de
            // rendre le nom cliquable vers la fiche du tournoi (2026-11-11).
            const tournoi = tournoiCouvrantSemaine(playerId, semaine);
            // surface (+ indoor) du tournoi, affichee a cote de son nom (2026-12-19)
            const surfaceDe = function (calendrierId) {
                const c = CALENDRIER_TOURNOIS.find(function (x) { return x.id === calendrierId; });
                return c ? { surface: c.surface, indoor: !!c.indoor } : {};
            };
            if (tournoi) return { libelle: 'Tournoi : ' + tournoi.nom, tournoi: Object.assign({ calendrierId: tournoi.calendrier_id, semaine: tournoi.semaine, nom: tournoi.nom }, surfaceDe(tournoi.calendrier_id)) };

            const phase = phaseDeSemaine(semaine);
            if (phase.type === 'presaison') return { libelle: 'Pré-saison' };
            if (phase.type === 's0') return { libelle: 'Semaine 0' };

            // Une semaine deja atteinte (typiquement semaineActuelle) n'a plus de ligne
            // dans `plannings` - supprimee des sa consommation par executerAvancementSemaine
            // (voir la note sur /api/journal plus haut) - l'action reellement executee vit
            // desormais dans journal_semaine_joueur. Sans ca, "Semaine en cours" affichait
            // a tort "Pas encore defini" meme quand une action etait bel et bien en cours
            // (bug signale par l'utilisateur, 2026-08-21).
            const journal = db.prepare('SELECT action_prevue, tournoi_nom FROM journal_semaine_joueur WHERE player_id = ? AND semaine = ?').get(playerId, semaine);
            if (journal && journal.action_prevue) {
                if (journal.action_prevue === 'tournoi') {
                    // Tournoi deja termine pour ce joueur (elimine) : on retrouve
                    // l'edition jouee (la plus recente de ce nom ayant debute au plus
                    // tard cette semaine) pour garder le lien cliquable.
                    const edition = db.prepare(`
                        SELECT t.calendrier_id, t.semaine FROM tournoi_joueurs tj
                        JOIN tournois t ON t.id = tj.tournoi_id
                        WHERE tj.player_id = ? AND tj.est_reel = 1 AND t.nom = ? AND t.semaine <= ?
                        ORDER BY t.semaine DESC LIMIT 1
                    `).get(playerId, journal.tournoi_nom, semaine);
                    return {
                        libelle: 'Tournoi : ' + journal.tournoi_nom,
                        tournoi: edition ? Object.assign({ calendrierId: edition.calendrier_id, semaine: edition.semaine, nom: journal.tournoi_nom }, surfaceDe(edition.calendrier_id)) : null
                    };
                }
                return { libelle: LABELS_ACTION_COURTS[journal.action_prevue] || journal.action_prevue };
            }

            const planning = db.prepare('SELECT action FROM plannings WHERE player_id = ? AND semaine = ?').get(playerId, semaine);
            if (planning) return { libelle: LABELS_ACTION_COURTS[planning.action] || planning.action };

            return { libelle: 'Pas encore défini' };
        }

        res.json({
            success: true,
            semaineActuelle: infoPour(semaineActuelle),
            semaineProchaine: infoPour(semaineActuelle + 1)
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Journal hebdomadaire : seule trace persistante de "qu'est-ce qui etait prevu et
// qu'est-ce qui a ete credite" pour un joueur, semaine par semaine (contrairement a
// `plannings`, supprimee une fois consommee, et `points_experience`, remis a zero
// chaque semaine). Sert a diagnostiquer un doute du type "j'avais prevu un
// entrainement mais les points n'ont pas ete ajoutes".
app.get('/api/journal/:playerId', (req, res) => {
    try {
        const { playerId } = req.params;

        const player = db.prepare('SELECT id FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }

        const lignes = db.prepare(`
            SELECT semaine, action_prevue, tournoi_nom, xp_credite, disposition_a_gagner_ajoutee,
                   disposition_a_deplacer_ajoutee, forme_avant, forme_apres, horodatage
            FROM journal_semaine_joueur
            WHERE player_id = ?
            ORDER BY semaine DESC
        `).all(playerId); // toutes les semaines (avant 2026-12-06 : 20 dernieres seulement)

        const journal = lignes.map(function (l) {
            let libelle;
            if (l.action_prevue === 'tournoi') libelle = 'Tournoi : ' + l.tournoi_nom;
            else if (l.action_prevue) libelle = LABELS_ACTION_COURTS[l.action_prevue] || l.action_prevue;
            else {
                const phase = phaseDeSemaine(l.semaine);
                libelle = phase.type === 'presaison' ? 'Pré-saison' : (phase.type === 's0' ? 'Semaine 0' : 'Rien de planifié');
            }
            return Object.assign({}, l, { positionSemaine: positionSemaineAffichee(l.semaine), libelle });
        });

        res.json({ success: true, journal });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/planification', (req, res) => {
    try {
        const { playerId, semaine, action } = req.body;

        const player = db.prepare('SELECT id, condition, type, nationalite FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        if (aDesPertesDispositionsEnAttente(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de disposition a retirer.' });
        }
        if (aDesCompetencesARepartir(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de competences de la moulinette.' });
        }
        if (!ACTIONS_VALIDES.includes(action)) {
            return res.status(400).json({ error: 'Action invalide.' });
        }
        // Regle du PDF : un joueur blesse ne peut ni s'entrainer normalement ni faire
        // un entrainement de surface - seuls le repos (le vrai remede) et le coaching
        // mental restent possibles.
        if (player.condition === 'blesse' && (action === 'generique' || action.indexOf('surface_') === 0)) {
            return res.status(400).json({ error: 'Un joueur blesse ne peut faire qu un repos ou un coaching mental.' });
        }

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const debut = etat.semaine_actuelle + 1;
        // Fenetre elargie a toute la saison en cours (2026-09-02) : la fiche joueur
        // ne propose toujours que les 5 prochaines semaines, mais planification-saison.html
        // peut poser un ordre sur n'importe quelle semaine restante de la saison.
        const fin = finSaisonAbsolue(etat.semaine_actuelle);
        if (semaine < debut || semaine > fin) {
            return res.status(400).json({ error: 'Cette semaine est en dehors de la fenetre de planification (saison en cours).' });
        }
        if (phaseDeSemaine(semaine).type !== 'tournoi') {
            return res.status(400).json({ error: 'Aucune planification possible pendant la Pre-saison ou la Semaine 0.' });
        }

        const inscritCetteSemaine = db.prepare(`
            SELECT tournois.id
            FROM tournois
            JOIN tournoi_joueurs ON tournoi_joueurs.tournoi_id = tournois.id
            WHERE tournois.semaine = ?
              AND tournoi_joueurs.est_reel = 1 AND tournoi_joueurs.player_id = ?
        `).get(semaine, playerId);
        if (inscritCetteSemaine) {
            return res.status(400).json({ error: 'Ce joueur est inscrit a un tournoi cette semaine-la, la planification ne s applique pas.' });
        }
        // Meme garde-fou pour une semaine de Coupe Davis/Fed Cup ou ce joueur est
        // selectionne dans la composition de sa nation (demande explicite de
        // l'utilisateur, 2026-08-26) - la fiche joueur ne propose deja plus le
        // select pour cette semaine-la, ce garde-fou couvre un appel direct a l'API.
        if (joueursEngagesCoupeDavis(player, semaine, semaine).length > 0) {
            return res.status(400).json({ error: 'Ce joueur est engage en Coupe Davis/Fed Cup cette semaine-la, la planification ne s applique pas.' });
        }

        db.prepare(`
            INSERT INTO plannings (player_id, semaine, action) VALUES (?, ?, ?)
            ON CONFLICT(player_id, semaine) DO UPDATE SET action = excluded.action
        `).run(playerId, semaine, action);

        // Trace permanente de la soumission (voir planning_historique, database.js) :
        // contrairement a `plannings` ci-dessus (ecrasee a chaque changement d'avis,
        // supprimee des consommation), cette ligne n'est jamais modifiee ni supprimee -
        // meme un ordre change 3 fois avant la semaine concernee laisse une trace de
        // chaque choix, avec sa date exacte.
        db.prepare('INSERT INTO planning_historique (player_id, semaine, action, horodatage) VALUES (?, ?, ?, ?)')
            .run(playerId, semaine, action, new Date().toISOString());

        // Repos remplace par un autre ordre alors que le joueur est blesse : retrait
        // force des tournois qui ne sont plus precedes d'aucun repos (2026-11-11).
        const desinscriptions = desinscrireBlesseSansRepos(playerId);

        res.json({ success: true, desinscriptions });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Retire un ordre deja pose pour une semaine future (page planification-saison) -
// /api/planification n'accepte que des actions valides, jamais un "aucun".
app.post('/api/planification/effacer', (req, res) => {
    try {
        const { playerId, semaine } = req.body;
        const player = db.prepare('SELECT id FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) return res.status(404).json({ error: 'Joueur introuvable.' });
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        if (!semaine || semaine <= etat.semaine_actuelle) {
            return res.status(400).json({ error: 'Cette semaine est deja passee ou en cours.' });
        }
        db.prepare('DELETE FROM plannings WHERE player_id = ? AND semaine = ?').run(playerId, semaine);
        db.prepare('INSERT INTO planning_historique (player_id, semaine, action, horodatage) VALUES (?, ?, ?, ?)')
            .run(playerId, semaine, 'efface', new Date().toISOString());
        // Meme regle que /api/planification : un repos efface peut forcer la
        // desinscription d'un joueur blesse (2026-11-11).
        const desinscriptions = desinscrireBlesseSansRepos(playerId);
        res.json({ success: true, desinscriptions });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Ne repartit plus les points d'XP immediatement : enregistre le choix du coach
// (ecrase un choix precedent non encore applique), applique seulement au prochain
// changement de semaine, apres l'erosion (meme ordre "changement de semaine ->
// erosion -> xp -> 1er tour" que l'XP d'entrainement) - avant ce correctif, valider
// la repartition modifiait service/retour/etc. sur-le-champ, incoherent avec cette
// regle (bug signale par l'utilisateur, 2026-08-20).
app.post('/api/repartir-xp', (req, res) => {
    try {
        const { playerId, repartition } = req.body;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        if (aDesPertesDispositionsEnAttente(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de disposition a retirer.' });
        }
        if (aDesCompetencesARepartir(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de competences de la moulinette.' });
        }

        let total = 0;
        const valeurs = {};
        for (const cle of COMPETENCES) {
            const valeur = Number((repartition && repartition[cle]) || 0);
            if (!Number.isFinite(valeur) || valeur < 0) {
                return res.status(400).json({ error: 'Valeurs invalides.' });
            }
            if (player[cle] + valeur > MAX_COMPETENCE) {
                return res.status(400).json({ error: 'Impossible de depasser ' + MAX_COMPETENCE + ' en ' + cle + '.' });
            }
            valeurs[cle] = valeur;
            total += valeur;
        }
        if (total > player.points_experience) {
            return res.status(400).json({ error: 'Pas assez de points d experience disponibles.' });
        }
        if (total === 0) {
            return res.status(400).json({ error: 'Indique au moins un point a repartir.' });
        }

        db.prepare('UPDATE players SET xp_repartition_en_attente = ? WHERE id = ?').run(JSON.stringify(valeurs), playerId);
        db.prepare('INSERT INTO xp_repartition_historique (player_id, semaine, repartition, total, points_experience, horodatage) VALUES (?, ?, ?, ?, ?, ?)')
            .run(playerId, db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle, JSON.stringify(valeurs), total, player.points_experience, new Date().toISOString());

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Variation du budget de dispositions a chaque intersaison (indexIntersaison=1 pour
// la toute premiere) : gains les premieres annees pour laisser le temps de rattraper
// les joueurs plus anciens, puis pertes, puis stabilisation a partir de la 10eme.
function variationDispositionsIntersaison(indexIntersaison) {
    if (indexIntersaison <= 3) return 3;
    if (indexIntersaison <= 5) return 2;
    if (indexIntersaison <= 7) return -2;
    if (indexIntersaison <= 9) return -3;
    return 0;
}

// "La moulinette" au sens strict (rabotage des competences) : declenchee une seule
// fois a l'ENTREE en S50 (`LONGUEUR_SAISON - 2`, derniere semaine du cycle, sans
// aucun tournoi individuel), PAS a la bascule vers la Pre-saison suivante comme
// avant (demande explicite de l'utilisateur, 2026-08-24 ; deplacee de S49 a S50 le
// 2026-08-30 pour ne plus coincider avec la finale de Coupe Davis, en S49).
// Ouvre une repartition manuelle des competences pour
// les joueurs les plus developpes (cible = ((XP totale - 200) / 2.5) + 120, jamais
// si cible >= total) au lieu d'une reduction automatique (regle PDF, revient sur un
// choix precedent). Constante +120 depuis le 2026-08-30 (etait +100 avant, demande
// explicite de l'utilisateur).
//
// SEULEMENT le rabotage des competences est deplace ici - la variation de
// dispositions, le Top 30 fige et le tableau Coupe Davis restent a la bascule
// Pre-saison (appliquerResetPreSaison plus bas), MEME MOMENT QU'AVANT : ces champs
// (points_dispositions_a_gagner en particulier) sont aussi ecrits, sans lien avec
// la moulinette, par la boucle hebdomadaire normale (credit du Coaching mental,
// remise a 0 chaque semaine si rien de gagne) qui tourne pour TOUTE semaine
// (y compris S49) - si le gain de dispositions de la moulinette avait ete pose ici,
// la boucle hebdomadaire de la semaine 49 (executee lors du prochain appel, en
// quittant S49) l'aurait aussitot ecrase avant meme que le coach ait pu le voir.
// Le rabotage de competences n'a pas ce risque : aucune autre logique ne touche
// points_competences_a_repartir/cap_* en dehors de cette fonction et de la route de
// repartition manuelle.
//
// Le CALCUL reel (ce que faisait cette fonction avant le 2026-08-25) est desormais
// differe jusqu'a la prochaine connexion du coach, peu importe la saison/semaine a
// laquelle il revient (demande explicite de l'utilisateur) : un coach absent au
// moment ou son joueur franchit S49 se serait vu figer un budget/des plafonds
// calcules sur des competences qui datent de plusieurs semaines, potentiellement
// deja perimees par l'erosion hebdomadaire du temps qu'il etait absent. Ici, on se
// contente donc de marquer chaque joueur valide comme "en attente" -
// appliquerMoulinettePourJoueur (plus bas) fait le vrai calcul, avec les
// competences A JOUR au moment ou le coach se reconnecte (voir POST /api/connexion).
// Le reset physique de pre-saison (appliquerResetPreSaison), lui, continue de se
// declencher automatiquement sans jamais attendre personne (demande explicite).
function marquerMoulinetteEnAttente() {
    db.prepare("UPDATE players SET moulinette_en_attente = 1 WHERE statut = 'valide'").run();
}

// Vrai calcul de la moulinette pour UN joueur (competences a jour au moment de
// l'appel) - declenche a la connexion du coach si son joueur etait marque en
// attente, voir marquerMoulinetteEnAttente ci-dessus.
function appliquerMoulinettePourJoueur(player) {
    const valeurs = {};
    COMPETENCES.forEach(function (c) { valeurs[c] = player[c]; });
    const xpTotale = COMPETENCES.reduce(function (s, c) { return s + valeurs[c]; }, 0);
    const cible = ((xpTotale - 200) / 2.5) + 120;

    // Moulinette : les competences ne bougent PAS ici - le coach les repartit
    // lui-meme (route /api/joueurs/repartir-competences-moulinette), plafonne par
    // ses valeurs actuelles (cap_*), pour un budget total = Math.floor(cible).
    // En dessous du seuil (cible >= total), rien ne s'ouvre, comme avant.
    const competencesARepartir = (xpTotale > 0 && cible < xpTotale) ? Math.floor(cible) : 0;
    const caps = {};
    COMPETENCES.forEach(function (c) { caps[c] = competencesARepartir > 0 ? valeurs[c] : 0; });

    db.prepare(`
        UPDATE players SET
            points_competences_a_repartir = ?,
            cap_service = ?, cap_retour = ?, cap_coup_droit_revers = ?, cap_effet = ?,
            cap_volee = ?, cap_deplacement = ?, cap_puissance = ?, cap_resistance = ?,
            moulinette_en_attente = 0
        WHERE id = ?
    `).run(
        competencesARepartir,
        caps.service, caps.retour, caps.coup_droit_revers, caps.effet,
        caps.volee, caps.deplacement, caps.puissance, caps.resistance,
        player.id
    );
}

// Bascule vers la Pre-saison : remise a zero physique du joueur (usure/forme/
// mental/automatismes reviennent a leur valeur d'origine de creation, la condition
// repasse a "en forme") + variation de dispositions de la saison + Top 30 fige +
// tableau Coupe Davis - meme moment qu'avant le decoupage de la moulinette
// (2026-08-24), voir le commentaire d'appliquerMoulinette plus haut pour pourquoi
// la variation de dispositions doit rester ici et pas suivre la moulinette.
// La condition est remise a "en forme" bien que non citee explicitement par
// l'utilisateur : sans ca, un joueur encore "blesse" a la fin de la saison
// resterait bloque indefiniment, la Pre-saison ne proposant justement aucune
// planification de repos pour s'en sortir. L'energie n'est PAS remise a zero ici,
// contrairement a avant (revient sur le choix du 2026-07-18) : elle garde sa valeur
// de fin de saison, comme les classements (jamais touches par cette fonction de
// toute facon).
function appliquerResetPreSaison(nouvelleSemaine) {
    const joueurs = db.prepare("SELECT * FROM players WHERE statut = 'valide'").all();
    const indexIntersaison = phaseAffichee(nouvelleSemaine).numeroSaison - 1;
    const variationDispositions = variationDispositionsIntersaison(indexIntersaison);

    const maj = db.prepare(`
        UPDATE players SET
            usure = 0, forme = 100, mental_courant = 100, mental_max = 100,
            surface_dur_automatismes = 0, surface_terre_automatismes = 0, surface_herbe_automatismes = 0,
            condition = 'en_forme',
            points_dispositions_a_gagner = ?, points_dispositions_a_retirer = ?
        WHERE id = ?
    `);

    // Corrige la ligne de journal_semaine_joueur deja inseree pour nouvelleSemaine
    // (par la boucle hebdomadaire normale, juste avant l'appel a cette fonction) :
    // sans ca, le journal continuait de montrer les valeurs D'AVANT ce reset comme
    // etat "final" de la semaine, alors que le reset les change juste apres - un
    // historique qui ne reflete pas l'etat reellement enregistre en base n'a
    // aucune valeur de recours en cas de bug (constate le 2026-08-24 : impossible
    // de savoir si/quand l'energie avait ete perdue faute d'un tel recoupement).
    // L'energie n'est PAS incluse ici, coherent avec le reset lui-meme qui n'y
    // touche pas.
    const majJournal = db.prepare(`
        UPDATE journal_semaine_joueur SET
            forme_apres = 100, usure_apres = 0, mental_apres = 100, mental_max_apres = 100,
            condition_apres = 'en_forme',
            automatismes_dur_apres = 0, automatismes_terre_apres = 0, automatismes_herbe_apres = 0
        WHERE player_id = ? AND semaine = ?
    `);

    joueurs.forEach(function (player) {
        // Gain de dispositions de l'intersaison : plafonne des le credit a la marge
        // restante sous MAX_TOTAL_DISPOSITIONS (2026-09-02, demande de l'utilisateur).
        // Ex. deja a 29/30 -> on ne credite qu'1 point meme si le palier en donne 3 ;
        // deja a 30 -> 0. La marge de 40+ pts laissee par le plafond de 10 par
        // disposition ne peut jamais brider un gain d'intersaison (max +3), inutile
        // de la verifier ici. Les pertes ne sont pas plafonnees (elles descendent).
        const gainPalier = Math.max(0, variationDispositions);
        const sommeDispositions = DISPOSITIONS.reduce(function (s, cle) { return s + player['disposition_' + cle]; }, 0);
        const margeAvantPlafond = Math.max(0, MAX_TOTAL_DISPOSITIONS - sommeDispositions - player.points_dispositions_a_gagner);
        const dispositionsAGagner = player.points_dispositions_a_gagner + Math.min(gainPalier, margeAvantPlafond);
        const dispositionsARetirer = player.points_dispositions_a_retirer + Math.max(0, -variationDispositions);
        maj.run(dispositionsAGagner, dispositionsARetirer, player.id);
        majJournal.run(player.id, nouvelleSemaine);
    });

    // Coupe Davis / Fed Cup : tableau de 16 nations + ties du 1er tour genere une
    // seule fois au tout debut de la nouvelle Pre-saison (idempotent).
    assurerTableauCoupe('ATP');
    assurerTableauCoupe('WTA');

    // Top 30 "obligatoire" (regle des 18/16 meilleurs resultats) : fige une seule
    // fois par saison, sur le classement Live tel qu'il etait a la toute derniere
    // semaine de la saison qui vient de se terminer - en vigueur pour la saison qui
    // commence. Idempotent (skip si deja fige pour cette saison/ce circuit).
    fixerTop30Saison(nouvelleSemaine);
}

function fixerTop30Saison(nouvelleSemaine) {
    const saison = phaseAffichee(nouvelleSemaine).numeroSaison;
    ['ATP', 'WTA'].forEach(function (circuit) {
        const existe = db.prepare('SELECT COUNT(*) AS n FROM classement_top30 WHERE saison = ? AND circuit = ?').get(saison, circuit).n;
        if (existe > 0) return;
        const semaineReference = nouvelleSemaine - 1;
        const classement = calculerClassementGlobal(circuit, semaineReference - FENETRE_LIVE, semaineReference);
        const insert = db.prepare('INSERT INTO classement_top30 (saison, circuit, cle) VALUES (?, ?, ?)');
        classement.slice(0, 30).forEach(function (c) { insert.run(saison, circuit, c.cle); });
    });
}

// Coeur de l'avancee de semaine, reutilise par la route admin ET par le scheduler
// automatique (verifierAvancementAuto) - jamais duplique entre les deux.
function executerAvancementSemaine() {
        invaliderCachesLourds();
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaine = etat.semaine_actuelle;
        const nouvelleSemaine = semaine + 1;

        // Ancre temps reel de la semaine qu'on s'apprete a commencer (nouvelleSemaine) :
        // seule source de verite pour calculer a quelle heure reelle chaque tour des
        // tournois qui s'y deroulent doit etre joue (executerAvancementTour). Doit
        // etre postee la, au moment ou cette semaine debute reellement - postee sous
        // l'ancien numero de semaine (bug corrige ici), l'ancre de la semaine en cours
        // n'existait jamais tant qu'on n'avait pas deja avance a la semaine suivante,
        // donc "Avancer un tour" ne trouvait jamais rien a simuler avant qu'il ne soit
        // trop tard. Enregistree inconditionnellement, meme en Pre-saison/Semaine 0
        // (sans effet, juste par simplicite).
        db.prepare('INSERT OR IGNORE INTO semaines_reelles (semaine, debut_reel) VALUES (?, ?)').run(nouvelleSemaine, new Date().toISOString());

        const joueurs = db.prepare("SELECT * FROM players WHERE statut = 'valide'").all();

        // phaseActuelle (semaine qu'on quitte) gouverne l'erosion/la decroissance des
        // automatismes : une attrition pour "avoir vecu" cette semaine-la, jamais
        // pendant une Pre-saison/Semaine 0 neutre. phaseNouvelleSemaine (semaine qu'on
        // s'apprete a commencer) gouverne au contraire le credit du planning - un
        // choix fait pour la semaine X doit devenir disponible des que semaine_actuelle
        // affiche X, pas une semaine plus tard une fois X deja terminee (bug corrige
        // ici : avant, le planning lu restait toujours celui de la semaine qu'on
        // quitte, donc le credit n'apparaissait jamais avant d'avoir déjà avance
        // au-dela de la semaine concernee).
        const phaseActuelle = phaseDeSemaine(semaine);
        const phaseNouvelleSemaine = phaseDeSemaine(nouvelleSemaine);

        // Tournoi = evenement GLOBAL partage par tous les coachs : un seul pool
        // cree/tire par entree calendaire due cette semaine (tous circuits confondus),
        // quel que soit le nombre de coachs inscrits dedans. La SIMULATION elle-meme
        // (tour par tour) est entierement geree par executerAvancementTour, pas ici.
        // Pre-saison/Semaine 0 : semaines neutres, jamais de tournoi dessus.
        const entreesSemaine = phaseActuelle.type === 'tournoi'
            ? CALENDRIER_TOURNOIS
                .filter(function (t) { return t.semaine_debut === phaseActuelle.positionSemaine; })
                .sort(function (a, b) { return b.taille_tableau - a.taille_tableau; })
            : [];

        const rivauxUtilisesSemaine = new Set();
        const repartitionSemaine = repartirRivauxSemaine(
            entreesSemaine.filter(function (e) {
                return !db.prepare('SELECT 1 FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(e.id, semaine)
                    && !tournoiDejaCreeCetteSaison(e.id, semaine);
            }),
            semaine, rivauxUtilisesSemaine
        );

        entreesSemaine.forEach(function (entree) {
            let tournoiRow = db.prepare('SELECT * FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(entree.id, semaine);

            if (!tournoiRow) {
                if (tournoiDejaCreeCetteSaison(entree.id, semaine)) return; // deja joue cette saison a une autre position (decalage de calendrier)
                // Filet de securite : normalement le pool est cree a S-5 (inscriptions
                // ouvertes) et tire au sort a S-1. Si ce n'est jamais arrive (partie
                // commencee en cours de cycle, etc.), on rattrape les deux etapes ici.
                const nouveauId = creerTournoi(entree, semaine, rivauxUtilisesSemaine, repartitionSemaine.get(entree.id));
                tirerAuSort(nouveauId, entree);
            } else if (tournoiRow.statut === 'inscriptions') {
                tirerAuSort(tournoiRow.id, entree);
            }
        });

        joueurs.forEach(function (player) {
            // Un tournoi peut deborder sur plusieurs semaines ingame (les 7-tours) :
            // un joueur reste "engage" tant que son tournoi n'est pas termine, quelle
            // que soit la semaine ou ce tournoi a ete cree. Uniquement une fois le
            // tableau REELLEMENT tire (statut='a_venir') - une simple inscription
            // (statut='inscriptions', pool ouvert des S-5 mais tournoi pas encore
            // commence) ne doit jamais compter comme "engage cette semaine" : sinon
            // un joueur inscrit a un tournoi futur voit sa planification de la
            // semaine en cours silencieusement annulee, une semaine trop tot (bug
            // signale par l'utilisateur, 2026-08-20 - confirme via /api/admin/debug-joueur).
            // Un joueur peut avoir 2 tournois 'a_venir' simultanement : celui qu'il est
            // en train de jouer ET le suivant, deja tire au sort a S-1 (ex. un Grand
            // Chelem sur 2 semaines) - sans tri, LIMIT 1 pouvait piocher le mauvais des
            // deux (tournoi_nom errone dans le journal, mauvaise surface protegee de
            // l'erosion). Le tournoi qui commence le plus tot est toujours celui
            // reellement en cours (un tournoi futur ne peut jamais avoir demarre avant
            // lui), donc trier par semaine croissante resout l'ambiguite (bug signale
            // par l'utilisateur, 2026-08-20).
            // Un tournoi en 2 semaines reste statut='a_venir' pendant TOUTE sa duree,
            // meme apres l'elimination du joueur des la 1ere semaine - sans exclure les
            // lignes deja resolues (tour_elimine pose), un joueur elimine en semaine 1
            // restait considere "engage" en semaine 2, son planning pour cette semaine
            // (ex. entrainement generique prevu en cas d'elimination) etait silencieusement
            // ignore et le journal affichait encore le nom du tournoi (bug signale par
            // l'utilisateur, 2026-08-21).
            const tournoiEngage = db.prepare(`
                SELECT t.nom, t.surface
                FROM tournoi_joueurs tj
                JOIN tournois t ON t.id = tj.tournoi_id
                WHERE tj.player_id = ? AND tj.est_reel = 1 AND t.statut = 'a_venir' AND tj.tour_elimine IS NULL
                ORDER BY t.semaine ASC
                LIMIT 1
            `).get(player.id);
            // Coupe Davis/Fed Cup : meme principe "engage" qu'un tournoi individuel -
            // un joueur selectionne dans la composition d'une rencontre non terminee
            // CETTE semaine (nouvelleSemaine, celle qu'on credite) ne doit pas cumuler
            // l'XP/consequences d'un entrainement planifie EN PLUS de sa rencontre
            // (bug signale par l'utilisateur, 2026-08-27 : XP creditee pour les deux a
            // la fois). Contrairement aux tournois, une manche de Coupe Davis se joue
            // integralement sur UNE seule semaine (pas de notion de tour_elimine à
            // cheval sur 2 semaines), donc verifier juste la semaine en cours suffit.
            const coupeEngagee = joueursEngagesCoupeDavis(player, nouvelleSemaine, nouvelleSemaine)[0] || null;
            const tieCoupeEngage = coupeEngagee
                ? db.prepare(`
                    SELECT surface FROM coupe_equipes
                    WHERE circuit = ? AND semaine = ? AND statut != 'termine' AND (nation_domicile = ? OR nation_exterieur = ?)
                `).get(player.type === 'joueur' ? 'ATP' : 'WTA', nouvelleSemaine, player.nationalite, player.nationalite)
                : null;
            const joueurEngageCetteSemaine = !!tournoiEngage || !!coupeEngagee;

            if (joueurEngageCetteSemaine) {
                player = db.prepare('SELECT * FROM players WHERE id = ?').get(player.id);
            }

            // Planning de la semaine qu'on s'apprete a commencer (nouvelleSemaine), pas
            // celle qu'on quitte - voir commentaire plus haut.
            const ordre = (!joueurEngageCetteSemaine && phaseNouvelleSemaine.type === 'tournoi')
                ? db.prepare('SELECT action FROM plannings WHERE player_id = ? AND semaine = ?').get(player.id, nouvelleSemaine)
                : null;
            const formeAvant = player.forme;
            // Instantane complet avant traitement de la semaine (au-dela de la seule
            // forme) - permet de retrouver le veritable etat d'un joueur juste avant
            // un evenement donne au lieu de le perdre des qu'un champ est ecrase par
            // erreur ailleurs (bug de reset d'energie du 2026-08-24, sans aucune trace
            // de la valeur perdue faute d'un tel historique).
            const energieAvant = player.points_energie;
            const usureAvant = player.usure;
            const mentalAvant = player.mental_courant;
            const mentalMaxAvant = player.mental_max;
            const conditionAvant = player.condition;
            const automatismesDurAvant = player.surface_dur_automatismes;
            const automatismesTerreAvant = player.surface_terre_automatismes;
            const automatismesHerbeAvant = player.surface_herbe_automatismes;
            const competencesAvant = {};
            COMPETENCES.forEach(function (cle) { competencesAvant[cle] = player[cle]; });

            let forme = player.forme;
            let mentalCourant = player.mental_courant;
            // Pas d'accumulation d'une semaine sur l'autre : les XP d'entrainement
            // generique, les points de disposition gagnes et le deplacement de
            // Coaching mental ne sont disponibles que la semaine ou ils sont gagnes -
            // on repart de 0 a chaque semaine plutot que de cumuler sur les valeurs
            // deja en base (regle explicite de l'utilisateur : ne peuvent pas rester
            // en reserve indefiniment, perdus s'ils ne sont pas utilises a temps).
            let pointsExperience = 0;
            let pointsEnergie = player.points_energie;
            // EXCEPTION a la regle ci-dessus, uniquement pour les dispositions gagnees :
            // en quittant une semaine de Pre-saison/Semaine 0 (phaseActuelle.type !==
            // 'tournoi'), aucune planification n'est jamais possible - le coach n'a donc
            // JAMAIS eu l'occasion de repartir un gain recu la (ex. le budget d'intersaison
            // verse par appliquerResetPreSaison a l'entree en Pre-saison), contrairement a
            // un credit hebdomadaire normal qu'il aurait pu choisir d'utiliser. Le remettre
            // a 0 ici l'effacerait avant meme que le coach ait pu le voir, des le prochain
            // avancement automatique (bug signale par l'utilisateur, 2026-08-24 : la
            // moulinette ne proposait jamais de repartir de disposition). On le reporte
            // donc tel quel tant qu'aucune semaine "tournoi" (avec planification reelle)
            // n'a ete traversee.
            let pointsDispositionsAGagner = phaseActuelle.type === 'tournoi' ? 0 : player.points_dispositions_a_gagner;
            let pointsDispositionsADeplacer = 0;
            // Recuperation : tant qu'aucune semaine de repos n'est faite, la condition
            // (En forme/Fatigue/Diminue/Blesse) reste degradee ; une semaine de repos
            // suffit a repartir a zero, quel que soit l'etat de depart.
            let condition = player.condition;
            const automatismes = {
                dur: player.surface_dur_automatismes,
                terre: player.surface_terre_automatismes,
                herbe: player.surface_herbe_automatismes
            };

            let surfaceProtegee = null;

            if (ordre) {
                if (ordre.action === 'repos') {
                    forme = formeMax(player.usure);
                    mentalCourant = player.mental_max;
                    condition = 'en_forme';
                // Tant qu'un joueur reste blesse (aucune semaine de repos faite depuis),
                // plus aucune XP d'entrainement - seul le repos permet de reprendre une
                // progression normale, en repartant la condition a "En forme" ci-dessus
                // (demande explicite de l'utilisateur, 2026-08-21).
                } else if (ordre.action === 'generique' && player.condition !== 'blesse') {
                    pointsExperience = 8;
                } else if (ordre.action.indexOf('surface_') === 0) {
                    const surf = ordre.action.replace('surface_', '');
                    if (SURFACES.includes(surf)) {
                        surfaceProtegee = surf;
                        automatismes[surf] = automatismes[surf] > 15 ? 30 : Math.min(30, automatismes[surf] + 15);
                    }
                } else if (ordre.action === 'coaching_mental') {
                    pointsDispositionsAGagner = 1;
                    pointsDispositionsADeplacer = 1;
                }
            }

            // Protection contre l'erosion, DEUX sources cumulees :
            //  1. ce qui s'est REELLEMENT passe pendant la semaine qu'on quitte
            //     (phaseActuelle, surfaceProtegeeErosion ci-dessous) - sinon un
            //     automatisme tout juste monte par un entrainement de surface se
            //     faisait raboter de 5 au changement suivant, a moins de planifier
            //     encore la meme surface la semaine d'apres, ce qui n'a aucun sens (bug
            //     signale par l'utilisateur, 2026-08-20) ;
            //  2. la surface entrainee pour la semaine qu'on s'apprete a commencer
            //     (surfaceProtegee ci-dessus, celle dont le +15 est credite juste
            //     avant) - sinon le meme changement de semaine creditait +15 puis
            //     retirait aussitot 5 sur cette meme surface (net +10 au lieu de +15) :
            //     demande explicite de l'utilisateur, 2026-09-18, "apres un
            //     entrainement de surface il ne faut pas faire perdre 5 d'automatisme
            //     pendant le changement de semaine".
            // Un joueur engage en tournoi
            // protege la surface jouee (regle exacte du PDF : exclusion de "la surface
            // ou le joueur a joue durant la semaine en simple") ; sinon on relit le
            // journal de la semaine qu'on quitte (ecrit lors de la transition
            // precedente) pour savoir si un entrainement de surface y avait ete credite.
            let surfaceProtegeeErosion = null;
            const surfaceEngagee = (tournoiEngage && tournoiEngage.surface) || (tieCoupeEngage && tieCoupeEngage.surface) || null;
            if (joueurEngageCetteSemaine && surfaceEngagee && SURFACES.includes(surfaceEngagee)) {
                surfaceProtegeeErosion = surfaceEngagee;
            } else {
                const journalSemaineQuittee = db.prepare('SELECT action_prevue FROM journal_semaine_joueur WHERE player_id = ? AND semaine = ?').get(player.id, semaine);
                if (journalSemaineQuittee && journalSemaineQuittee.action_prevue && journalSemaineQuittee.action_prevue.indexOf('surface_') === 0) {
                    const surfQuittee = journalSemaineQuittee.action_prevue.replace('surface_', '');
                    if (SURFACES.includes(surfQuittee)) surfaceProtegeeErosion = surfQuittee;
                }
            }

            // Erosion des competences et decroissance des automatismes : uniquement
            // pour avoir vecu une VRAIE semaine de tournoi (phaseActuelle, la semaine
            // qu'on quitte) - jamais pendant une Pre-saison/Semaine 0 neutre, meme si
            // la semaine qu'on s'apprete a commencer (nouvelleSemaine) en est une.
            let competencesErodees = {};
            COMPETENCES.forEach(function (cle) { competencesErodees[cle] = player[cle]; });
            if (phaseActuelle.type === 'tournoi') {
                SURFACES.forEach(function (surf) {
                    if (surf !== surfaceProtegeeErosion && surf !== surfaceProtegee) {
                        automatismes[surf] = Math.max(0, automatismes[surf] - 5);
                    }
                });
                COMPETENCES.forEach(function (cle) {
                    const valeur = player[cle];
                    const perte = Math.floor(valeur * 0.04);
                    competencesErodees[cle] = Math.max(0, valeur - perte);
                });
            }

            // Regeneration d'energie : +5 (plafonne a 100) a l'entree de la S5, puis
            // tous les 4 tours - S5, S9, S13, ..., S49 (12 fois/saison). RELANCE a
            // chaque saison, aucun gain en Pre-saison / Semaine 0 (demande explicite
            // de l'utilisateur : 2026-08-30 passe de la semaine absolue a la position
            // dans la saison ; 2026-08-31 point de depart cale sur la S5).
            const posNouv = phaseNouvelleSemaine.type === 'tournoi' ? phaseNouvelleSemaine.positionSemaine : 0;
            if (posNouv >= 5 && (posNouv - 5) % 4 === 0) {
                pointsEnergie = Math.min(100, pointsEnergie + 5);
            }

            // Repartition d'XP programmee par le coach (via /api/repartir-xp) : appliquee
            // ICI, apres l'erosion mais avant l'ecriture finale - ordre exact demande par
            // l'utilisateur ("changement de semaine -> erosion -> xp -> 1er tour"),
            // 2026-08-20. S'ajoute aux valeurs DEJA erodees, jamais aux valeurs d'avant
            // erosion.
            if (player.xp_repartition_en_attente) {
                try {
                    const enAttente = JSON.parse(player.xp_repartition_en_attente);
                    COMPETENCES.forEach(function (cle) {
                        const valeur = Number(enAttente[cle]) || 0;
                        if (valeur > 0) {
                            competencesErodees[cle] = Math.min(MAX_COMPETENCE, competencesErodees[cle] + valeur);
                        }
                    });
                } catch (e) { /* JSON invalide, ignore */ }
            }

            // Brouillons de dispositions programmes par le coach (via
            // /api/repartir-dispositions-gain et /api/deplacer-disposition) : appliques
            // ICI, meme principe que l'XP ci-dessus - jamais ecrits immediatement au
            // moment ou le coach les soumet (2026-09-14, corrige un cas ou ces 2 actions
            // etaient jusque-la definitives des la soumission, contrairement a l'XP).
            const dispositionsAppliquees = {
                adversite: player.disposition_adversite,
                coupeur_de_tetes: player.disposition_coupeur_de_tetes,
                dernier_carre: player.disposition_dernier_carre,
                premiers_tours: player.disposition_premiers_tours,
                sang_froid: player.disposition_sang_froid,
                indoor: player.disposition_indoor,
                rivalite: player.disposition_rivalite
            };
            if (player.dispositions_gain_en_attente) {
                try {
                    const gainEnAttente = JSON.parse(player.dispositions_gain_en_attente);
                    DISPOSITIONS.forEach(function (cle) {
                        const valeur = Number(gainEnAttente[cle]) || 0;
                        if (valeur > 0) {
                            dispositionsAppliquees[cle] = Math.min(MAX_PAR_DISPOSITION_ABSOLU, dispositionsAppliquees[cle] + valeur);
                        }
                    });
                } catch (e) { /* JSON invalide, ignore */ }
            }
            if (player.dispositions_deplacement_en_attente) {
                try {
                    const deplacementEnAttente = JSON.parse(player.dispositions_deplacement_en_attente);
                    const depuisCle = deplacementEnAttente.depuis, versCle = deplacementEnAttente.vers;
                    if (DISPOSITIONS.includes(depuisCle) && DISPOSITIONS.includes(versCle) && depuisCle !== versCle &&
                        dispositionsAppliquees[depuisCle] > 0 && dispositionsAppliquees[versCle] + 1 <= MAX_PAR_DISPOSITION_ABSOLU) {
                        dispositionsAppliquees[depuisCle] -= 1;
                        dispositionsAppliquees[versCle] += 1;
                    }
                } catch (e) { /* JSON invalide, ignore */ }
            }

            // Joueur "AFK" cette semaine : aucune planification soumise (ordre est deja
            // null pour un joueur engage en tournoi/Coupe Davis OU hors semaine de
            // tournoi, cf. calcul de `ordre` plus haut - il ne reste donc que le vrai cas
            // "rien de fait"). Ne rien planifier = perdre la semaine, aucune XP
            // automatique (demande explicite de l'utilisateur, 2026-09-02 ; revient sur
            // les 4 XP auto du 2026-08-28). Le marqueur "afk" reste ecrit dans le journal
            // pour distinguer ce cas d'une semaine hors saison (action_prevue null).
            const estAfk = !ordre && phaseNouvelleSemaine.type === 'tournoi' && !joueurEngageCetteSemaine;

            const nouveauNiveau = COMPETENCES.reduce(function (s, c) { return s + competencesErodees[c]; }, 0) / COMPETENCES.length;

            db.prepare(`
                UPDATE players SET
                    service = ?, retour = ?, coup_droit_revers = ?, effet = ?, volee = ?, deplacement = ?, puissance = ?, resistance = ?,
                    forme = ?, mental_courant = ?, points_experience = ?, points_energie = ?,
                    surface_dur_automatismes = ?, surface_terre_automatismes = ?, surface_herbe_automatismes = ?,
                    niveau = ?, condition = ?, points_dispositions_a_gagner = ?, points_dispositions_a_deplacer = ?,
                    disposition_adversite = ?, disposition_coupeur_de_tetes = ?, disposition_dernier_carre = ?,
                    disposition_premiers_tours = ?, disposition_sang_froid = ?, disposition_indoor = ?, disposition_rivalite = ?,
                    xp_repartition_en_attente = NULL, dispositions_gain_en_attente = NULL, dispositions_deplacement_en_attente = NULL
                WHERE id = ?
            `).run(
                competencesErodees.service, competencesErodees.retour, competencesErodees.coup_droit_revers, competencesErodees.effet,
                competencesErodees.volee, competencesErodees.deplacement, competencesErodees.puissance, competencesErodees.resistance,
                forme, mentalCourant, pointsExperience, pointsEnergie,
                automatismes.dur, automatismes.terre, automatismes.herbe,
                Math.round(nouveauNiveau * 10) / 10, condition, pointsDispositionsAGagner, pointsDispositionsADeplacer,
                dispositionsAppliquees.adversite, dispositionsAppliquees.coupeur_de_tetes, dispositionsAppliquees.dernier_carre,
                dispositionsAppliquees.premiers_tours, dispositionsAppliquees.sang_froid, dispositionsAppliquees.indoor, dispositionsAppliquees.rivalite,
                player.id
            );

            // Journal de la semaine qui vient d'etre creditee (nouvelleSemaine) - pas
            // celle qu'on quitte, coherent avec le planning lu plus haut.
            db.prepare(`
                INSERT OR IGNORE INTO journal_semaine_joueur
                    (player_id, semaine, action_prevue, tournoi_nom, xp_credite, disposition_a_gagner_ajoutee, disposition_a_deplacer_ajoutee,
                     forme_avant, forme_apres, energie_avant, energie_apres, usure_avant, usure_apres,
                     mental_avant, mental_apres, mental_max_avant, mental_max_apres, condition_avant, condition_apres,
                     automatismes_dur_avant, automatismes_dur_apres, automatismes_terre_avant, automatismes_terre_apres,
                     automatismes_herbe_avant, automatismes_herbe_apres,
                     service_avant, service_apres, retour_avant, retour_apres,
                     coup_droit_revers_avant, coup_droit_revers_apres, effet_avant, effet_apres,
                     volee_avant, volee_apres, deplacement_avant, deplacement_apres,
                     puissance_avant, puissance_apres, resistance_avant, resistance_apres,
                     dispo_adversite_avant, dispo_adversite_apres, dispo_coupeur_de_tetes_avant, dispo_coupeur_de_tetes_apres,
                     dispo_dernier_carre_avant, dispo_dernier_carre_apres, dispo_premiers_tours_avant, dispo_premiers_tours_apres,
                     dispo_sang_froid_avant, dispo_sang_froid_apres, dispo_indoor_avant, dispo_indoor_apres,
                     dispo_rivalite_avant, dispo_rivalite_apres,
                     horodatage)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                player.id, nouvelleSemaine,
                joueurEngageCetteSemaine ? 'tournoi' : (ordre ? ordre.action : (estAfk ? 'afk' : null)),
                tournoiEngage ? tournoiEngage.nom : (coupeEngagee ? coupeEngagee.nom : null),
                pointsExperience,
                ordre && ordre.action === 'coaching_mental' ? 1 : 0,
                ordre && ordre.action === 'coaching_mental' ? 1 : 0,
                formeAvant, forme, energieAvant, pointsEnergie, usureAvant, usureAvant,
                mentalAvant, mentalCourant, mentalMaxAvant, mentalMaxAvant, conditionAvant, condition,
                automatismesDurAvant, automatismes.dur, automatismesTerreAvant, automatismes.terre,
                automatismesHerbeAvant, automatismes.herbe,
                competencesAvant.service, competencesErodees.service,
                competencesAvant.retour, competencesErodees.retour,
                competencesAvant.coup_droit_revers, competencesErodees.coup_droit_revers,
                competencesAvant.effet, competencesErodees.effet,
                competencesAvant.volee, competencesErodees.volee,
                competencesAvant.deplacement, competencesErodees.deplacement,
                competencesAvant.puissance, competencesErodees.puissance,
                competencesAvant.resistance, competencesErodees.resistance,
                player.disposition_adversite, dispositionsAppliquees.adversite,
                player.disposition_coupeur_de_tetes, dispositionsAppliquees.coupeur_de_tetes,
                player.disposition_dernier_carre, dispositionsAppliquees.dernier_carre,
                player.disposition_premiers_tours, dispositionsAppliquees.premiers_tours,
                player.disposition_sang_froid, dispositionsAppliquees.sang_froid,
                player.disposition_indoor, dispositionsAppliquees.indoor,
                player.disposition_rivalite, dispositionsAppliquees.rivalite,
                new Date().toISOString()
            );

            if (ordre) {
                db.prepare('DELETE FROM plannings WHERE player_id = ? AND semaine = ?').run(player.id, nouvelleSemaine);
            }
        });

        // Photo hebdomadaire du classement Live GLOBAL (voir classement_historique,
        // database.js) - alimente le "meilleur classement" affiche sur les fiches
        // adversaire. Prise sur la semaine qui vient d'etre traitee, avant la bascule
        // sur nouvelleSemaine (coherent avec calculerRangsLiveGlobal, qui utilisera
        // cette meme semaine comme borne haute une fois qu'elle sera "actuelle").
        const insertHistorique = db.prepare('INSERT INTO classement_historique (circuit, cle, semaine, rang) VALUES (?, ?, ?, ?)');
        ['ATP', 'WTA'].forEach(function (circuit) {
            const liste = calculerClassementGlobal(circuit, semaine - FENETRE_LIVE, semaine);
            liste.forEach(function (j, i) { insertHistorique.run(circuit, j.cle, semaine, i + 1); });
        });

        // Accumulateur du budget de creation "en cours de saison" (voir
        // budgetActuelCompetences). A l'entree en Pre-saison, il passe a la
        // moulinette (moulinetteDeLaValeur) : la valeur rabotee sert de point de
        // depart a la saison suivante (une seule fois, a l'entree en Pre-saison -
        // pas a la bascule Pre-saison -> S0, sinon double rabotage). Sur une vraie
        // semaine de tournoi qu'on vient de terminer, il grandit de 70 % de la
        // moyenne des XP reellement distribues cette semaine-la
        // (journal_semaine_joueur.xp_credite = entrainement + tournoi) aux joueurs
        // reels encore actifs. Demande explicite de l'utilisateur, 2026-09-02.
        if (phaseNouvelleSemaine.type === 'presaison') {
            const actuel = db.prepare('SELECT budget_creation_accumule FROM jeu_etat WHERE id = 1').get().budget_creation_accumule || 0;
            db.prepare('UPDATE jeu_etat SET budget_creation_accumule = ? WHERE id = 1').run(moulinetteDeLaValeur(actuel));
        } else if (phaseActuelle.type === 'tournoi' && phaseNouvelleSemaine.type === 'tournoi') {
            const xpSemaine = db.prepare("SELECT id FROM players WHERE statut = 'valide'").all()
                .filter(function (p) { return joueurReelActif(p.id); })
                .map(function (p) {
                    return db.prepare('SELECT xp_credite FROM journal_semaine_joueur WHERE player_id = ? AND semaine = ?').get(p.id, semaine);
                })
                .filter(Boolean);
            if (xpSemaine.length > 0) {
                const moyenne = xpSemaine.reduce(function (s, r) { return s + (r.xp_credite || 0); }, 0) / xpSemaine.length;
                db.prepare('UPDATE jeu_etat SET budget_creation_accumule = budget_creation_accumule + ? WHERE id = 1')
                    .run(RATIO_BUDGET_RATTRAPAGE * moyenne);
            }
        }

        db.prepare('UPDATE jeu_etat SET semaine_actuelle = semaine_actuelle + 1 WHERE id = 1').run();

        // Moulinette : marquee "en attente" une seule fois, exactement a l'entree en
        // S50 (LONGUEUR_SAISON - 2, derniere semaine du cycle, sans tournoi), pas a la
        // bascule Pre-saison (demande explicite de l'utilisateur, 2026-08-24 ;
        // deplacee de S49 a S50 le 2026-08-30, la finale de Coupe Davis occupant S49).
        // Le vrai calcul est differe jusqu'a la prochaine connexion du coach
        // (2026-08-25), voir marquerMoulinetteEnAttente plus haut.
        if (phaseNouvelleSemaine.type === 'tournoi' && phaseNouvelleSemaine.positionSemaine === LONGUEUR_SAISON - 2) {
            marquerMoulinetteEnAttente();
        }

        // Coupe Davis / Fed Cup : barrage de maintien genere a l'entree en S29 (pas
        // juste apres le 1er tour, S5-S6 - beaucoup trop tot pour designer
        // equitablement les 8 nations challengers hors Groupe mondial sur une
        // classement Live qui reflete a peine 5-6 semaines de saison). S29 laisse le
        // classement des outsiders se stabiliser jusqu'a la fin de S28 avant de
        // figer les challengers - demande explicite de l'utilisateur, 2026-08-27.
        // Idempotent (genererBarrage ne fait rien si deja generee cette saison).
        if (phaseNouvelleSemaine.type === 'tournoi' && phaseNouvelleSemaine.positionSemaine === 29) {
            const saisonCourante = nombreSaisonAffichee();
            genererBarrage(saisonCourante, 'ATP');
            genererBarrage(saisonCourante, 'WTA');
        }

        // Remise a zero physique du joueur + verrou de saison : declenche exactement au
        // moment ou l'on quitte S49 pour entrer dans la nouvelle Pre-saison. La partie
        // se fige ensuite dans cette Pre-saison (meme verrou saison_lancee que pour le
        // tout premier lancement) : l'admin doit relancer explicitement la nouvelle
        // saison via /api/admin/lancer-saison, ce n'est plus automatique (demande
        // explicite).
        if (phaseNouvelleSemaine.type === 'presaison') {
            appliquerResetPreSaison(nouvelleSemaine);
            db.prepare('UPDATE jeu_etat SET saison_lancee = 0 WHERE id = 1').run();
        }

        // Coupe Davis / Fed Cup : capitaine tranche une seule fois par saison, a la
        // bascule S1->S2 (le vote de S1 vient de se terminer). Les manches elles-memes
        // se simulent rencontre par rencontre via executerAvancementTourCoupe (memes
        // creneaux qu'un tournoi individuel classique), pas ici. Jamais en Saison 1
        // (demande explicite de l'utilisateur, 2026-09-18) : le capitainat ne
        // s'active qu'a partir de la Saison 2, le temps que les coachs decouvrent la
        // fonctionnalite (candidature/vote) des la Pre-saison suivante.
        if (phaseNouvelleSemaine.type === 'tournoi' && phaseNouvelleSemaine.positionSemaine === 2
            && phaseAffichee(nouvelleSemaine).numeroSaison >= 2) {
            resoudreCapitainesSaison(phaseAffichee(nouvelleSemaine).numeroSaison);
        }

        // Coupe Davis / Fed Cup : a l'entree en semaine des styles (S-1), la surface
        // et la composition doivent etre DEFINITIVES, jamais encore "probable" - si
        // le capitaine n'a rien soumis pendant ses fenetres S-3/S-2, le repli
        // automatique s'applique maintenant, pour de bon, plutot que d'attendre la
        // toute premiere simulation de rubber (demande explicite de l'utilisateur,
        // 2026-08-26 : a S-1 les joueurs ne doivent plus pouvoir changer).
        db.prepare("SELECT * FROM coupe_equipes WHERE statut != 'termine' AND semaine = ?").all(nouvelleSemaine + 1)
            .forEach(function (tie) {
                assurerSurfaceAuto(tie);
                const tieAJour = db.prepare('SELECT * FROM coupe_equipes WHERE id = ?').get(tie.id);
                assurerCompositionAuto(tieAJour, tieAJour.nation_domicile);
                assurerCompositionAuto(tieAJour, tieAJour.nation_exterieur);
            });

        const semaineOuvertureFavoris = nouvelleSemaine + 5;
        const semaineOuvertureEntrants = nouvelleSemaine + 5;
        const semaineTirage = nouvelleSemaine + 1;
        const phaseOuvertureEntrants = phaseDeSemaine(semaineOuvertureEntrants);
        const phaseTirage = phaseDeSemaine(semaineTirage);

        // Ouverture des inscriptions (S-5) : le pool d'entrants existe des maintenant,
        // consultable dans l'onglet "Inscrits", meme si personne n'est encore inscrit.
        // Une seule fois par entree calendaire due (tous circuits), plus par joueur.
        // Pre-saison/Semaine 0 : rien a ouvrir, ces semaines n'ont jamais de tournoi.
        // EXCEPTION : les Masters de fin de saison (categorie 'finals') ne sont jamais
        // crees ici - leurs 8 qualifies sont determines par genererEntrantsFinals au
        // moment du tirage (S-1, ci-dessous), pas 5 semaines a l'avance, pour refleter
        // le classement Race a jour juste apres le dernier tournoi de la saison
        // reguliere (Stockholm cote ATP, Hong Kong cote WTA) plutot qu'un instantane
        // perime pris bien avant que ces derniers points ne soient marques (bug
        // signale par l'utilisateur, 2026-08-24 - la semaine des Finals a ete decalee
        // d'une semaine dans calendrier-tournois.js pour degager le delai necessaire).
        const rivauxUtilisesOuverture = new Set();
        if (phaseOuvertureEntrants.type === 'tournoi') {
            const entreesOuverture = CALENDRIER_TOURNOIS
                .filter(function (t) { return t.semaine_debut === phaseOuvertureEntrants.positionSemaine && t.categorie !== 'finals'; })
                .sort(function (a, b) { return b.taille_tableau - a.taille_tableau; })
                .filter(function (entree) {
                    return !db.prepare('SELECT id FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(entree.id, semaineOuvertureEntrants)
                        && !tournoiDejaCreeCetteSaison(entree.id, semaineOuvertureEntrants);
                });
            const repartitionOuverture = repartirRivauxSemaine(entreesOuverture, semaineOuvertureEntrants, rivauxUtilisesOuverture);
            entreesOuverture.forEach(function (entree) {
                creerTournoi(entree, semaineOuvertureEntrants, rivauxUtilisesOuverture, repartitionOuverture.get(entree.id));
            });
        }

        // Tirage au sort (S-1) : le pool est fige, seede et place dans le tableau.
        const rivauxUtilisesTirage = new Set();
        if (phaseTirage.type === 'tournoi') {
            const entreesTirage = CALENDRIER_TOURNOIS
                .filter(function (t) { return t.semaine_debut === phaseTirage.positionSemaine; })
                .sort(function (a, b) { return b.taille_tableau - a.taille_tableau; });
            const repartitionTirage = repartirRivauxSemaine(
                entreesTirage.filter(function (e) {
                    return !db.prepare('SELECT 1 FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(e.id, semaineTirage)
                        && !tournoiDejaCreeCetteSaison(e.id, semaineTirage);
                }),
                semaineTirage, rivauxUtilisesTirage
            );
            entreesTirage.forEach(function (entree) {
                let tournoiRow = db.prepare('SELECT * FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(entree.id, semaineTirage);
                if (!tournoiRow) {
                    if (tournoiDejaCreeCetteSaison(entree.id, semaineTirage)) return; // deja joue cette saison a une autre position (decalage de calendrier)
                    const nouveauId = creerTournoi(entree, semaineTirage, rivauxUtilisesTirage, repartitionTirage.get(entree.id));
                    tournoiRow = { id: nouveauId, statut: 'inscriptions' };
                }
                if (tournoiRow.statut === 'inscriptions') {
                    // Plus d'inscription forcee des joueurs du Top 30 fixe aux tournois
                    // obligatoires (revient sur le choix du 2026-08-23, demande explicite
                    // de l'utilisateur, 2026-08-24) : le respect de l'obligation se
                    // verifie desormais au calcul des points (pointsRetenusParEntiteCircuit),
                    // pas ici a l'inscription.
                    tirerAuSort(tournoiRow.id, entree);
                }
            });
        }

        // Auto-inscription des favoris : intrinsequement une action par coach/joueur,
        // reste une boucle par joueur (le pool existe deja grace a l'ouverture des
        // inscriptions ci-dessus, donc ceci remplace un lambda plutot que d'en creer un).
        // Retente CHAQUE semaine pour tout favori dont le tournoi est dans la fenetre
        // d'inscription ouverte (nouvelleSemaine+1 a nouvelleSemaine+5), plutot qu'une
        // SEULE fois pile a l'ouverture (semaineOuvertureFavoris) : avant ce correctif,
        // un echec ponctuel a ce moment precis (joueur blesse cette semaine-la par
        // exemple) empechait silencieusement et DEFINITIVEMENT l'inscription promise
        // ("Inscription automatique a l'ouverture des inscriptions") - le coeur restait
        // affiche sur tournois.html sans que rien ne se passe plus jamais (bug signale
        // par l'utilisateur, 2026-09-22). inscrireJoueurAuTournoi est deja sans effet
        // si l'inscription existe deja ou si le tableau est tire, donc aucun risque de
        // doublon ni de tentative tardive.
        // Coeurs recales sur la vraie semaine de leur tournoi AVANT de les relire, pour
        // que ce qui est inscrit ici soit exactement ce que le coach voit (et peut
        // retirer) sur le calendrier (2026-11-19).
        realignerFavoris();
        joueurs.forEach(function (player) {
            const favoris = db.prepare('SELECT calendrier_id, semaine FROM tournoi_favoris WHERE player_id = ? AND semaine BETWEEN ? AND ?')
                .all(player.id, nouvelleSemaine + 1, semaineOuvertureFavoris);
            favoris.forEach(function (favori) {
                const entreeFavori = CALENDRIER_TOURNOIS.find(function (t) { return t.id === favori.calendrier_id; });
                if (!entreeFavori) return;
                // Recale sur la position REELLEMENT attendue aujourd'hui avant d'inscrire :
                // le calendrier a pu bouger depuis que ce coeur a ete pose (recalage de
                // saison, decalage de tournoi...), et favori.semaine n'est jamais retouche
                // par ces patches. Sans ce recalage, un favori devenu perime cree un
                // tournoi FANTOME a l'ancienne semaine au lieu de rejoindre le vrai pool -
                // le joueur se retrouve inscrit 2 fois (le vrai pool + le fantome), et les
                // deux se masquent mutuellement du calendrier (bug signale par
                // l'utilisateur, 2026-09-24 : Rotterdam Open et Qatar Open/Doha, chacun
                // avec un pool fantome cree une semaine trop tot).
                const phaseFavori = phaseDeSemaine(favori.semaine);
                if (phaseFavori.type !== 'tournoi') return;
                const semaineCible = favori.semaine + (entreeFavori.semaine_debut - phaseFavori.positionSemaine);
                const dejaInscrit = db.prepare('SELECT 1 FROM tournoi_liste_attente WHERE calendrier_id = ? AND semaine = ? AND player_id = ?')
                    .get(favori.calendrier_id, semaineCible, player.id);
                if (dejaInscrit) return;
                const joueurAJour = db.prepare('SELECT * FROM players WHERE id = ?').get(player.id);
                const resultat = inscrireJoueurAuTournoi(player.user_id, joueurAJour, entreeFavori, semaineCible);
                tracerInscription(player.id, player.user_id, entreeFavori.id, semaineCible, 'inscription', 'favori_auto',
                    resultat && resultat.error ? resultat.error : 'ok');
                if (resultat && resultat.error) {
                    console.log('[favori] inscription automatique differee - player ' + player.id + ', ' + entreeFavori.id + ', semaine ' + semaineCible + ' : ' + resultat.error);
                }
            });
        });

        notifierCopieDeTest();
        return nouvelleSemaine;
}

app.post('/api/admin/avancer-semaine', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const nouvelleSemaine = executerAvancementSemaine();
        res.json({ success: true, nouvelleSemaine });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/admin/avancer-tour', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const quelqueChoseSimule = executerAvancementTour(true);
        const quelqueChoseSimuleCoupe = executerAvancementTourCoupe(true);
        res.json({ success: true, quelqueChoseSimule: quelqueChoseSimule || quelqueChoseSimuleCoupe });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Combine avancer-semaine + avancer-tour en boucle : joue tous les tours de tous
// les tournois/rencontres de Coupe Davis dus pour la semaine qui vient de
// commencer, sans attendre les creneaux horaires reels. S'arrete naturellement
// des qu'un tournoi/tie touche a une semaine ingame pas encore commencee (meme
// verrou que "Avancer un tour" seul, executerAvancementTour/Coupe) - jamais de
// franchissement vers la semaine suivante. Plafond de securite (50 iterations)
// tres au-dela du plus grand tableau possible (7 tours), simple garde-fou.
app.post('/api/admin/avancer-semaine-et-jouer', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const nouvelleSemaine = executerAvancementSemaine();
        let toursJoues = 0;
        for (let i = 0; i < 50; i++) {
            const simuleTournoi = executerAvancementTour(true);
            const simuleCoupe = executerAvancementTourCoupe(true);
            if (!simuleTournoi && !simuleCoupe) break;
            toursJoues++;
        }
        res.json({ success: true, nouvelleSemaine, toursJoues });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Verrou manuel : tant que la saison n'est pas "lancee", les 2 schedulers
// automatiques (verifierAvancementAuto/verifierAvancementTourAuto) ne font rien,
// meme si l'horaire reel est depasse - permet de rester bloque en Pre-saison
// aussi longtemps que voulu avant de demarrer une vraie partie. Les boutons
// manuels "Avancer semaine"/"Avancer tour" restent actifs independamment de ce
// verrou (action deliberee de l'admin, jamais bloquee).
app.post('/api/admin/lancer-saison', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        // Redemarre la fenetre de rattrapage a partir de maintenant : evite qu'un
        // long temps de pause ne soit compte comme des echeances manquees a
        // rattraper d'un coup au moment du lancement.
        db.prepare('UPDATE jeu_etat SET saison_lancee = 1, derniere_avancee_auto = ? WHERE id = 1').run(new Date().toISOString());
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Pause manuelle (symetrique de lancer-saison) : meme verrou saison_lancee que
// celui pose automatiquement a chaque nouvelle Pre-saison - bloque les 2
// schedulers auto (semaine + tour), jamais les boutons manuels d'avancement
// (demande explicite de l'utilisateur, 2026-08-23 : jusqu'ici seule la reprise
// avait un bouton, jamais la mise en pause elle-meme).
app.post('/api/admin/pauser-saison', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        db.prepare('UPDATE jeu_etat SET saison_lancee = 0 WHERE id = 1').run();
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Route temporaire (2026-08-20) : restaure manuellement le coaching mental perdu
// d'un joueur bloque a tort par le bug "inscription = engage" (corrige juste
// avant) - credite le +1 a gagner / +1 a deplacer que la semaine en cours aurait
// du donner. A n'utiliser qu'une fois, uniquement pour un joueur reellement
// concerne (le coach doit confirmer que la semaine n'a pas encore avance).
app.post('/api/admin/restaurer-coaching-mental/:playerId', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const { playerId } = req.params;
        const info = db.prepare(`
            UPDATE players SET
                points_dispositions_a_gagner = points_dispositions_a_gagner + 1,
                points_dispositions_a_deplacer = points_dispositions_a_deplacer + 1
            WHERE id = ?
        `).run(playerId);
        if (info.changes === 0) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Route temporaire (2026-08-20) : diagnostique les doublons de personnages
// (aucune contrainte d'unicite sur (user_id, type) avant le garde-fou ajoute sur
// /api/joueurs - un double-clic/double-soumission du formulaire de creation
// pouvait creer 2 fois la paire joueur+joueuse pour le meme compte, silencieusement,
// bug signale par l'utilisateur via un doublon visible dans l'annuaire). Renvoie
// chaque paire en double avec assez de contexte (nb de matchs/tournois lies) pour
// decider en toute securite laquelle des 2 lignes supprimer - a retirer une fois
// le/les doublon(s) trouve(s) et nettoye(s) manuellement.
app.get('/api/admin/diagnostiquer-doublons-joueurs', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        const groupes = db.prepare(`
            SELECT user_id, type, COUNT(*) AS n
            FROM players
            GROUP BY user_id, type
            HAVING n > 1
        `).all();

        const resultat = groupes.map(function (g) {
            const lignes = db.prepare('SELECT * FROM players WHERE user_id = ? AND type = ? ORDER BY id').all(g.user_id, g.type);
            lignes.forEach(function (l) {
                l.nbMatchs = db.prepare('SELECT COUNT(*) AS n FROM matchs WHERE player_id = ?').get(l.id).n;
                l.nbTournois = db.prepare('SELECT COUNT(*) AS n FROM tournoi_joueurs WHERE player_id = ? AND est_reel = 1').get(l.id).n;
            });
            return { userId: g.user_id, coachNom: nomCoach(g.user_id), type: g.type, joueurs: lignes };
        });

        res.json({ success: true, doublons: resultat });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Avancement automatique : fidele au PDF ("chaque semaine reelle equivaut a deux
// semaines ingame"), rythme fixe a lundi et jeudi 8h00 heure FRANCAISE (Europe/Paris).
const JOURS_ECHEANCE_AUTO = [1, 4]; // lundi, jeudi
const HEURE_ECHEANCE_AUTO = 8;
const JOURS_SEMAINE_INTL = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// Decompose un instant en date/heure LOCALE Europe/Paris (gere automatiquement le
// passage heure ete/hiver via Intl, sans dependance externe).
function partiesParis(date) {
    const dtf = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Europe/Paris', hour12: false, weekday: 'short',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    const parts = dtf.formatToParts(date).reduce(function (acc, p) { acc[p.type] = p.value; return acc; }, {});
    return {
        annee: Number(parts.year), mois: Number(parts.month), jour: Number(parts.day),
        heure: Number(parts.hour === '24' ? '0' : parts.hour), minute: Number(parts.minute), seconde: Number(parts.second),
        jourSemaine: JOURS_SEMAINE_INTL[parts.weekday]
    };
}

// Construit l'instant UTC correspondant a une date/heure LOCALE Paris donnee (annee,
// moisIndex0 0-11, jour, heure) - contrairement a `new Date(y,m,d,h)` qui utilise le
// fuseau du SERVEUR : sur Railway (UTC), ca decalait l'avancement automatique de 2h
// l'ete / 1h l'hiver par rapport a l'heure francaise annoncee (bug signale par
// l'utilisateur, 2026-08-24 : "10:00" affiche au lieu de "8:00").
function dateParisVersUTC(annee, moisIndex0, jour, heure) {
    const approx = new Date(Date.UTC(annee, moisIndex0, jour, heure, 0, 0));
    const p = partiesParis(approx);
    const commeUTC = Date.UTC(p.annee, p.mois - 1, p.jour, p.heure, p.minute, p.seconde);
    return new Date(approx.getTime() - (commeUTC - approx.getTime()));
}

// Premiere echeance strictement apres `date` (lundi ou jeudi, 8h00 heure de Paris).
// Avance jour par jour (calendrier Paris) jusqu'a tomber sur un jour valide dont le
// crenau de 8h n'est pas deja passe par rapport a `date`.
function prochaineEcheanceApres(date) {
    let p = partiesParis(date);
    let candidate = dateParisVersUTC(p.annee, p.mois - 1, p.jour, HEURE_ECHEANCE_AUTO);
    while (candidate.getTime() <= date.getTime() || !JOURS_ECHEANCE_AUTO.includes(partiesParis(candidate).jourSemaine)) {
        const pSuivant = partiesParis(new Date(candidate.getTime() + 24 * 3600 * 1000));
        candidate = dateParisVersUTC(pSuivant.annee, pSuivant.mois - 1, pSuivant.jour, HEURE_ECHEANCE_AUTO);
    }
    return candidate;
}

// Toutes les echeances strictement apres `depuis` et jusqu'a `jusqua` inclus, dans
// l'ordre chronologique - couvre le rattrapage de plusieurs echeances manquees.
function echeancesEntre(depuis, jusqua) {
    const resultat = [];
    let courante = prochaineEcheanceApres(depuis);
    while (courante.getTime() <= jusqua.getTime()) {
        resultat.push(courante);
        courante = prochaineEcheanceApres(courante);
    }
    return resultat;
}

let avancementAutoEnCours = false;

// Verifie si une ou plusieurs echeances sont dues et les rattrape dans l'ordre.
// Appelee au demarrage (rattrapage si le serveur etait eteint) puis toutes les
// minutes (INTERVALLE_VERIFICATION_MS, plus bas dans ce fichier). Pas de verrou
// complexe necessaire au-dela du booleen ci-dessus :
// Node est single-threaded et toutes les operations DB sont synchrones
// (better-sqlite3), donc aucun risque reel de concurrence avec un clic manuel sur
// le bouton admin - les deux s'executent simplement l'un apres l'autre.
function verifierAvancementAuto() {
    const gate = db.prepare('SELECT saison_lancee FROM jeu_etat WHERE id = 1').get();
    if (!gate.saison_lancee) return;
    if (avancementAutoEnCours) return;
    avancementAutoEnCours = true;
    try {
        const etat = db.prepare('SELECT derniere_avancee_auto FROM jeu_etat WHERE id = 1').get();
        if (!etat.derniere_avancee_auto) {
            // Premier demarrage jamais vu : point de depart = maintenant, sans
            // rattrapage retroactif (eviterait une rafale d'avancees au tout
            // premier deploiement de cette fonctionnalite).
            db.prepare('UPDATE jeu_etat SET derniere_avancee_auto = ? WHERE id = 1').run(new Date().toISOString());
            return;
        }

        const echeances = echeancesEntre(new Date(etat.derniere_avancee_auto), new Date());
        echeances.forEach(function (echeance) {
            executerAvancementSemaine();
            db.prepare('UPDATE jeu_etat SET derniere_avancee_auto = ? WHERE id = 1').run(echeance.toISOString());
        });
    } finally {
        avancementAutoEnCours = false;
    }
}

// Creneaux de simulation "un tour a la fois", en heures depuis le "changement
// semaine" (8h00, lundi ou jeudi) de la semaine ingame concernee - fonctionne aussi
// bien pour une semaine lundi-mercredi que jeudi-samedi puisque tout est relatif.
const CRENEAUX_TOUR_1_SEMAINE = [0, 9, 24, 33, 48, 52];        // tour1..tour6 (5 ou 6 tours, 1 semaine)
const CRENEAUX_TOUR_2_SEMAINES_S1 = [4, 28, 52];               // tours 1-3 (semaine ingame de depart)
const CRENEAUX_TOUR_2_SEMAINES_S2 = [0, 9, 28, 52];            // huitieme/quart/demi/finale (semaine ingame suivante)

// Simule, pour chaque tournoi en cours, le(s) tour(s) dont le creneau horaire est
// deja atteint (rattrapage naturel si plusieurs echeances ont ete manquees).
// `force=true` (bouton admin manuel, symetrique du bouton "Avancer semaine") ignore
// le creneau horaire et simule immediatement le prochain tour de chaque tournoi, sans
// pour autant contourner la contrainte structurelle "semaine ingame pas commencee"
// (impossible de jouer les huitiemes d'un GC avant que sa 2e semaine n'ait debute).
// Retourne true si au moins un tour a ete simule.
function executerAvancementTour(force) {
    let quelqueChoseSimule = false;

    // Filet de securite : la semaine en cours doit toujours avoir une ancre (postee
    // normalement par executerAvancementSemaine des qu'elle debute). Comble un trou
    // residuel si une transition anterieure a tourne avant la correction du bug
    // d'ancre decalee d'une semaine (2026-08-20), sans quoi le tournoi de la semaine
    // en cours ne trouverait jamais d'ancre et resterait bloque a "rien a simuler".
    const etatCourant = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    db.prepare('INSERT OR IGNORE INTO semaines_reelles (semaine, debut_reel) VALUES (?, ?)').run(etatCourant.semaine_actuelle, new Date().toISOString());

    // Filet de securite (2), 2026-09-11, CORRIGE le 2026-09-11 (meme jour, regression
    // constatee en prod - voir plus bas) : une semaine PASSEE (deja atteinte ou
    // depassee par semaine_actuelle) peut elle aussi n'avoir jamais recu d'ancre (bug
    // constate : semaine_actuelle a la semaine 4, mais aucune ligne semaines_reelles
    // pour la semaine 3 alors que 1, 2 et 4 en ont une - un tournoi deja tire mais
    // jamais commence restait alors bloque pour toujours, meme via le bouton force
    // "Avancer un tour", puisque le garde-fou ci-dessus ne comble que la semaine
    // COURANTE). On comble ici toute semaine <= semaine_actuelle portee par un
    // tournoi 'a_venir' mais sans ancre, avec une date tres ancienne (epoque Unix)
    // plutot que "maintenant" - une semaine deja entamee depuis longtemps doit voir
    // tous ses creneaux consideres comme deja passes, pas redemarrer un delai de
    // plusieurs jours reels.
    // REGRESSION EVITEE : la toute premiere version de ce filet comblait aussi les
    // semaines FUTURES (ex. les tournois de S1 tires par avance pendant S0, dont le
    // tirage precede toujours de plusieurs jours reels la semaine ou ils se jouent
    // reellement - etat NORMAL et volontaire, pas un bug). En les traitant comme
    // "orphelines", elle leur donnait elle aussi une ancre epoque -> tous leurs
    // creneaux devenaient instantanement "dus", et le scheduler automatique (boucle
    // `while(encore)` ci-dessous, jamais interrompue en mode non-force) jouait alors
    // le tournoi ENTIER d'un coup des le prochain passage, des jours trop tot - les
    // pronostics (et le choix de styles) n'avaient jamais la moindre fenetre pour
    // s'ouvrir. D'ou la condition `s <= semaine_actuelle` : seules les semaines deja
    // atteintes ou depassees sont concernees, jamais une semaine pas encore commencee.
    const semainesNecessaires = new Set();
    db.prepare("SELECT semaine, taille_tableau, format FROM tournois WHERE statut = 'a_venir'").all().forEach(function (t) {
        semainesNecessaires.add(t.semaine);
        if (calculerLabelsTours(t.taille_tableau, t.format).length === 7) semainesNecessaires.add(t.semaine + 1);
    });
    const insererAncreManquante = db.prepare('INSERT OR IGNORE INTO semaines_reelles (semaine, debut_reel) VALUES (?, ?)');
    semainesNecessaires.forEach(function (s) {
        if (s <= etatCourant.semaine_actuelle) insererAncreManquante.run(s, new Date(0).toISOString());
    });

    const idsTournoisActifs = db.prepare("SELECT id FROM tournois WHERE statut = 'a_venir'").all().map(function (r) { return r.id; });

    idsTournoisActifs.forEach(function (tournoiId) {
        let encore = true;
        while (encore) {
            encore = false;
            const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
            if (!tournoi || tournoi.statut !== 'a_venir') break;

            const nbTours = calculerLabelsTours(tournoi.taille_tableau, tournoi.format).length;
            const tourIndex = tournoi.tour_actuel;
            if (tourIndex >= nbTours) break;

            // Tournoi 7 tours (2 semaines) : les tours 0-2 se jouent la semaine de
            // depart, les tours 3-6 (huitieme->finale) la semaine ingame suivante.
            const semaineTour = (nbTours === 7 && tourIndex >= 3) ? tournoi.semaine + 1 : tournoi.semaine;

            // Verrou explicite sur l'etat REEL de la partie (2026-09-11) : la seule
            // presence d'une ligne semaines_reelles pour semaineTour ne suffit pas a
            // garantir que cette semaine est vraiment arrivee - une ligne perimee (posee
            // par le bug d'ancre du 2026-09-11, avant sa correction) peut rester en base
            // indefiniment pour une semaine jamais vraiment atteinte, et fausserait alors
            // le test `if (!ancre) break` ci-dessous en le laissant toujours passer. On
            // verifie donc ICI, independamment de l'ancre, que la partie a bien atteint
            // semaineTour - sans ca, un tournoi de semaine future pouvait rejouer son
            // 1er tour des sa reinitialisation (ancre_reset) meme si la partie en est
            // encore a une semaine anterieure.
            if (semaineTour > etatCourant.semaine_actuelle) break;

            const ancre = db.prepare('SELECT debut_reel FROM semaines_reelles WHERE semaine = ?').get(semaineTour);
            if (!ancre) break; // la semaine ingame concernee n'a pas encore commence (verrou naturel)

            let pret = force;
            if (!pret) {
                const creneaux = nbTours === 7
                    ? (tourIndex < 3 ? CRENEAUX_TOUR_2_SEMAINES_S1 : CRENEAUX_TOUR_2_SEMAINES_S2)
                    : CRENEAUX_TOUR_1_SEMAINE;
                const indexCreneau = (nbTours === 7 && tourIndex >= 3) ? tourIndex - 3 : tourIndex;
                const offsetHeures = creneaux[indexCreneau];
                if (offsetHeures === undefined) break;
                // tournoi.ancre_reset (posee par /api/admin/annuler-tournoi) prend le pas
                // sur l'ancre partagee de la semaine : sans ca, un tournoi remis a l'etat
                // "tire" reutiliserait l'ancre de semaine originale (potentiellement vieille
                // de plusieurs jours), rendant tous ses creneaux instantanement "dus" et le
                // faisant se re-simuler d'un coup des le prochain passage automatique.
                const referenceReelle = tournoi.ancre_reset || ancre.debut_reel;
                const horaire = new Date(referenceReelle).getTime() + offsetHeures * 60 * 60 * 1000;
                pret = Date.now() >= horaire;
            }

            if (pret) {
                if (tournoi.format === 'poules') {
                    simulerUnTourPoules(tournoiId);
                } else {
                    simulerUnTour(tournoiId);
                }
                quelqueChoseSimule = true;
                encore = !force; // en mode force, un seul tour par tournoi et par clic
            }
        }
    });

    // Un tour simule = des resultats de match ecrits -> classements Live/Race et
    // records de badges potentiellement changes : on vide les caches lourds.
    if (quelqueChoseSimule) invaliderCachesLourds();
    return quelqueChoseSimule;
}

// Diagnostic LECTURE SEULE (2026-09-11) : rejoue EXACTEMENT la meme logique de
// verrouillage qu'executerAvancementTour (verrou semaine_actuelle, ancre, creneau)
// pour chaque tournoi 'a_venir', sans jamais rien simuler ni ecrire en base -
// permet de VERIFIER avant de rouvrir le site qu'aucun tournoi ne va jouer un tour
// tant que sa semaine n'est pas reellement arrivee, plutot que de devoir le croire
// sur parole.
function diagnostiquerAvancementTournois() {
    const etatCourant = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    const tournois = db.prepare("SELECT * FROM tournois WHERE statut = 'a_venir' ORDER BY semaine, circuit, nom").all();

    const diagnostics = tournois.map(function (tournoi) {
        const nbTours = calculerLabelsTours(tournoi.taille_tableau, tournoi.format).length;
        const tourIndex = tournoi.tour_actuel;
        const base = { id: tournoi.id, calendrierId: tournoi.calendrier_id, nom: tournoi.nom, semaine: tournoi.semaine, tourActuel: tourIndex, nbTours };

        if (tourIndex >= nbTours) return Object.assign(base, { etat: 'termine_en_attente_statut' });

        const semaineTour = (nbTours === 7 && tourIndex >= 3) ? tournoi.semaine + 1 : tournoi.semaine;
        if (semaineTour > etatCourant.semaine_actuelle) {
            return Object.assign(base, { etat: 'bloque_semaine_pas_arrivee', semaineTour, semaineActuelleJeu: etatCourant.semaine_actuelle });
        }

        const ancre = db.prepare('SELECT debut_reel FROM semaines_reelles WHERE semaine = ?').get(semaineTour);
        if (!ancre) return Object.assign(base, { etat: 'bloque_aucune_ancre', semaineTour });

        const creneaux = nbTours === 7
            ? (tourIndex < 3 ? CRENEAUX_TOUR_2_SEMAINES_S1 : CRENEAUX_TOUR_2_SEMAINES_S2)
            : CRENEAUX_TOUR_1_SEMAINE;
        const indexCreneau = (nbTours === 7 && tourIndex >= 3) ? tourIndex - 3 : tourIndex;
        const offsetHeures = creneaux[indexCreneau];
        if (offsetHeures === undefined) return Object.assign(base, { etat: 'bloque_pas_de_creneau' });

        const referenceReelle = tournoi.ancre_reset || ancre.debut_reel;
        const horaire = new Date(referenceReelle).getTime() + offsetHeures * 60 * 60 * 1000;
        const pret = Date.now() >= horaire;
        return Object.assign(base, {
            etat: pret ? 'PRET_A_JOUER_AU_PROCHAIN_PASSAGE' : 'attend_son_creneau',
            semaineTour,
            referenceUtilisee: tournoi.ancre_reset ? 'ancre_reset (tournoi)' : 'ancre de semaine (partagee)',
            referenceHoraire: referenceReelle,
            offsetHeures,
            creneauDu: new Date(horaire).toISOString()
        });
    });

    return { semaineActuelleJeu: etatCourant.semaine_actuelle, diagnostics };
}

app.get('/api/admin/verifier-avancement', (req, res) => {
    try {
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }
        res.json({ success: true, lectureSeuleRienEcrit: true, ...diagnostiquerAvancementTournois() });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

let avancementTourEnCours = false;

function verifierAvancementTourAuto() {
    const gate = db.prepare('SELECT saison_lancee FROM jeu_etat WHERE id = 1').get();
    if (!gate.saison_lancee) return;
    if (avancementTourEnCours) return;
    avancementTourEnCours = true;
    try {
        executerAvancementTour();
    } finally {
        avancementTourEnCours = false;
    }
}

// Coupe Davis / Fed Cup : memes creneaux qu'un tournoi individuel classique
// (CRENEAUX_TOUR_1_SEMAINE, une manche = toujours 5 rencontres = les 5 premiers
// creneaux) - une seule rencontre simulee a la fois (simulerUnRubberCoupe), jamais
// les 5 d'un coup. simulerUnRubberCoupe/finaliserMancheCoupe/genererMancheSuivante
// sont definis plus bas (section Coupe Davis), disponibles ici par hoisting.
function executerAvancementTourCoupe(force) {
    let quelqueChoseSimule = false;
    const idsTiesActifs = db.prepare("SELECT id FROM coupe_equipes WHERE statut = 'a_venir'").all().map(function (r) { return r.id; });

    idsTiesActifs.forEach(function (tieId) {
        let encore = true;
        while (encore) {
            encore = false;
            const tie = db.prepare('SELECT * FROM coupe_equipes WHERE id = ?').get(tieId);
            if (!tie || tie.statut !== 'a_venir') break;
            if (tie.rubber_actuel >= 5) break;

            const ancre = db.prepare('SELECT debut_reel FROM semaines_reelles WHERE semaine = ?').get(tie.semaine);
            if (!ancre) break; // la semaine ingame de cette manche n'a pas encore commence

            let pret = force;
            if (!pret) {
                const offsetHeures = CRENEAUX_TOUR_1_SEMAINE[tie.rubber_actuel];
                if (offsetHeures === undefined) break;
                const horaire = new Date(ancre.debut_reel).getTime() + offsetHeures * 60 * 60 * 1000;
                pret = Date.now() >= horaire;
            }

            if (pret) {
                simulerUnRubberCoupe(tieId);
                quelqueChoseSimule = true;
                encore = !force;
            }
        }
    });

    return quelqueChoseSimule;
}

let avancementTourCoupeEnCours = false;

function verifierAvancementTourCoupeAuto() {
    const gate = db.prepare('SELECT saison_lancee FROM jeu_etat WHERE id = 1').get();
    if (!gate.saison_lancee) return;
    if (avancementTourCoupeEnCours) return;
    avancementTourCoupeEnCours = true;
    try {
        executerAvancementTourCoupe();
    } finally {
        avancementTourCoupeEnCours = false;
    }
}

const COEFFICIENTS_SURFACE = {
    dur: { service: 2, retour: 2, coup_droit_revers: 2, effet: 1, volee: 1, deplacement: 1, puissance: 2, resistance: 1 },
    herbe: { service: 2, retour: 2, coup_droit_revers: 1, effet: 2, volee: 2, deplacement: 1, puissance: 1, resistance: 1 },
    terre: { service: 1, retour: 1, coup_droit_revers: 2, effet: 2, volee: 1, deplacement: 2, puissance: 1, resistance: 2 }
};

// Double (Coupe Davis/Fed Cup uniquement, pas encore un vrai mode de jeu - simple
// apercu chiffre pour l'instant) : memes coefficients que COEFFICIENTS_SURFACE,
// ponderes par un bonus/malus qui valorise le jeu au filet (Volee tres fortement,
// Deplacement un peu) et penalise le jeu de fond de court pur (Puissance/Resistance),
// Service/Retour/Coup droit-Revers/Effet inchanges (deja maximaux sur les surfaces
// qui comptent, un bonus supplementaire ne les differenciait pas davantage).
const COEFFICIENTS_DOUBLE = {
    dur: { service: 2, retour: 2, coup_droit_revers: 2, effet: 1, volee: 2.25, deplacement: 1.25, puissance: 1.5, resistance: 0.75 },
    herbe: { service: 2, retour: 2, coup_droit_revers: 1, effet: 2, volee: 4.5, deplacement: 1.25, puissance: 0.75, resistance: 0.75 },
    terre: { service: 1, retour: 1, coup_droit_revers: 2, effet: 2, volee: 2.25, deplacement: 2.5, puissance: 0.75, resistance: 1.5 }
};

function niveauDouble(player, surface, bonusEnergieMisee) {
    const coefs = COEFFICIENTS_DOUBLE[surface];
    let total = 0;
    COMPETENCES.forEach(function (cle) {
        total += player[cle] * coefs[cle];
    });
    total += player.forme + player.points_energie + player['surface_' + surface + '_automatismes'] + (bonusEnergieMisee || 0);
    return total;
}

function niveauNormal(player, surface, bonusEnergieMisee) {
    const coefs = COEFFICIENTS_SURFACE[surface];
    let total = 0;
    COMPETENCES.forEach(function (cle) {
        total += player[cle] * coefs[cle];
    });
    // L'energie de base compte integralement (comme avant) ; une mise d'energie sur
    // ce tournoi s'ajoute PAR-DESSUS (coefficient 5 sur la partie misee uniquement),
    // conformement a l'exemple chiffre du PDF - jamais une substitution.
    total += player.forme + player.points_energie + player['surface_' + surface + '_automatismes'] + (bonusEnergieMisee || 0);
    return total;
}

// Niveau "points importants" d'un bot (rival/lambda, en tournoi comme en Coupe
// Davis/BJK Cup) = son niveau normal + ce bonus fixe (un bot n'a ni forme ni mental
// suivis). Etait +100 jusqu'au 2026-10-01, ramene a +40 sur demande explicite de
// l'utilisateur : un joueur reel n'y gagne que (mental courant - forme), ~0 en
// debut de saison, ce qui donnait aux bots un net avantage sur les points decisifs.
const BONUS_POINTS_IMPORTANTS_BOT = 40;

function probabiliteVictoireA(diff) {
    const d = Math.abs(diff);
    let p;
    if (d <= 25) p = 50 + (d / 25) * 4;
    else if (d <= 50) p = 54 + ((d - 25) / 25) * 2.5;
    else if (d <= 100) p = 56.5 + ((d - 50) / 50) * 2.5;
    else p = 59 + ((d - 100) / 100) * 2.5;
    p = Math.min(p, 95);
    return diff >= 0 ? p / 100 : 1 - (p / 100);
}

function tirage(niveauA, niveauB) {
    return Math.random() < probabiliteVictoireA(niveauA - niveauB) ? 'A' : 'B';
}

function nomJoueur(cle) {
    return cle === 'A' ? 'Toi' : 'Adversaire';
}

// Resout UN point : tirage technique simple si ce point n'a rien de decisif
// (menacant = null), sinon un unique tirage sur niveau_mental - meme mecanique que
// resoudrePointTB pour le tie-break. niveau_mental est prepare par l'appelant :
// niveau SANS la forme, PLUS le mental courant (regle PDF - sur les points
// importants la forme ne compte pas, le mental la remplace). Plus de 1er tirage technique "a l'aveugle"
// suivi de relances silencieuses tant que technique et mental ne s'accordent pas :
// chaque relance invisible gonflait quand meme pointsImportants (donc le gain de
// mental max) sans jamais apparaitre dans le teletexte (demande explicite de
// l'utilisateur 2026-08-22, divergence assumee du PDF d'origine).
function resoudrePointJeu(niveauA_normal, niveauB_normal, niveauA_mental, niveauB_mental, menacant, libelle, mot, stats, evenements) {
    if (!menacant) {
        return tirage(niveauA_normal, niveauB_normal);
    }

    evenements.push({ type: 'point_important', texte: libelle + ' pour ' + nomJoueur(menacant) });

    stats.pointsImportants++;
    const vainqueur = tirage(niveauA_mental, niveauB_mental);
    const motMajuscule = mot.charAt(0).toUpperCase() + mot.slice(1);
    const texteResolution = vainqueur === menacant
        ? motMajuscule + ' ' + nomJoueur(vainqueur)
        : motMajuscule + ' sauve par ' + nomJoueur(vainqueur);
    evenements.push({ type: 'point_important', texte: texteResolution });
    return vainqueur;
}

// Simule un jeu (service) par une suite de tirages (2026-10-12, regle donnee par
// l'utilisateur) - plus de point par point 0-15-30-40, qui amplifiait enormement le
// moindre ecart de niveau :
//   1. tirage "service" : si le serveur l'emporte, il gagne le jeu, fin du jeu ;
//   2. sinon le relanceur obtient une BALLE DE BREAK : tirage sur les niveaux
//      "points importants" (annonce + issue dans le teletexte). Convertie = jeu au
//      relanceur ; sauvee = on revient au tirage 1, et ainsi de suite.
// Si le jeu conclurait le set/match pour le SERVEUR (pointImportant, menacant ===
// serveur), le tirage 1 reste neutre et decide qui obtient la balle : balle de
// set/match pour le serveur, ou balle de break ; une balle sauvee ramene a ce
// tirage neutre, annonce "Egalite" (2026-11-13, voir plus bas). Si c'est pour le
// RELANCEUR, ses balles de break portent le
// libelle specifique ("Balle de break / Balle de set", etc.). Le tie-break, lui,
// reste joue point par point.
function resoudreJeu(serveur, niveauA_normal, niveauB_normal, niveauA_mental, niveauB_mental, pointImportant, libelleAnnonce, motResolution, menacant, stats, evenements) {
    const relanceur = serveur === 'A' ? 'B' : 'A';
    const serveurMenace = pointImportant && menacant === serveur;
    const libelleBreak = pointImportant && menacant === relanceur ? (libelleAnnonce || 'Balle de break') : 'Balle de break';

    // Jeu ou le SERVEUR peut conclure le set/match (2026-11-13, demande explicite de
    // l'utilisateur) : avant, le tirage au service etait directement la balle de
    // set/match, et le MEME tirage gagne par le relanceur pour la sauver lui donnait
    // aussi une balle de break automatique (et inversement : balle de break sauvee =
    // balle de set/match automatique). Desormais un tirage neutre (niveaux normaux,
    // sans annonce) precede chaque balle : gagne par le serveur = balle de set/match,
    // gagne par le relanceur = balle de break. Toute balle sauvee ramene a ce tirage
    // neutre, annonce "Egalite" dans le teletexte (evenement 'egalite', ignore par
    // calculerStatsMatch).
    if (serveurMenace) {
        let premierTirage = true;
        while (true) {
            if (!premierTirage) evenements.push({ type: 'egalite', texte: 'Égalité' });
            premierTirage = false;
            if (tirage(niveauA_normal, niveauB_normal) === serveur) {
                const vainqueur = resoudrePointJeu(niveauA_normal, niveauB_normal, niveauA_mental, niveauB_mental, serveur, libelleAnnonce, motResolution, stats, evenements);
                if (vainqueur === serveur) return { vainqueur: serveur, libelleUtilise: libelleAnnonce };
            } else {
                const vainqueur = resoudrePointJeu(niveauA_normal, niveauB_normal, niveauA_mental, niveauB_mental, relanceur, libelleBreak, 'break', stats, evenements);
                if (vainqueur === relanceur) return { vainqueur: relanceur, libelleUtilise: libelleBreak };
                if (serveur === 'A') stats.ballesBreakSauveesA++; else stats.ballesBreakSauveesB++;
            }
        }
    }

    // Jeu ordinaire, ou jeu que seul le relanceur peut conclure (sur un break) : inchange.
    while (true) {
        if (tirage(niveauA_normal, niveauB_normal) === serveur) {
            return { vainqueur: serveur, libelleUtilise: null };
        }

        const vainqueurBalle = resoudrePointJeu(niveauA_normal, niveauB_normal, niveauA_mental, niveauB_mental, relanceur, libelleBreak, 'break', stats, evenements);
        if (vainqueurBalle === relanceur) {
            return { vainqueur: relanceur, libelleUtilise: libelleBreak };
        }
        // Balle de break sauvee (badge Sang-froid, records).
        if (serveur === 'A') stats.ballesBreakSauveesA++; else stats.ballesBreakSauveesB++;
    }
}

function seraitDecisifTB(pts, autre, seuil) {
    return (pts + 1 >= seuil) && (pts + 1 - autre >= 2);
}

function resoudrePointTB(niveauA_normal, niveauB_normal, niveauA_mental, niveauB_mental, menacant, stats, evenements) {
    // TOUT le tie-break se joue sur les niveaux "points importants" (2026-11-02,
    // demande explicite de l'utilisateur, conforme a la page Regles). Mais un point
    // qui ne peut pas conclure le tie-break reste discret : pas d'annonce, pas de
    // stats.pointsImportants++ - il ne compte donc ni dans les "points importants"
    // des stats (calculerStatsMatch lit les evenements point_important) ni dans le
    // gain de mental max (pointsImportants x taux). Seuls les points decisifs
    // (balle de set/match du tie-break), ci-dessous, comptent comme avant.
    if (!menacant) {
        return tirage(niveauA_mental, niveauB_mental);
    }

    evenements.push({ type: 'point_important', texte: 'Point decisif pour ' + nomJoueur(menacant) });

    // Un seul tirage, avec le mental deja integre au niveau (niveau_mental =
    // niveau_normal + mental_courant) - plus de 1er tirage technique "a l'aveugle"
    // suivi de relances silencieuses tant que technique et mental ne s'accordent
    // pas : chaque relance invisible gonflait quand meme pointsImportants (donc le
    // gain de mental max) sans jamais apparaitre dans le teletexte (demande
    // explicite de l'utilisateur 2026-08-22, divergence assumee du PDF d'origine).
    stats.pointsImportants++;
    const vainqueur = tirage(niveauA_mental, niveauB_mental);
    const texteResolution = vainqueur === menacant
        ? 'Point ' + nomJoueur(vainqueur)
        : 'Point sauve par ' + nomJoueur(vainqueur);
    evenements.push({ type: 'point_important', texte: texteResolution });
    return vainqueur;
}

function simulerTieBreak(niveauA_normal, niveauB_normal, niveauA_mental, niveauB_mental, stats, evenements, numeroSet, setsA, setsB, seuil) {
    let ptsA = 0, ptsB = 0;
    evenements.push({ type: 'tie_break_debut', texte: seuil === 10 ? '--- Super tie-break (10 points) ---' : '--- Jeu decisif (tie-break) ---', numeroSet, setsA, setsB, jeuxA: 6, jeuxB: 6 });
    while (true) {
        const menacant = seraitDecisifTB(ptsA, ptsB, seuil) ? 'A' : (seraitDecisifTB(ptsB, ptsA, seuil) ? 'B' : null);
        const vainqueur = resoudrePointTB(niveauA_normal, niveauB_normal, niveauA_mental, niveauB_mental, menacant, stats, evenements);
        if (vainqueur === 'A') ptsA++; else ptsB++;
        evenements.push({
            type: 'tie_break_point',
            texte: 'Point du tie-break remporte par ' + (vainqueur === 'A' ? 'Toi' : 'Adversaire') + ' (score : ' + ptsA + '-' + ptsB + ')',
            numeroSet, setsA, setsB, ptsA, ptsB
        });
        if ((ptsA >= seuil || ptsB >= seuil) && Math.abs(ptsA - ptsB) >= 2) break;
    }
    return ptsA > ptsB ? 'A' : 'B';
}

// Styles de jeu (choisis par le joueur reel entre S-1 et S0 d'un tournoi, cf.
// tournoi_joueurs.style_choisi) : deltas de niveau de jeu par manche pour
// Sprinter/Marathonien (cape a la derniere valeur au-dela de la 5e manche).
const STYLE_DELTAS_MANCHE = {
    sprinter: [20, 13, 6, -1, -8],
    marathonien: [0, 7, 14, 21, 28]
};

// ---------- Dispositions (activees le 2026-08-19, bareme fourni par l'utilisateur) ----------
// Bonus de niveau de jeu par rang investi dans une disposition (index = rang,
// plafonne a 10 - les gains d'intersaison/Coaching mental peuvent depasser 5 mais
// aucune valeur au-dela de 10 n'a ete fournie).
const BONUS_DISPOSITION = [0, 5, 10, 15, 20, 25, 29, 33, 36, 38, 40];
function bonusDisposition(rang) {
    return BONUS_DISPOSITION[Math.max(0, Math.min(10, Math.round(rang || 0)))];
}

// Seules les 2 lignes matchs REEL vs REEL sont ecrites separement (une par coach),
// donc match_id ET match_id_j2 peuvent chacun pointer vers la ligne matchs d'un
// joueur donne - LEFT/INNER JOIN sur l'un OU l'autre retrouve la bonne rencontre
// quel que soit le cote joue par ce joueur. Rivaux et lambdas n'ont pas de ligne
// matchs (jamais appelant ici, dispositions reservees aux vrais joueurs).
function confrontationsPasseesDeTournoi(playerId) {
    return db.prepare(`
        SELECT matchs.semaine,
               tj1.player_id AS tj1_player_id, tj1.rival_id AS tj1_rival_id,
               tj2.player_id AS tj2_player_id, tj2.rival_id AS tj2_rival_id
        FROM matchs
        JOIN tournoi_matchs AS tm ON tm.match_id = matchs.id OR tm.match_id_j2 = matchs.id
        JOIN tournoi_joueurs AS tj1 ON tj1.id = tm.joueur1_id
        JOIN tournoi_joueurs AS tj2 ON tj2.id = tm.joueur2_id
        WHERE matchs.player_id = ? AND matchs.tournoi_id IS NOT NULL
    `).all(playerId).map(function (m) {
        const jeSuisTj1 = m.tj1_player_id === Number(playerId);
        return {
            semaine: m.semaine,
            adversairePlayerId: jeSuisTj1 ? m.tj2_player_id : m.tj1_player_id,
            adversaireRivalId: jeSuisTj1 ? m.tj2_rival_id : m.tj1_rival_id
        };
    });
}

// Meme principe que confrontationsPasseesDeTournoi, mais pour les rencontres de
// Coupe Davis/Fed Cup - uniquement les simples (cr.type = 'simple', jamais le
// double, qui n'a pas d'adversaire individuel unique face au joueur).
function confrontationsPasseesCoupe(playerId) {
    return db.prepare(`
        SELECT matchs.semaine,
               cr.domicile_est_reel, cr.domicile_id, cr.exterieur_est_reel, cr.exterieur_id
        FROM matchs
        JOIN coupe_rubbers AS cr ON cr.match_id = matchs.id OR cr.match_id_j2 = matchs.id
        WHERE matchs.player_id = ? AND matchs.coupe_equipe_id IS NOT NULL AND cr.type = 'simple'
    `).all(playerId).map(function (m) {
        const jeSuisDomicile = !!m.domicile_est_reel && m.domicile_id === Number(playerId);
        const adversaireEstReel = jeSuisDomicile ? !!m.exterieur_est_reel : !!m.domicile_est_reel;
        const adversaireId = jeSuisDomicile ? m.exterieur_id : m.domicile_id;
        return {
            semaine: m.semaine,
            adversairePlayerId: adversaireEstReel ? adversaireId : null,
            adversaireRivalId: adversaireEstReel ? null : adversaireId
        };
    });
}

function nbConfrontations(confrontations, adversaireEstReel, adversaireId, limiterASaison, saisonActuelle) {
    return confrontations.filter(function (c) {
        if (limiterASaison && phaseAffichee(c.semaine).numeroSaison !== saisonActuelle) return false;
        return adversaireEstReel ? c.adversairePlayerId === adversaireId : c.adversaireRivalId === adversaireId;
    }).length;
}

// Bonus de niveau de jeu apporte par les dispositions d'un vrai joueur pour UN
// match precis (tournoi individuel ET rencontres de Coupe Davis/Fed Cup en simple -
// jamais le double, qui n'a pas d'adversaire individuel unique). "fixe" s'applique pendant tout le
// match, "sangFroid" seulement dans le set decisif (3e set en best of 3, 5e set en
// best of 5 pour les Grands Chelems hommes). Plusieurs dispositions peuvent se
// cumuler (demande explicite de l'utilisateur) : chaque condition remplie ajoute
// son propre bonus indépendamment des autres.
function calculerBonusDispositions(player, adversaireEntree, contexte) {
    const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
    const saisonActuelle = phaseAffichee(semaineActuelle).numeroSaison;
    const confrontations = confrontationsPasseesDeTournoi(player.id).concat(confrontationsPasseesCoupe(player.id));
    const adversaireEstReel = !!adversaireEntree.est_reel;
    const adversaireId = adversaireEstReel ? adversaireEntree.player_id : adversaireEntree.rival_id;

    const nbSaison = nbConfrontations(confrontations, adversaireEstReel, adversaireId, true, saisonActuelle);
    const nbCarriere = nbConfrontations(confrontations, adversaireEstReel, adversaireId, false, null);

    let fixe = 0;
    if (nbSaison >= 2) fixe += bonusDisposition(player.disposition_adversite); // a partir du 3e match cette saison
    if (!contexte.esTeteDeSerie && contexte.adversaireEsTeteDeSerie) fixe += bonusDisposition(player.disposition_coupeur_de_tetes);
    if (contexte.estDemiOuFinale) fixe += bonusDisposition(player.disposition_dernier_carre);
    // 2 premiers tours normalement, 3 premiers tours pour un tournoi en 2 semaines (PDF).
    if (contexte.tourIndex <= (contexte.premiersToursMax !== undefined ? contexte.premiersToursMax : 1)) fixe += bonusDisposition(player.disposition_premiers_tours);
    if (contexte.estIndoor) fixe += bonusDisposition(player.disposition_indoor);
    if (nbCarriere >= 11) fixe += bonusDisposition(player.disposition_rivalite); // a partir du 12e match en carriere

    return { fixe, sangFroid: bonusDisposition(player.disposition_sang_froid) };
}

// Calcule les niveaux (normal/mental) d'un cote ajustes pour la manche en cours
// selon son style de jeu. Utilisee symetriquement pour A et B : un adversaire
// lambda/rival n'a simplement jamais de style (styleA falsy = aucun ajustement),
// mais un 2e vrai joueur (reel-vs-reel, cf. jouerMatchTournoi) en a un comme
// n'importe quel joueur reel. mentalCourantA n'est necessaire que pour
// "mental_acier" (seul style qui retraite specifiquement la composante mentale
// plutot que de decaler le niveau combine).
function ajusterNiveauxStyle(niveauA_normal, niveauA_mental, styleA, mentalCourantA, numeroSet) {
    if (!styleA) return { normal: niveauA_normal, mental: niveauA_mental };

    if (styleA === 'sprinter' || styleA === 'marathonien') {
        const deltas = STYLE_DELTAS_MANCHE[styleA];
        const delta = deltas[Math.min(numeroSet - 1, deltas.length - 1)];
        return { normal: niveauA_normal + delta, mental: niveauA_mental + delta };
    }
    if (styleA === 'prudence') {
        return { normal: niveauA_normal - 20, mental: niveauA_mental - 20 };
    }
    if (styleA === 'en_avant') {
        return { normal: niveauA_normal + 20, mental: niveauA_mental + 20 };
    }
    if (styleA === 'reperage') {
        return { normal: niveauA_normal - 15, mental: niveauA_mental - 15 };
    }
    // Mental d'acier : sur les points importants, 80 % du mental courant remplace
    // la forme (au lieu de 100 % sans style) - niveauA_mental vaut deja
    // "normal - forme + mental courant" (malus de condition et Sang-froid inclus),
    // on en retire donc 20 % du mental courant. Corrige le 2026-11-12 (demande
    // explicite de l'utilisateur) : c'etait "normal + 0,8 x mental courant", qui
    // gardait la forme ET ajoutait le mental (reste de l'ancienne regle d'avant le
    // correctif du 2026-08-31).
    if (styleA === 'mental_acier' && mentalCourantA !== undefined) {
        return { normal: niveauA_normal, mental: niveauA_mental - mentalCourantA * 0.2 };
    }
    return { normal: niveauA_normal, mental: niveauA_mental };
}

// bonusSangFroidA/B (disposition "Sang froid", optionnels) : n'ajoutent au niveau
// de jeu que dans le SET DECISIF - le 3e set en best of 3, le 5e set en best of 5
// (Grand Chelem hommes) : cf. numeroSetDecisif ci-dessous.
// etatPhysiqueA/B (optionnels) : { forme, pointsEnergie, condition } d'un vrai
// joueur AVANT le match, pour tirer une eventuelle alerte kine jeu par jeu et
// degrader dynamiquement son niveau de jeu pour le reste du match (regle du PDF,
// demande explicite de l'utilisateur, 2026-08-21) - absent/falsy pour un
// adversaire lambda/rival ou une equipe de double, qui n'ont pas de condition
// physique individuelle suivie.
function simulerMatch(niveauA_normal, niveauA_mental, niveauB_normal, niveauB_mental, styleA, mentalCourantA, styleB, mentalCourantB, bonusSangFroidA, bonusSangFroidB, meilleurDe5, etatPhysiqueA, etatPhysiqueB, nomTournoiSiFinale) {
    // Exception PDF : un match de Grand Chelem chez les hommes se joue en 3 sets
    // gagnants (5 sets max) au lieu de 2 (3 sets max) partout ailleurs - le set
    // decisif (Sang froid, tie-break a 10 points) se deplace donc du 3e au 5e set.
    const setsRequis = meilleurDe5 ? 3 : 2;
    const numeroSetDecisif = meilleurDe5 ? 5 : 3;
    let setsA = 0, setsB = 0;
    const scoreParManche = [];
    let totalJeux = 0;
    let serveur = 'A';
    const stats = { pointsImportants: 0, ballesBreakSauveesA: 0, ballesBreakSauveesB: 0 };
    const evenements = [];
    let numeroSet = 1;

    // Condition/malus dynamiques : demarrent a l'etat d'avant-match, puis peuvent
    // evoluer jeu par jeu (voir tenterAlerteKine plus bas) - un adversaire sans
    // etatPhysique (lambda/rival/double) n'a jamais de malus, jamais de tirage.
    let conditionActuelleA = etatPhysiqueA ? (etatPhysiqueA.condition || 'en_forme') : null;
    let conditionActuelleB = etatPhysiqueB ? (etatPhysiqueB.condition || 'en_forme') : null;
    let malusActuelA = etatPhysiqueA ? malusCondition(conditionActuelleA) : 0;
    let malusActuelB = etatPhysiqueB ? malusCondition(conditionActuelleB) : 0;

    // Si un joueur atteint "Blesse" PENDANT le match, il est contraint a l'abandon
    // (meme regle que le forfait pre-match, PDF) - abandonCote stoppe la simulation
    // des que possible (voir les points d'appel plus bas).
    let abandonCote = null;

    // Renvoie l'evenement kine/abandon a pousser (ou null), sans le pousser lui-meme
    // dans `evenements` et SANS toucher a abandonCote - l'appelant insere l'evenement
    // AVANT de jouer le jeu concerne (voir les points d'appel plus bas), pas apres :
    // l'alerte precede toujours le jeu qu'elle affecte, jamais son resultat. Ne pas
    // fixer abandonCote ici permet a l'appelant de tester les DEUX cotes de maniere
    // independante avant de decider qui abandonne (cf. cas des deux joueurs blesses
    // sur le meme jeu, PDF : tirage equiprobable).
    // Nombre d'alertes kine recues par chaque cote dans CE match (2026-11-13) :
    // appliquerEtatPostMatch retire 1 point de competence PAR alerte.
    let nbAlertesA = 0, nbAlertesB = 0;
    function tenterAlerteKine(cote) {
        const etatPhysique = cote === 'A' ? etatPhysiqueA : etatPhysiqueB;
        if (!etatPhysique) return null;
        const conditionActuelle = cote === 'A' ? conditionActuelleA : conditionActuelleB;
        if (conditionActuelle === 'blesse') return null; // deja blesse, plus rien a tirer
        const nouvelleCondition = tirageDegradationJeu(conditionActuelle, etatPhysique.forme, etatPhysique.pointsEnergie);
        if (nouvelleCondition === conditionActuelle) return null;
        if (cote === 'A') { conditionActuelleA = nouvelleCondition; malusActuelA = malusCondition(nouvelleCondition); nbAlertesA++; }
        else { conditionActuelleB = nouvelleCondition; malusActuelB = malusCondition(nouvelleCondition); nbAlertesB++; }

        if (nouvelleCondition === 'blesse') {
            const estJoueuse = etatPhysique.type === 'joueuse';
            const texteAbandon = estJoueuse ? 'elle est obligée d\'abandonner.' : 'il est obligé d\'abandonner.';
            return { type: 'abandon', texte: '➕ John n\'a rien pu faire pour ' + nomJoueur(cote) + ', ' + texteAbandon };
        }
        return { type: 'kine', texte: '🚑 ' + nomJoueur(cote) + ' fait appel à John le kiné.' };
    }

    // Finale d'un tournoi (nomTournoiSiFinale renseigne par l'appelant) : ligne d'annonce
    // "<vainqueur> remporte <tournoi>" poussee JUSTE AVANT match_fin (le Live s'arrete sur
    // match_fin, une ligne posee apres ne s'afficherait jamais) - le Live y declenche aussi
    // les confettis (confettis.js). Meme convention Toi/Adversaire que les autres lignes,
    // donc miroirEvenements/remplacerNomsEvenements la traitent sans rien de special.
    // Demande explicite de l'utilisateur, 2026-09-26.
    function annoncerVictoireTournoi(coteVainqueur) {
        if (!nomTournoiSiFinale) return;
        evenements.push({ type: 'victoire_tournoi', texte: nomJoueur(coteVainqueur) + ' remporte ' + nomTournoiSiFinale });
    }

    while (setsA < setsRequis && setsB < setsRequis) {
        const bonusSetDecisifA = numeroSet === numeroSetDecisif ? (bonusSangFroidA || 0) : 0;
        const bonusSetDecisifB = numeroSet === numeroSetDecisif ? (bonusSangFroidB || 0) : 0;
        evenements.push({
            type: 'set_debut',
            texte: '--- Set ' + numeroSet + ' (Service : ' + nomJoueur(serveur) + ') ---',
            numeroSet, setsA, setsB, jeuxA: 0, jeuxB: 0, serveur
        });
        let jeuxA = 0, jeuxB = 0;
        while (true) {
            // Serveur annonce au debut de CHAQUE jeu (Live et Teletexte), pas seulement au
            // debut du set - demande explicite de l'utilisateur, 2026-09-21. Pas pour le jeu
            // decisif (tie-break), qui a sa propre annonce. N'a pas de jeuxA/jeuxB : ignore
            // par le suivi de score (Live, Multiplex).
            if (!(jeuxA === 6 && jeuxB === 6)) {
                evenements.push({ type: 'jeu_debut', texte: 'Service : ' + nomJoueur(serveur), numeroSet, serveur });
            }
            // Tirage kine/abandon AVANT ce jeu (pas apres) : l'alerte concerne le jeu
            // qui va se jouer, pas le suivant - elle s'affiche donc avant l'annonce de
            // son resultat, et son malus (le cas echeant) s'applique des ce jeu-la.
            // Les deux cotes sont TOUJOURS testes independamment (PDF) - si les deux
            // deviennent blesses sur ce meme jeu, un tirage equiprobable determine
            // lequel abandonne (sinon A "gagnait" systematiquement l'abandon des que
            // son propre tirage reussissait, le tirage de B n'etant jamais effectue).
            const alerteA = tenterAlerteKine('A');
            const alerteB = tenterAlerteKine('B');
            if (alerteA) evenements.push(alerteA);
            if (alerteB) evenements.push(alerteB);
            const aAbandonneA = alerteA && alerteA.type === 'abandon';
            const aAbandonneB = alerteB && alerteB.type === 'abandon';
            if (aAbandonneA && aAbandonneB) {
                abandonCote = Math.random() < 0.5 ? 'A' : 'B';
            } else if (aAbandonneA) {
                abandonCote = 'A';
            } else if (aAbandonneB) {
                abandonCote = 'B';
            }
            if (abandonCote) break; // ne peut meme pas commencer ce jeu

            // Recalcule a CHAQUE jeu (pas une fois par set) : une alerte kine peut avoir
            // change le malus de condition a l'instant, et ca doit affecter immediatement
            // le niveau de jeu utilise pour CE jeu. Le bonus Sang froid s'ajoute au niveau
            // normal ET au niveau mental (points importants), comme les bonus "fixes" qui
            // passent par niveauNormal puis niveauMental : sinon il ne servait a rien sur
            // les points decisifs du set decisif, justement la ou il devrait compter.
            const niveauxA = ajusterNiveauxStyle(niveauA_normal - malusActuelA + bonusSetDecisifA, niveauA_mental - malusActuelA + bonusSetDecisifA, styleA, mentalCourantA, numeroSet);
            const niveauA_normal_manche = niveauxA.normal;
            const niveauA_mental_manche = niveauxA.mental;
            const niveauxB = ajusterNiveauxStyle(niveauB_normal - malusActuelB + bonusSetDecisifB, niveauB_mental - malusActuelB + bonusSetDecisifB, styleB, mentalCourantB, numeroSet);
            const niveauB_normal_manche = niveauxB.normal;
            const niveauB_mental_manche = niveauxB.mental;

            if (jeuxA === 6 && jeuxB === 6) {
                // Set decisif (3e set en 2 sets gagnants, 5e en 3 sets gagnants) : super
                // tie-break a 10 points (au lieu de 7), 2 points d'ecart. Avant le
                // 2026-10-20, seul le 5e set en avait un (demande explicite de l'utilisateur).
                const seuilTB = numeroSet === numeroSetDecisif ? 10 : 7;
                const vainqueurTB = simulerTieBreak(niveauA_normal_manche, niveauB_normal_manche, niveauA_mental_manche, niveauB_mental_manche, stats, evenements, numeroSet, setsA, setsB, seuilTB);
                if (vainqueurTB === 'A') jeuxA++; else jeuxB++;
                totalJeux++;
                // Le tie-break compte comme un jeu pour l'alternance : celui qui l'a servi
                // en premier (= serveur courant) relance au 1er jeu du set suivant (bug
                // signale par l'utilisateur 2026-10-15 : il resservait).
                serveur = serveur === 'A' ? 'B' : 'A';
                break;
            }

            const relanceur = serveur === 'A' ? 'B' : 'A';
            const gamesServeur = serveur === 'A' ? jeuxA : jeuxB;
            const gamesRelanceur = serveur === 'A' ? jeuxB : jeuxA;
            const setsServeur = serveur === 'A' ? setsA : setsB;
            const setsRelanceur = serveur === 'A' ? setsB : setsA;

            const completeraitManchePourServeur = (gamesServeur + 1 >= 6) && (gamesServeur + 1 - gamesRelanceur >= 2);
            const completeraitManchePourRelanceur = (gamesRelanceur + 1 >= 6) && (gamesRelanceur + 1 - gamesServeur >= 2);
            const completeraitMatchServeur = completeraitManchePourServeur && (setsServeur + 1 === setsRequis);
            const completeraitMatchRelanceur = completeraitManchePourRelanceur && (setsRelanceur + 1 === setsRequis);

            // Une balle qui se gagne en cassant le service (le relanceur la remporte) est
            // toujours au moins une "balle de break" ; si elle termine aussi le set ou le
            // match, on l'indique en plus (ex: "Balle de break / Balle de set").
            let libelleAnnonce = null;
            let motResolution = null;
            let menacant = relanceur;
            if (completeraitMatchServeur) {
                libelleAnnonce = 'Balle de match';
                motResolution = 'match';
                menacant = serveur;
            } else if (completeraitMatchRelanceur) {
                libelleAnnonce = 'Balle de break / Balle de match';
                motResolution = 'break';
                menacant = relanceur;
            } else if (completeraitManchePourServeur) {
                libelleAnnonce = 'Balle de set';
                motResolution = 'set';
                menacant = serveur;
            } else if (completeraitManchePourRelanceur) {
                libelleAnnonce = 'Balle de break / Balle de set';
                motResolution = 'break';
                menacant = relanceur;
            }

            const pointImportant = libelleAnnonce !== null;

            const resultatJeu = resoudreJeu(serveur, niveauA_normal_manche, niveauB_normal_manche, niveauA_mental_manche, niveauB_mental_manche, pointImportant, libelleAnnonce, motResolution, menacant, stats, evenements);
            const vainqueurJeu = resultatJeu.vainqueur;

            if (vainqueurJeu === 'A') jeuxA++; else jeuxB++;
            totalJeux++;
            serveur = relanceur;

            evenements.push({
                type: 'jeu',
                texte: resultatJeu.libelleUtilise
                    ? resultatJeu.libelleUtilise + ' : Jeu ' + jeuxA + '-' + jeuxB
                    : 'Jeu remporte par ' + (vainqueurJeu === 'A' ? 'Toi' : 'Adversaire') + ' (score du set : ' + jeuxA + '-' + jeuxB + ')',
                numeroSet, setsA, setsB, jeuxA, jeuxB
            });
            if ((jeuxA >= 6 || jeuxB >= 6) && Math.abs(jeuxA - jeuxB) >= 2) break;
        }

        // Set incomplet suite a un abandon : le score brut du moment est quand meme
        // affiche (comme un vrai tableau de score), mais ce set n'est gagne par
        // personne (pas d'incrementation de setsA/setsB) et pas de "Set remporte
        // par..." puisqu'il ne l'a pas ete - on sort direct vers le bilan du match.
        scoreParManche.push(jeuxA + '-' + jeuxB);
        if (abandonCote) break;
        if (jeuxA > jeuxB) setsA++; else setsB++;
        evenements.push({
            type: 'set_fin',
            texte: 'Set ' + numeroSet + ' remporte par ' + (jeuxA > jeuxB ? 'Toi' : 'Adversaire') + ' (' + jeuxA + '-' + jeuxB + ')',
            numeroSet, setsA, setsB, jeuxA, jeuxB, scoreSet: jeuxA + '-' + jeuxB
        });
        numeroSet++;
    }

    if (abandonCote) {
        const vainqueurAbandon = abandonCote === 'A' ? 'B' : 'A';
        const scoreAbandon = scoreParManche.join(', ') + ' (Abandon)';
        annoncerVictoireTournoi(vainqueurAbandon);
        evenements.push({
            type: 'match_fin',
            texte: 'Match termine : ' + (vainqueurAbandon === 'A' ? 'Victoire' : 'Defaite') + ' ' + scoreAbandon,
            setsA, setsB
        });
        return {
            vainqueur: vainqueurAbandon,
            score: scoreAbandon,
            totalJeux,
            pointsImportants: stats.pointsImportants,
            ballesBreakSauveesA: stats.ballesBreakSauveesA,
            ballesBreakSauveesB: stats.ballesBreakSauveesB,
            conditionFinaleA: conditionActuelleA,
            conditionFinaleB: conditionActuelleB,
            nbAlertesA, nbAlertesB,
            evenements
        };
    }

    annoncerVictoireTournoi(setsA > setsB ? 'A' : 'B');
    evenements.push({
        type: 'match_fin',
        texte: 'Match termine : ' + (setsA > setsB ? 'Victoire' : 'Defaite') + ' ' + scoreParManche.join(', '),
        setsA, setsB
    });

    return {
        vainqueur: setsA > setsB ? 'A' : 'B',
        score: scoreParManche.join(', '),
        totalJeux,
        pointsImportants: stats.pointsImportants,
        ballesBreakSauveesA: stats.ballesBreakSauveesA,
        ballesBreakSauveesB: stats.ballesBreakSauveesB,
        conditionFinaleA: conditionActuelleA,
        conditionFinaleB: conditionActuelleB,
        nbAlertesA, nbAlertesB,
        evenements
    };
}

const ROUND_LABELS = { 2: 'Finale', 4: '1/2 finale', 8: '1/4 finale', 16: '8e de finale', 32: '16e de finale', 64: '32e de finale', 128: '64e de finale' };

// Libelles (pour le selecteur de styles, un par tour possible) de tous les tours
// qu'un joueur pourrait avoir a jouer dans un tournoi donne, dans l'ordre. Les
// Masters de fin de saison (format 'poules') ont une structure fixe a part.
function calculerLabelsTours(tailleTableau, format) {
    if (format === 'poules') {
        return ['Phase de poules (match 1)', 'Phase de poules (match 2)', 'Phase de poules (match 3)', 'Demi-finale', 'Finale'];
    }
    let taillePuissance2 = 1;
    while (taillePuissance2 < tailleTableau) taillePuissance2 *= 2;
    const labels = [];
    let entrants = taillePuissance2;
    while (entrants >= 2) {
        labels.push(ROUND_LABELS[entrants] || (entrants + 'e de finale'));
        entrants = entrants / 2;
    }
    return labels;
}

// ---------- Pronostics ----------

// Type de pari pour un tournoi donne : cascade (5 tours) pour M1000/GC, simple
// (vainqueur seul) pour tout le reste (250/500, Masters de fin de saison).
function typePronostic(tournoi) {
    return (tournoi.categorie === '1000' || tournoi.categorie === 'slam') ? 'cascade' : 'simple';
}

// Points pour un pari "vainqueur seul" correct (2026-09-10, demande explicite de
// l'utilisateur) : 250 -> 25, 500 -> 50, Masters de fin de saison -> 100
// (rarete/prestige, seuls 8 entrants). Historique : 3/3/5 -> 12/25/40 -> 25/50/80
// -> 25/50/100.
function pointsVainqueurSimple(tournoi) {
    if (tournoi.categorie === 'finals') return 100;
    if (tournoi.categorie === '500') return 50;
    return 25;
}

// Seuls les vrais joueurs sont proposables au pronostic (rivaux/lambdas exclus,
// demande explicite de l'utilisateur 2026-08-21) - SAUF si ca viderait totalement
// la liste (aucun vrai joueur dans cette portion du tableau), auquel cas on retombe
// sur la liste complete pour ne pas rendre cette tranche impronosticable.
function reelsOuTousSiVide(liste) {
    const reels = liste.filter(function (e) { return e.est_reel; });
    return reels.length > 0 ? reels : liste;
}

// Decoupe les entrants d'un tableau (tries par position_tableau) en 16 tranches
// consecutives - "huitieme de finale" designe toujours structurellement 16 joueurs,
// quelle que soit la taille du tableau (56 ou 128), donc toujours 16 tranches.
// Les lignes BYE sont exclues (jamais un choix valide, pas un vrai entrant).
function trancheHuitiemes(entrants, taillePuissance2) {
    const parTranche = taillePuissance2 / 16;
    const tranches = [];
    for (let i = 0; i < 16; i++) {
        const debut = i * parTranche;
        const brute = entrants.slice(debut, debut + parTranche).filter(function (e) { return e.nom !== 'BYE'; });
        tranches.push(reelsOuTousSiVide(brute));
    }
    return tranches;
}

// Verifie qu'une cascade soumise est interieurement coherente : chaque huitieme
// appartient bien a sa tranche, et chaque tour suivant ne pioche que parmi les 2
// choix du tour precedent pour la paire concernee. Protege contre un client qui
// soumettrait des ids incoherents, meme si l'UI normale ne le permet pas.
function validerCascade(predictions, tranchesHuitiemes) {
    const huitiemes = predictions.huitiemes, quarts = predictions.quarts, demies = predictions.demies, finale = predictions.finale, vainqueur = predictions.vainqueur;
    if (!Array.isArray(huitiemes) || huitiemes.length !== 16) return false;
    if (!Array.isArray(quarts) || quarts.length !== 8) return false;
    if (!Array.isArray(demies) || demies.length !== 4) return false;
    if (!Array.isArray(finale) || finale.length !== 2) return false;
    if (typeof vainqueur !== 'number') return false;

    for (let i = 0; i < 16; i++) {
        if (!tranchesHuitiemes[i].some(function (e) { return e.id === huitiemes[i]; })) return false;
    }
    function verifiePaires(niveauSuivant, niveauPrecedent) {
        for (let i = 0; i < niveauSuivant.length; i++) {
            const attendus = [niveauPrecedent[2 * i], niveauPrecedent[2 * i + 1]];
            if (attendus.indexOf(niveauSuivant[i]) === -1) return false;
        }
        return true;
    }
    if (!verifiePaires(quarts, huitiemes)) return false;
    if (!verifiePaires(demies, quarts)) return false;
    if (!verifiePaires(finale, demies)) return false;
    if (vainqueur !== finale[0] && vainqueur !== finale[1]) return false;

    return true;
}

// "Present au moins jusqu'au tour cible" : Vainqueur = present partout ; sinon on
// compare l'index du tour ou le joueur a reellement perdu a l'index du tour vise,
// dans l'ordre chronologique donne par calculerLabelsTours (tour le plus tot en
// premier). Perdre a un tour plus tardif implique avoir ete present a tous les
// tours precedents (il fallait les gagner pour y arriver).
function aAtteintTour(tourElimineReel, tourCible, labelsTours) {
    if (tourElimineReel === 'Vainqueur') return true;
    const idxReel = labelsTours.indexOf(tourElimineReel);
    const idxCible = labelsTours.indexOf(tourCible);
    if (idxReel === -1 || idxCible === -1) return false;
    return idxReel >= idxCible;
}

// Bareme cascade (2026-09-07, demande explicite de l'utilisateur - remplace
// l'ancien 1/2/3/4 pts par tour + 5 pour le vainqueur). Pour chaque tour de la
// phase finale (8es -> finale) :
//   - "joueur juste"  : le joueur pronostique a bien atteint ce tour       -> parJoueur pts
//   - "affiche juste" : les 2 joueurs d'un meme match sont justes tous les 2 -> parAffiche pts (en plus)
//   - "tour parfait"  : les `taille` joueurs du tour sont tous justes       -> bonusTour pts (en plus)
// Le bloc Finale ajoute BONUS_VAINQUEUR si le vainqueur pronostique gagne vraiment.
// Les bornes de la structure du tableau garantissent que 2 joueurs justes dans le
// meme match se sont forcement rencontres : "affiche juste" == "les 2 slots justes".
//   8e     : 1  / +1  / +6   -> 16 + 8  + 6  = 30 max
//   1/4    : 4  / +2  / +10  -> 32 + 8  + 10 = 50 max
//   1/2    : 10 / +5  / +20  -> 40 + 10 + 20 = 70 max
//   Finale : 20 / +25 / (+35 vainqueur) -> 40 + 25 + 35 = 100 max
// Total recuperable : 250 pts par M1000 ; DOUBLE pour un Grand Chelem (categorie
// 'slam') -> 500 pts, pour qu'un GC pese plus qu'un M1000.
const BAREME_CASCADE = [
    { cle: 'huitiemes', tour: '8e de finale', taille: 16, parJoueur: 1,  parAffiche: 1,  bonusTour: 6 },
    { cle: 'quarts',    tour: '1/4 finale',   taille: 8,  parJoueur: 4,  parAffiche: 2,  bonusTour: 10 },
    { cle: 'demies',    tour: '1/2 finale',   taille: 4,  parJoueur: 10, parAffiche: 5,  bonusTour: 20 },
    { cle: 'finale',    tour: 'Finale',       taille: 2,  parJoueur: 20, parAffiche: 25, bonusTour: 0 }
];
const BONUS_VAINQUEUR_CASCADE = 35;

// Points d'un pronostic (simple OU cascade) une fois le tournoi joue. Isolee pour
// etre partagee entre le calcul normal (calculerPointsPronostics, a la fin d'un
// tournoi) et le recalcul retroactif de l'historique (recalculerTousLesPronostics).
function scorerPronostic(tournoi, predictions, tourEliminePar, labelsTours) {
    return scorerPronosticAvec(tournoi, predictions,
        function (id, tour) {
            const tourReel = tourEliminePar.get(id);
            return !!(tourReel && aAtteintTour(tourReel, tour, labelsTours));
        },
        function (id) { return tourEliminePar.get(id) === 'Vainqueur'; });
}

// Coeur du bareme : estJuste(id, tour) dit si le joueur `id` compte comme ayant
// atteint `tour`, estVainqueur(id) s'il compte comme vainqueur. Sert au score final
// (scorerPronostic) et au suivi en cours de tournoi (pronosEnCoursTournoi : points
// deja acquis / maximum encore possible).
function scorerPronosticAvec(tournoi, predictions, estJuste, estVainqueur) {
    if (!predictions) return 0;

    if (typePronostic(tournoi) === 'simple') {
        return estVainqueur(predictions.vainqueur) ? pointsVainqueurSimple(tournoi) : 0;
    }

    let points = 0;
    BAREME_CASCADE.forEach(function (etape) {
        const picks = predictions[etape.cle] || [];
        const justes = picks.map(function (id) { return !!estJuste(id, etape.tour); });
        let nbJustes = 0;
        justes.forEach(function (ok) { if (ok) { points += etape.parJoueur; nbJustes += 1; } });
        for (let m = 0; m * 2 + 1 < justes.length; m++) {
            if (justes[2 * m] && justes[2 * m + 1]) points += etape.parAffiche;
        }
        if (nbJustes === etape.taille) points += etape.bonusTour;
    });
    if (estVainqueur(predictions.vainqueur)) points += BONUS_VAINQUEUR_CASCADE;

    if (tournoi.categorie === 'slam') points *= 2;
    return points;
}

// Suivi des pronostics pendant un tournoi (onglet Favoris, demande utilisateur
// 2026-12-17) : pour chaque coach ayant pronostique, points deja acquis et points
// encore possibles. Un joueur encore en lice a deja atteint le tour en cours
// (ROUND_LABELS[nombre de vivants]) et peut encore tout gagner ; un joueur elimine
// est fige a son tour d'elimination. Les choix d'un meme tour sont dans des zones
// disjointes du tableau, donc le maximum optimiste est toujours atteignable.
function pronosEnCoursTournoi(tournoi) {
    const pronos = db.prepare('SELECT user_id, predictions, points_gagnes FROM pronostics WHERE tournoi_id = ?').all(tournoi.id);
    if (pronos.length === 0) return [];
    const entrants = db.prepare('SELECT id, nom, tour_elimine FROM tournoi_joueurs WHERE tournoi_id = ?').all(tournoi.id);
    const tourEliminePar = new Map(entrants.map(function (e) { return [e.id, e.tour_elimine]; }));
    const nbVivants = entrants.filter(function (e) { return e.tour_elimine == null; }).length;
    const cascade = typePronostic(tournoi) === 'cascade';
    const labelsTours = cascade ? calculerLabelsTours(tournoi.taille_tableau, tournoi.format) : [];
    const idxEnCours = labelsTours.indexOf(ROUND_LABELS[nbVivants] || (nbVivants + 'e de finale'));
    const enLice = function (id) { return tourEliminePar.has(id) && tourEliminePar.get(id) == null; };
    const acquis = function (id, tour) {
        const reel = tourEliminePar.get(id);
        if (reel) return aAtteintTour(reel, tour, labelsTours);
        if (!enLice(id)) return false;
        const idx = labelsTours.indexOf(tour);
        return idx !== -1 && idxEnCours !== -1 && idx <= idxEnCours;
    };
    const estVainqueur = function (id) { return tourEliminePar.get(id) === 'Vainqueur'; };
    return pronos.map(function (p) {
        let pred = null;
        try { pred = JSON.parse(p.predictions); } catch (e) { pred = null; }
        const gagnes = p.points_gagnes != null ? p.points_gagnes : scorerPronosticAvec(tournoi, pred, acquis, estVainqueur);
        const max = p.points_gagnes != null ? p.points_gagnes : scorerPronosticAvec(tournoi, pred,
            function (id, tour) { return acquis(id, tour) || enLice(id); },
            function (id) { return estVainqueur(id) || enLice(id); });
        return { pseudo: nomCoach(p.user_id), coachUserId: p.user_id, gagnes: gagnes, restants: Math.max(0, max - gagnes) };
    }).sort(function (a, b) { return b.gagnes - a.gagnes || (b.gagnes + b.restants) - (a.gagnes + a.restants) || String(a.pseudo).localeCompare(String(b.pseudo)); });
}

// Calcule et enregistre les points de tous les pronostics en attente pour un
// tournoi qui vient d'etre simule. Appelee juste apres simulerTournoi/
// simulerTournoiPoules dans avancer-semaine.
function calculerPointsPronostics(tournoiId) {
    const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
    const enAttente = db.prepare('SELECT * FROM pronostics WHERE tournoi_id = ? AND points_gagnes IS NULL').all(tournoiId);
    if (enAttente.length === 0) return;

    const entrants = db.prepare('SELECT id, tour_elimine FROM tournoi_joueurs WHERE tournoi_id = ?').all(tournoiId);
    const tourEliminePar = new Map(entrants.map(function (e) { return [e.id, e.tour_elimine]; }));
    const labelsTours = typePronostic(tournoi) === 'cascade' ? calculerLabelsTours(tournoi.taille_tableau, tournoi.format) : null;

    enAttente.forEach(function (p) {
        let predictions;
        try { predictions = JSON.parse(p.predictions); } catch (e) { predictions = null; }
        const points = scorerPronostic(tournoi, predictions, tourEliminePar, labelsTours);
        db.prepare('UPDATE pronostics SET points_gagnes = ? WHERE id = ?').run(points, p.id);
    });
}

// Recalcul retroactif de TOUS les pronostics deja notes - one-shot au demarrage,
// garde par jeu_etat.patch_bareme_pronos_20260907. Le passage au nouveau bareme
// cascade multiplie les points par ~8 : sans re-notation de l'historique, le
// classement Pronos melangerait deux echelles. Les donnees de tableau
// (tour_elimine) restent en base, donc le recalcul est exact.
function recalculerTousLesPronostics() {
    const tournois = db.prepare(`
        SELECT DISTINCT t.* FROM tournois t
        JOIN pronostics p ON p.tournoi_id = t.id
        WHERE p.points_gagnes IS NOT NULL
    `).all();
    let nbPronos = 0;
    db.transaction(function () {
        tournois.forEach(function (tournoi) {
            const entrants = db.prepare('SELECT id, tour_elimine FROM tournoi_joueurs WHERE tournoi_id = ?').all(tournoi.id);
            const tourEliminePar = new Map(entrants.map(function (e) { return [e.id, e.tour_elimine]; }));
            const labelsTours = typePronostic(tournoi) === 'cascade' ? calculerLabelsTours(tournoi.taille_tableau, tournoi.format) : null;
            db.prepare('SELECT id, predictions FROM pronostics WHERE tournoi_id = ? AND points_gagnes IS NOT NULL').all(tournoi.id).forEach(function (p) {
                let predictions;
                try { predictions = JSON.parse(p.predictions); } catch (e) { predictions = null; }
                const points = scorerPronostic(tournoi, predictions, tourEliminePar, labelsTours);
                db.prepare('UPDATE pronostics SET points_gagnes = ? WHERE id = ?').run(points, p.id);
                nbPronos += 1;
            });
        });
    })();
    console.log('[bareme_pronos] ' + nbPronos + ' pronostic(s) re-notes sur ' + tournois.length + ' tournoi(s)');
}

function melanger(liste) {
    const copie = liste.slice();
    for (let i = copie.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = copie[i];
        copie[i] = copie[j];
        copie[j] = tmp;
    }
    return copie;
}

// --- Niveau des bots cale sur celui des joueurs reels (demande explicite de
// l'utilisateur, 2026-08-31 ; ajuste le 2026-09-09, 2026-09-10 et 2026-09-11) ---
// Le niveau de jeu d'un bot (rival persistant OU lambda jetable) n'est plus une
// valeur fixe : a chaque tirage de tournoi (et a chaque rencontre de Coupe Davis/
// BJK Cup), il est tire dans une bande de **55 a 78 %** (60-85 % avant le 2026-10-12) d'une MOYENNE de reference
// du niveau de jeu des joueurs reels SUR LA SURFACE concernee. **Plus aucun
// plancher** (2026-09-11, demande explicite - avant : 270 minimum, quel que soit
// le niveau reel des joueurs reels de reference).
//   - Tournoi : moyenne des joueurs reels REELLEMENT INSCRITS dans son tableau
//     (moyenneNiveauReelsTournoi), avec repli sur la moyenne du circuit si aucun
//     inscrit reel (2026-09-10 : avant c'etait toujours la moyenne circuit).
//   - Coupe Davis / BJK Cup : moyenne des joueurs reels SELECTIONNES DANS LES
//     COMPOSITIONS DES DEUX NATIONS de CETTE rencontre precise
//     (moyenneNiveauReelsCoupe, 2026-09-11 - avant : toujours la moyenne du
//     circuit entier, sans lien avec qui joue vraiment cette rencontre), repli sur
//     la moyenne du circuit si aucun reel n'est selectionne des deux cotes.
// Reference "niveau de jeu" = niveauNormal(joueur, surface) (forme/energie/
// automatismes du moment inclus), pas la moyenne des 3 surfaces. Les niveaux d'un
// meme tournoi sont rendus distincts tant que la largeur de bande le permet.
// 60-85 % -> 55-78 % le 2026-10-12 (demande explicite de l'utilisateur) : le nouveau
// moteur de jeu (tirage service / balle de break) resserre les ecarts de niveau, les
// joueurs reels perdaient beaucoup plus souvent contre des bots nettement plus faibles.
const NIVEAU_BOT_BANDE_BAS = 0.55;
const NIVEAU_BOT_BANDE_HAUT = 0.78;

function moyenneNiveau(reels, surface) {
    if (reels.length === 0) return null;
    return reels.reduce(function (s, p) { return s + niveauNormal(p, surface); }, 0) / reels.length;
}

// Moyenne du niveau de jeu (sur `surface`) des joueurs reels VALIDES du circuit -
// repli ultime quand aucune reference plus precise n'existe (Coupe Davis sans
// composition soumise, ou tournoi sans aucun inscrit reel). Plus aucun plancher ni
// minimum de joueurs reels (2026-09-11, demande explicite de l'utilisateur) : la
// moyenne colle strictement au niveau reel du circuit, meme avec un seul joueur
// reel valide. Le repli a 200 ci-dessous n'est PAS un plancher de calibration,
// juste un garde-fou anti-NaN pour un cas qui ne peut pas arriver en pratique (un
// circuit existe toujours avec au moins le joueur/la joueuse du coach fondateur).
function moyenneNiveauJeuReels(circuit, surface) {
    const type = circuit === 'ATP' ? 'joueur' : 'joueuse';
    const reels = db.prepare("SELECT * FROM players WHERE type = ? AND statut = 'valide'").all(type);
    const moy = moyenneNiveau(reels, surface);
    return moy === null ? 200 : moy;
}

// Moyenne de reference pour les bots d'UN tournoi precis : les joueurs reels
// REELLEMENT engages dans son tableau (est_reel = 1), sur la surface du tournoi.
// Repli sur la moyenne circuit si le tableau ne compte aucun inscrit reel.
// Demande explicite de l'utilisateur, 2026-09-10 (avant : toujours la moyenne
// circuit, ce qui gonflait les bots d'un tournoi snobe par les tops).
function moyenneNiveauReelsTournoi(tournoiId, circuit, surface) {
    const reels = db.prepare(`
        SELECT p.* FROM tournoi_joueurs tj
        JOIN players p ON p.id = tj.player_id
        WHERE tj.tournoi_id = ? AND tj.est_reel = 1
    `).all(tournoiId);
    const moy = moyenneNiveau(reels, surface);
    return moy === null ? moyenneNiveauJeuReels(circuit, surface) : moy;
}

// Moyenne de reference pour les bots d'UNE rencontre de Coupe Davis/BJK Cup
// precise : tous les joueurs REELS selectionnes dans les compositions des DEUX
// nations pour cette rencontre (coupe_composition, joueur_a/b/c/d + double_j1/j2,
// est_reel = 1), sur la surface de la rencontre - demande explicite de
// l'utilisateur, 2026-09-11. Repli sur la moyenne du circuit si aucun reel n'est
// selectionne des deux cotes (compositions pas encore soumises, ou 100 % rivaux).
function moyenneNiveauReelsCoupe(tieId, circuit, surface) {
    const compositions = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ?').all(tieId);
    const idsReels = new Set();
    compositions.forEach(function (c) {
        ['a', 'b', 'c', 'd'].forEach(function (lettre) {
            if (c['joueur_' + lettre + '_est_reel'] && c['joueur_' + lettre + '_id']) idsReels.add(c['joueur_' + lettre + '_id']);
        });
        [1, 2].forEach(function (n) {
            if (c['double_j' + n + '_est_reel'] && c['double_j' + n + '_id']) idsReels.add(c['double_j' + n + '_id']);
        });
    });
    if (idsReels.size === 0) return moyenneNiveauJeuReels(circuit, surface);
    const reels = Array.from(idsReels).map(function (id) { return db.prepare('SELECT * FROM players WHERE id = ?').get(id); }).filter(Boolean);
    const moy = moyenneNiveau(reels, surface);
    return moy === null ? moyenneNiveauJeuReels(circuit, surface) : moy;
}

// Un seul niveau de bot dans la bande, calibre sur les joueurs reels SELECTIONNES
// DANS CETTE RENCONTRE precise (Coupe Davis/BJK Cup : 1-2 rivaux par cote).
function niveauBotUnique(tie, surface) {
    const M = moyenneNiveauReelsCoupe(tie.id, tie.circuit, surface);
    return Math.round(M * (NIVEAU_BOT_BANDE_BAS + Math.random() * (NIVEAU_BOT_BANDE_HAUT - NIVEAU_BOT_BANDE_BAS)));
}

// Redistribue le niveau de TOUS les bots d'un tournoi dans la bande, en les
// rendant distincts autant que possible. Appelee a la fin de tirerAuSort.
function recalerNiveauxBotsTournoi(tournoiId, circuit) {
    const bots = db.prepare("SELECT id FROM tournoi_joueurs WHERE tournoi_id = ? AND est_reel = 0 AND nom != 'BYE'").all(tournoiId);
    if (bots.length === 0) return;
    const surface = db.prepare('SELECT surface FROM tournois WHERE id = ?').get(tournoiId).surface;
    const M = moyenneNiveauReelsTournoi(tournoiId, circuit, surface);
    const bas = Math.round(M * NIVEAU_BOT_BANDE_BAS);
    const haut = Math.round(M * NIVEAU_BOT_BANDE_HAUT);
    const largeur = Math.max(1, haut - bas);
    const utilises = new Set();
    const maj = db.prepare('UPDATE tournoi_joueurs SET niveau = ? WHERE id = ?');
    melanger(bots).forEach(function (b, i) {
        let v = bots.length > 1
            ? bas + Math.round((i / (bots.length - 1)) * largeur) + Math.round((Math.random() - 0.5) * Math.min(6, largeur / bots.length))
            : bas + Math.floor(Math.random() * (largeur + 1));
        v = Math.max(bas, Math.min(haut, v));
        if (utilises.has(v)) {
            for (let d = 1; d <= largeur; d++) {
                if (v - d >= bas && !utilises.has(v - d)) { v -= d; break; }
                if (v + d <= haut && !utilises.has(v + d)) { v += d; break; }
            }
        }
        utilises.add(v);
        maj.run(v, b.id);
    });
}

// Roster persistant de rivaux fictifs par coach et par circuit, utilise pour que
// les Classements (ATP/WTA Live/Race) aient de vrais rivaux qui cumulent des
// points d'un tournoi a l'autre, plutot que des lambdas jetables. Genere une
// seule fois (lazy-init) ; le niveau stocke ici ne sert plus qu'a la Coupe Davis
// avant recalage - voir recalerNiveauxBotsTournoi / niveauBotUnique.
const ROSTER_SIZE = 200;
const CATEGORIES_ROSTER = [250, 250, 250, 500, 500, 500, 1000, 1000, 1000, 'slam', 'slam'];

// Fourchette de niveau dediee au roster persistant, volontairement plus basse que
// NIVEAU_LAMBDA_PAR_CATEGORIE (qui reste inchangee, utilisee par les lambdas
// jetables de tous les tournois) : les rivaux persistants ne doivent jamais
// devenir une vraie menace pour un joueur reel developpe, ils servent seulement a
// completer les tableaux et alimenter les classements avant/independamment de la
// progression des joueurs reels.
const NIVEAU_ROSTER_PAR_CATEGORIE = {
    250: { min: 120, max: 190 },
    500: { min: 150, max: 220 },
    1000: { min: 180, max: 250 },
    slam: { min: 200, max: 270 }
};

function assurerRoster(circuit) {
    const existant = db.prepare('SELECT COUNT(*) AS n FROM classement_joueurs WHERE circuit = ?').get(circuit);
    if (existant.n > 0) return;

    const estFeminin = circuit === 'WTA';
    const insert = db.prepare('INSERT INTO classement_joueurs (circuit, nom, nationalite, niveau) VALUES (?, ?, ?, ?)');
    const nomsUtilises = new Set();

    for (let i = 0; i < ROSTER_SIZE; i++) {
        const categorie = CATEGORIES_ROSTER[Math.floor(Math.random() * CATEGORIES_ROSTER.length)];
        let rival;
        do {
            rival = genererJoueurLambda(categorie, estFeminin);
        } while (nomsUtilises.has(rival.nom));
        nomsUtilises.add(rival.nom);
        const fourchette = NIVEAU_ROSTER_PAR_CATEGORIE[categorie];
        const niveau = Math.round(fourchette.min + Math.random() * (fourchette.max - fourchette.min));
        insert.run(circuit, rival.nom, rival.nationalite, niveau);
    }
}

// Regle "18/16 meilleurs resultats" ATP/WTA (fidele aux vraies regles du tour,
// demande explicite de l'utilisateur, 2026-08-22) - le classement Live/Race
// n'est plus une simple somme de tous les points gagnes : seuls les N meilleurs
// resultats comptent : 18 pour l'ATP, 16 pour la WTA (+1 si qualifie·e aux
// Masters de fin de saison dans la fenetre, regle WTA uniquement).
const NB_RESULTATS_RETENUS = { ATP: 18, WTA: 16 };

// Masters 1000 obligatoires pour le Top 30 fixe - reprend les vraies
// designations du circuit. Monte-Carlo (ATP) en est exclu (seul M1000
// traditionnellement facultatif) ; cote WTA, seuls ces 4 WTA1000 sont
// obligatoires (les 6 autres restent facultatifs, comme un 500/250).
const M1000_OBLIGATOIRE_TOP30 = {
    ATP: ['atp-indian-wells', 'atp-miami', 'atp-madrid', 'atp-rome', 'atp-canada', 'atp-cincinnati', 'atp-shanghai', 'atp-paris'],
    WTA: ['wta-indian-wells', 'wta-miami', 'wta-madrid', 'wta-beijing']
};

function estTournoiObligatoireTop30(circuit, calendrierId, categorie) {
    return categorie === 'slam' || (M1000_OBLIGATOIRE_TOP30[circuit] || []).indexOf(calendrierId) !== -1;
}

// Points retenus (regle des N meilleurs resultats) pour TOUTES les entites
// (vrais joueurs + rivaux persistants) d'un circuit sur une fenetre donnee, en
// un minimum de requetes SQL (un balayage groupe plutot qu'une requete par
// entite). Retourne une Map cle ('joueur:ID'/'rival:ID') -> points retenus.
//
// Regle des tournois obligatoires (Grand Chelem, Masters 1000 designes) pour un
// vrai joueur classe dans le Top 30 fixe de la saison concernee (classement_top30) :
// PLUS d'inscription forcee (revient sur le choix du 2026-08-23, demande
// explicite de l'utilisateur, 2026-08-24) - le coach reste libre de ne pas
// inscrire son joueur. En revanche, chaque occurrence obligatoire, si elle est
// TERMINEE dans la fenetre, occupe TOUJOURS un des N resultats retenus : avec le
// resultat reellement obtenu s'il a participe, ou un ZERO force sinon - ce n'est
// donc PAS equivalent a "l'ignorer" (qui reviendrait juste a completer avec le
// meilleur resultat volontaire suivant). Seuls les resultats VOLONTAIRES
// (non-obligatoires, ou obligatoires d'une saison ou le joueur n'etait pas
// Top 30) se disputent les slots restants (N moins le nombre d'obligatoires deja
// comptes, jamais negatif). La fenetre (52 semaines, FENETRE_LIVE) chevauche
// quasi-systematiquement 2 saisons (LONGUEUR_SAISON=51) : le Top 30 et le
// calendrier obligatoire sont donc verifies saison par saison, pas globalement.
// semainePhoto (optionnel) : reproduit le classement tel qu'il etait photographie a la
// fin de cette semaine passee (recalcul retroactif de classement_historique) - un
// tournoi de 2 semaines qui y DEBUTAIT n'etait alors pas encore termine, il est exclu.
function pointsRetenusParEntiteCircuit(circuit, semaineMin, semaineActuelle, semainePhoto) {
    const ids2Semaines = semainePhoto === undefined ? null
        : new Set(CALENDRIER_TOURNOIS.filter(function (t) { return t.duree > 1; }).map(function (t) { return t.id; }));
    const pasEncoreFini = function (t) { return ids2Semaines !== null && t.semaine === semainePhoto && ids2Semaines.has(t.calendrier_id); };
    const tournois = db.prepare(`
        SELECT id, semaine, categorie, calendrier_id FROM tournois
        WHERE circuit = ? AND semaine > ? AND semaine <= ? AND statut = 'termine'
    `).all(circuit, semaineMin, semaineActuelle).filter(function (t) { return !pasEncoreFini(t); });
    const infoTournoi = new Map(tournois.map(function (t) { return [t.id, t]; }));

    const tournoisObligatoires = tournois
        .filter(function (t) { return estTournoiObligatoireTop30(circuit, t.calendrier_id, t.categorie); })
        .map(function (t) { return Object.assign({}, t, { saison: phaseAffichee(t.semaine).numeroSaison }); });

    const top30ParSaison = new Map();
    new Set(tournoisObligatoires.map(function (t) { return t.saison; })).forEach(function (saison) {
        const rows = db.prepare('SELECT cle FROM classement_top30 WHERE saison = ? AND circuit = ?').all(saison, circuit);
        top30ParSaison.set(saison, new Set(rows.map(function (r) { return r.cle; })));
    });

    const resultats = db.prepare(`
        SELECT tj.player_id, tj.rival_id, tj.points_gagnes, tj.tournoi_id
        FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
        WHERE t.circuit = ? AND t.semaine > ? AND t.semaine <= ? AND t.statut = 'termine'
          AND tj.points_gagnes IS NOT NULL
          AND ((tj.player_id IS NOT NULL AND tj.est_reel = 1) OR tj.rival_id IS NOT NULL)
    `).all(circuit, semaineMin, semaineActuelle).filter(function (r) { return infoTournoi.has(r.tournoi_id); });

    const parEntite = new Map();
    resultats.forEach(function (r) {
        const cle = r.player_id ? 'joueur:' + r.player_id : 'rival:' + r.rival_id;
        if (!parEntite.has(cle)) parEntite.set(cle, new Map());
        parEntite.get(cle).set(r.tournoi_id, r.points_gagnes);
    });

    // Toutes les entites concernees : celles qui ont au moins un resultat, PLUS
    // les joueurs Top 30 d'une saison presente dans la fenetre meme sans aucun
    // resultat du tout (leurs zeros obligatoires doivent quand meme compter).
    const cles = new Set(parEntite.keys());
    top30ParSaison.forEach(function (set) { set.forEach(function (cle) { if (cle.indexOf('joueur:') === 0) cles.add(cle); }); });

    const points = new Map();
    cles.forEach(function (cle) {
        const resultatsParTournoi = parEntite.get(cle) || new Map();

        const estJoueur = cle.indexOf('joueur:') === 0;
        const obligatoiresApplicables = estJoueur
            ? tournoisObligatoires.filter(function (t) { return (top30ParSaison.get(t.saison) || new Set()).has(cle); })
            : [];
        const idsObligatoires = new Set(obligatoiresApplicables.map(function (t) { return t.id; }));

        const valeursObligatoires = obligatoiresApplicables.map(function (t) { return resultatsParTournoi.get(t.id) || 0; });
        const valeursVolontaires = [];
        let qualifieFinalsWTA = false;
        resultatsParTournoi.forEach(function (pts, tournoiId) {
            if (idsObligatoires.has(tournoiId)) return;
            valeursVolontaires.push(pts);
            if (infoTournoi.get(tournoiId) && infoTournoi.get(tournoiId).categorie === 'finals') qualifieFinalsWTA = true;
        });

        let n = NB_RESULTATS_RETENUS[circuit];
        if (circuit === 'WTA' && qualifieFinalsWTA) n += 1;

        const slotsVolontairesRestants = Math.max(0, n - valeursObligatoires.length);
        const meilleursVolontaires = valeursVolontaires.sort(function (a, b) { return b - a; }).slice(0, slotsVolontairesRestants);

        const total = valeursObligatoires.reduce(function (s, x) { return s + x; }, 0) + meilleursVolontaires.reduce(function (s, x) { return s + x; }, 0);
        points.set(cle, total);
    });

    return points;
}

// Meme regle des N meilleurs resultats que pointsRetenusParEntiteCircuit, mais
// pour UNE seule entite sur UN circuit, en renvoyant l'ensemble des tournoi_id
// dont les points sont effectivement retenus (pour l'affichage "?" du detail :
// les autres sont grises/rouges). n = 18 ATP / 16 WTA (+1 WTA si qualifiee aux
// Finals dans la fenetre). Les tournois obligatoires du Top 30 occupent toujours
// un slot (meme non joues -> ils reduisent juste le nombre de slots volontaires).
function resultatsRetenusEntiteCircuit(circuit, cle, semaineMin, semaineActuelle) {
    const estJoueur = cle.indexOf('joueur:') === 0;
    const idEntite = cle.slice(estJoueur ? 7 : 6);

    const resultats = db.prepare(
        'SELECT tj.tournoi_id, tj.points_gagnes, t.categorie, t.calendrier_id, t.semaine ' +
        'FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id ' +
        'WHERE t.circuit = ? AND t.semaine > ? AND t.semaine <= ? AND t.statut = \'termine\' ' +
        '  AND tj.points_gagnes IS NOT NULL AND ' +
        (estJoueur ? '(tj.player_id = ? AND tj.est_reel = 1)' : 'tj.rival_id = ?')
    ).all(circuit, semaineMin, semaineActuelle, idEntite);

    let n = NB_RESULTATS_RETENUS[circuit] || 18;
    if (circuit === 'WTA' && resultats.some(function (r) { return r.categorie === 'finals'; })) n += 1;

    // Slots occupes par les obligatoires du Top 30 (GC + M1000 designes), joues ou non.
    let nbSlotsObligatoires = 0;
    const idsObligatoiresJoues = new Set();
    if (estJoueur) {
        const obligatoires = db.prepare(
            'SELECT id, semaine, categorie, calendrier_id FROM tournois ' +
            'WHERE circuit = ? AND semaine > ? AND semaine <= ? AND statut = \'termine\''
        ).all(circuit, semaineMin, semaineActuelle)
            .filter(function (t) { return estTournoiObligatoireTop30(circuit, t.calendrier_id, t.categorie); });
        const top30ParSaison = new Map();
        obligatoires.forEach(function (t) {
            const saison = phaseAffichee(t.semaine).numeroSaison;
            if (!top30ParSaison.has(saison)) {
                const rows = db.prepare('SELECT cle FROM classement_top30 WHERE saison = ? AND circuit = ?').all(saison, circuit);
                top30ParSaison.set(saison, new Set(rows.map(function (x) { return x.cle; })));
            }
            if (top30ParSaison.get(saison).has(cle)) {
                nbSlotsObligatoires += 1;
                idsObligatoiresJoues.add(t.id);
            }
        });
    }

    const retenus = new Set();
    resultats.forEach(function (r) { if (idsObligatoiresJoues.has(r.tournoi_id)) retenus.add(r.tournoi_id); });

    const volontaires = resultats
        .filter(function (r) { return !idsObligatoiresJoues.has(r.tournoi_id); })
        .sort(function (a, b) { return (b.points_gagnes || 0) - (a.points_gagnes || 0); });
    volontaires.slice(0, Math.max(0, n - nbSlotsObligatoires)).forEach(function (r) { retenus.add(r.tournoi_id); });

    return retenus;
}

// Classement PARTAGE (tous coachs confondus, pas un seul) pour un circuit et une
// fenetre de semaines donnes : rivaux persistants + TOUS les joueurs reels valides
// de ce circuit. Utilise pour la qualification aux Masters de fin de saison (Top 8
// Race), pour l'annuaire (Top Live par nation), et pour les onglets ATP/WTA
// Live/Race de classements.html (2026-08-16 - avant cette date, ces onglets
// passaient par une fonction separee qui ne montrait que les rivaux + le joueur de
// l'appelant, jamais les vrais joueurs des AUTRES coachs meme s'ils avaient deja
// marque des points).
// Les points d'un tournoi encore en cours (statut != 'termine') ne comptent pas
// encore dans le classement, meme si certains joueurs sont deja elimines - ils ne
// sont credites qu'une fois le tournoi entierement termine.
// Cache memoire a TTL court pour les calculs lourds recalcules a l'identique sur
// beaucoup de requetes (classement Live/Race complet d'un circuit, records du
// circuit pour les badges) : ces resultats ne changent qu'a la simulation d'un
// tour ou a l'avancee de semaine. Vide explicitement a ces deux moments
// (invaliderCachesLourds), le TTL n'est qu'un filet de securite. Introduit le
// 2026-09-04 : les fiches joueur recalculaient a chaque ouverture le classement
// complet du circuit + un balayage des ~200 rivaux pour les records de badges.
const _memoLourd = new Map();
function memoLourd(cle, ttlMs, fn) {
    const hit = _memoLourd.get(cle);
    if (hit && hit.exp > Date.now()) return hit.val;
    const val = fn();
    _memoLourd.set(cle, { val: val, exp: Date.now() + ttlMs });
    return val;
}
function invaliderCachesLourds() {
    _memoLourd.clear();
    // un tour ou une semaine vient d'etre joue : on regarde (un peu plus tard, une
    // seule fois meme si plusieurs tournois avancent) si un record a change de main
    clearTimeout(invaliderCachesLourds.suivi);
    invaliderCachesLourds.suivi = setTimeout(function () {
        try { suivreRecords(); } catch (e) { console.error('[records_suivi]', e.message); }
    }, 3000);
}

function calculerClassementGlobal(circuit, semaineMin, semaineActuelle, semainePhoto) {
    const pointsRetenus = pointsRetenusParEntiteCircuit(circuit, semaineMin, semaineActuelle, semainePhoto);

    const rivaux = db.prepare('SELECT id, nom, nationalite, niveau FROM classement_joueurs WHERE circuit = ?').all(circuit);
    const liste = rivaux.map(function (r) {
        const cle = 'rival:' + r.id;
        return { cle, nom: r.nom, nationalite: r.nationalite, drapeau: drapeau(r.nationalite), points: pointsRetenus.get(cle) || 0, niveau: r.niveau, playerId: null, rivalId: r.id, userId: null };
    });

    const type = circuit === 'ATP' ? 'joueur' : 'joueuse';
    const joueursReels = db.prepare("SELECT * FROM players WHERE type = ? AND statut = 'valide'").all(type);
    joueursReels.forEach(function (p) {
        const cle = 'joueur:' + p.id;
        liste.push({
            cle,
            nom: p.prenom + ' ' + p.nom,
            prenom: p.prenom,
            nomFamille: p.nom,
            nationalite: p.nationalite,
            drapeau: drapeau(p.nationalite),
            points: pointsRetenus.get(cle) || 0,
            niveau: p.niveau,
            playerId: p.id,
            rivalId: null,
            userId: p.user_id,
            photoAvatar: p.photo_avatar || null
        });
    });

    liste.sort(function (a, b) { return b.points - a.points; });
    return liste;
}

// Classements ATP/WTA Live/Race "facon site officiel" (classements.html, demande
// utilisateur 2026-10-11) : ajoute a chaque ligne l'evolution par rapport a la
// semaine precedente (places gagnees/perdues + points gagnes/perdus) et le nombre
// de tournois joues dans la fenetre. "Semaine precedente" = meme classement
// recalcule avec une fenetre qui s'arrete une semaine plus tot (fonctionne aussi
// pour la Race, qui n'a pas d'historique stocke). Rangs compares en "rang
// olympique" (ex aequo = meme rang) pour ne pas inventer de mouvements entre
// joueurs a egalite de points (nombreux a 0).
function enrichirClassementEvolution(circuit, liste, semaineMin, semaineMinPrecedente, semaineActuelle, estLive) {
    const rangOlympique = function (l) {
        const rangs = new Map();
        l.forEach(function (e, i) {
            const rang = (i > 0 && e.points === l[i - 1].points) ? rangs.get(l[i - 1].cle) : i + 1;
            rangs.set(e.cle, rang);
        });
        return rangs;
    };
    // semainePhoto = semaine precedente (2026-12-19) : un tournoi de 2 semaines est date de sa
    // semaine de DEBUT ; sans cela, Wimbledon termine cette semaine comptait deja dans le
    // classement 'precedent', qui etait identique a l'actuel -> aucune fleche apres un GC/M1000 96.
    const precedent = calculerClassementGlobal(circuit, semaineMinPrecedente, semaineActuelle - 1, semaineActuelle - 1);
    const pointsPrec = new Map(precedent.map(function (e) { return [e.cle, e.points]; }));
    const rangsPrec = rangOlympique(precedent);
    const rangsActuels = rangOlympique(liste);

    const nbTournois = new Map();
    db.prepare(`
        SELECT tj.player_id, tj.rival_id, COUNT(DISTINCT tj.tournoi_id) AS n
        FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
        WHERE t.circuit = ? AND t.semaine > ? AND t.semaine <= ? AND t.statut = 'termine'
          AND tj.points_gagnes IS NOT NULL
          AND ((tj.player_id IS NOT NULL AND tj.est_reel = 1) OR tj.rival_id IS NOT NULL)
        GROUP BY tj.player_id, tj.rival_id
    `).all(circuit, semaineMin, semaineActuelle).forEach(function (r) {
        nbTournois.set(r.player_id ? 'joueur:' + r.player_id : 'rival:' + r.rival_id, r.n);
    });

    const cleDe = function (r) { return r.player_id ? 'joueur:' + r.player_id : 'rival:' + r.rival_id; };
    const dureeDe = function (calendrierId) {
        const entree = CALENDRIER_TOURNOIS.find(function (x) { return x.id === calendrierId; });
        return entree ? entree.duree : 1;
    };

    // Points a defendre (Live uniquement) : points des tournois qui sortiront de la
    // fenetre glissante de 52 semaines au cours des 3 prochaines avancees de semaine
    // (semaines semaineMin+1 a semaineMin+3). Somme brute des points obtenus, sans
    // tenir compte de la regle des N meilleurs resultats.
    const aDefendre = new Map();
    if (estLive) {
        db.prepare(`
            SELECT tj.player_id, tj.rival_id, SUM(tj.points_gagnes) AS pts
            FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
            WHERE t.circuit = ? AND t.statut = 'termine' AND t.semaine > ? AND t.semaine <= ?
              AND tj.points_gagnes > 0
              AND ((tj.player_id IS NOT NULL AND tj.est_reel = 1) OR tj.rival_id IS NOT NULL)
            GROUP BY tj.player_id, tj.rival_id
        `).all(circuit, semaineMin, semaineMin + 3).forEach(function (r) { aDefendre.set(cleDe(r), r.pts); });
    }

    // Tournoi en cours : tournoi qui couvre la semaine actuelle (1 ou 2 semaines),
    // deja tire, ou le joueur est encore en lice.
    const enCours = new Map();
    db.prepare(`
        SELECT tj.player_id, tj.rival_id, t.nom, t.semaine, t.calendrier_id
        FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
        WHERE t.circuit = ? AND t.statut = 'a_venir' AND t.semaine BETWEEN ? AND ?
          AND tj.tour_elimine IS NULL AND tj.nom != 'BYE'
          AND ((tj.player_id IS NOT NULL AND tj.est_reel = 1) OR tj.rival_id IS NOT NULL)
    `).all(circuit, semaineActuelle - 1, semaineActuelle).forEach(function (r) {
        if (r.semaine + dureeDe(r.calendrier_id) - 1 >= semaineActuelle) enCours.set(cleDe(r), r.nom);
    });

    // Prochain tournoi : tournoi qui commence la semaine prochaine (tableau deja tire
    // a S-1, ou encore en liste d'attente pour un joueur reel).
    const prochain = new Map();
    db.prepare(`
        SELECT tj.player_id, tj.rival_id, t.nom
        FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
        WHERE t.circuit = ? AND t.semaine = ? AND tj.nom != 'BYE'
          AND ((tj.player_id IS NOT NULL AND tj.est_reel = 1) OR tj.rival_id IS NOT NULL)
    `).all(circuit, semaineActuelle + 1).forEach(function (r) { prochain.set(cleDe(r), r.nom); });
    db.prepare('SELECT player_id, calendrier_id FROM tournoi_liste_attente WHERE semaine = ?').all(semaineActuelle + 1).forEach(function (r) {
        const entree = CALENDRIER_TOURNOIS.find(function (x) { return x.id === r.calendrier_id; });
        if (entree && entree.circuit === circuit && !prochain.has('joueur:' + r.player_id)) prochain.set('joueur:' + r.player_id, entree.nom);
    });

    return liste.map(function (e) {
        const avant = pointsPrec.has(e.cle) ? pointsPrec.get(e.cle) : 0;
        // Evolution de place : seulement si le joueur a des points maintenant ET
        // avant (sinon "nouveau" ou toujours a 0 : pas de fleche).
        const evolution = (e.points > 0 && avant > 0) ? rangsPrec.get(e.cle) - rangsActuels.get(e.cle) : null;
        return Object.assign({}, e, {
            evolutionRang: evolution,
            nouveauClasse: e.points > 0 && avant === 0,
            evolutionPoints: e.points - avant,
            nbTournois: nbTournois.get(e.cle) || 0,
            pointsADefendre: estLive ? (aDefendre.get(e.cle) || 0) : null,
            tournoiEnCours: enCours.get(e.cle) || null,
            prochainTournoi: prochain.get(e.cle) || null
        });
    });
}

// classementGlobal + le flag estMoi calcule du point de vue de l'appelant (mise en
// surbrillance de sa propre ligne) - c'est cette version qui alimente les onglets
// ATP/WTA Live/Race de classements.html.
function classementPartage(circuit, semaineMin, semaineActuelle, monUserId) {
    return calculerClassementGlobal(circuit, semaineMin, semaineActuelle).map(function (c) {
        const estMoi = c.userId !== null && Number(c.userId) === Number(monUserId);
        // Niveau confidentiel : jamais affiche par aucune page (classements.html ne le
        // lit meme pas), mais restait visible en clair dans la reponse pour TOUS les
        // joueurs/rivaux, meme cote d'un autre coach - efface ici pour tout le monde
        // sauf mon propre joueur, meme regle que la fiche de tournoi et la fiche
        // adversaire. Corrige a la demande de l'utilisateur, 2026-09-27.
        return Object.assign({}, c, { estMoi, niveau: estMoi ? c.niveau : undefined });
    });
}

// Rang Live (fenetre glissante de 52 semaines) de chaque participant d'un circuit,
// sous forme de Map cle -> rang (1-based), pour afficher le classement dans le
// tableau d'un tournoi sans recalculer une requete par participant. Aussi utilise
// pour afficher le "Classement" actuel sur une fiche adversaire (reel ou rival).
function calculerRangsLiveGlobal(circuit) {
    return memoLourd('rangsLive:' + circuit, 30000, function () {
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const liste = calculerClassementGlobal(circuit, etat.semaine_actuelle - FENETRE_LIVE, etat.semaine_actuelle);
        const rangs = new Map();
        liste.forEach(function (j, i) { rangs.set(j.cle, i + 1); });
        return rangs;
    });
}

// Meme principe que calculerRangsLiveGlobal, fenetre Race (depuis le debut de la
// saison en cours) au lieu de la fenetre Live glissante - reutilise la meme
// formule de debut de saison que /api/classement/:userId.
function calculerRangsRaceGlobal(circuit) {
    return memoLourd('rangsRace:' + circuit, 30000, function () {
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;
        const positionSaisonBrute = ((semaineActuelle - 1) % LONGUEUR_SAISON) + 1;
        const debutSaison = semaineActuelle - positionSaisonBrute + 2;
        const liste = calculerClassementGlobal(circuit, debutSaison, semaineActuelle);
        const rangs = new Map();
        liste.forEach(function (j, i) { rangs.set(j.cle, i + 1); });
        return rangs;
    });
}

// Meilleur classement Live jamais atteint par un participant (rival ou joueur reel)
// + le nombre de semaines passees a ce rang exact, d'apres classement_historique
// (alimente semaine par semaine dans executerAvancementSemaine, pas d'historique
// retroactif). Retourne null si ce cle n'a encore aucune semaine enregistree.
function meilleurClassement(circuit, cle) {
    const meilleur = db.prepare('SELECT MIN(rang) AS rang FROM classement_historique WHERE cle = ? AND circuit = ?').get(cle, circuit);
    if (!meilleur.rang) return null;
    const nb = db.prepare('SELECT COUNT(*) AS n FROM classement_historique WHERE cle = ? AND circuit = ? AND rang = ?').get(cle, circuit, meilleur.rang);
    return { rang: meilleur.rang, semaines: nb.n };
}

// Classement Live d'un participant (rival ou joueur reel) A UNE SEMAINE PRECISE
// (contrairement a meilleurClassement, qui cherche le meilleur de toute la
// carriere) - utilise pour afficher "le classement de l'adversaire au moment du
// match". Retourne null si `cle` est absent (adversaire lambda, jamais classe) ou
// si cette semaine precise n'a pas encore ete photographiee dans classement_historique.
function classementALaSemaine(circuit, cle, semaine) {
    if (!cle) return null;
    const row = db.prepare('SELECT rang FROM classement_historique WHERE cle = ? AND circuit = ? AND semaine = ?').get(cle, circuit, semaine);
    return row ? row.rang : null;
}

// Un tournoi nouvellement cree est toujours un pool 100% lambda/rivaux (plus jamais
// seede avec un joueur reel a la creation) : dans le modele global, TOUTE inscription
// reelle passe uniformement par le mecanisme "voler un slot lambda" de
// inscrireJoueurAuTournoi, qu'il s'agisse du 1er coach a s'inscrire ou du 50e.
// SEULE EXCEPTION : les Masters de fin de saison (categorie 'finals'), qui court-
// circuitent cette fonction au profit de genererEntrantsFinals (qualification
// automatique, pas d'inscription volontaire) - voir creerTournoi.
// Plus aucun bot dans un tableau (demande explicite de l'utilisateur, 2026-08-19) :
// le roster de rivaux persistants (200 par circuit) suffit largement a remplir
// n'importe quel tableau. Les rivaux retenus sont les mieux classes au Live (pas
// juste le meilleur niveau brut) - coherent avec le tri des tetes de serie dans
// tirerAuSort, qui utilise le meme classement.
// Repartition des rivaux entre les tournois d'une meme semaine (par circuit) :
// draft "en serpentin" plutot que "le plus gros tournoi rafle les mieux classes".
// Le rival le mieux classe Live va au 1er tournoi, le 2e au 2e tournoi... et on
// reboucle sur le 1er quand on a fait le tour (en sautant les tournois pleins) -
// chaque tournoi de la semaine recoit ainsi un echantillon reparti sur toute la
// hierarchie du roster, pas une tranche contigue. `entrees` doit deja etre triee
// par taille_tableau decroissante (le tournoi le plus prestigieux = "tournoi 1",
// recoit le mieux classe). Demande explicite de l'utilisateur, 2026-09-10.
// Retourne Map<entree.id, classement_joueurs[]>.
function repartirRivauxSemaine(entrees, semaine, utilises) {
    const parEntree = new Map();
    const parCircuit = new Map();
    entrees.forEach(function (e) {
        if (e.categorie === 'finals') return; // qualification auto, pas de draft de rivaux
        if (!parCircuit.has(e.circuit)) parCircuit.set(e.circuit, []);
        parCircuit.get(e.circuit).push(e);
    });

    parCircuit.forEach(function (entreesCircuit, circuit) {
        // Rivaux deja engages cette semaine-la dans un autre tournoi du meme circuit
        // (source de verite = base, meme filet que genererEntrants).
        db.prepare(`
            SELECT DISTINCT tj.rival_id FROM tournoi_joueurs tj
            JOIN tournois t ON t.id = tj.tournoi_id
            WHERE t.semaine = ? AND t.circuit = ? AND tj.rival_id IS NOT NULL
        `).all(semaine, circuit).forEach(function (r) { utilises.add(r.rival_id); });

        assurerRoster(circuit);
        const rangs = calculerRangsLiveGlobal(circuit);
        const classes = db.prepare('SELECT * FROM classement_joueurs WHERE circuit = ?').all(circuit)
            .filter(function (r) { return !utilises.has(r.id); })
            .sort(function (a, b) { return (rangs.get('rival:' + a.id) || Infinity) - (rangs.get('rival:' + b.id) || Infinity); });

        const n = entreesCircuit.length;
        const besoins = entreesCircuit.map(function (e) { return e.taille_tableau; });
        const listes = entreesCircuit.map(function () { return []; });
        let ti = 0;
        for (let i = 0; i < classes.length; i++) {
            if (besoins.every(function (b) { return b === 0; })) break;
            let garde = 0;
            while (besoins[ti] === 0 && garde < n) { ti = (ti + 1) % n; garde += 1; }
            if (besoins[ti] === 0) break;
            listes[ti].push(classes[i]);
            besoins[ti] -= 1;
            ti = (ti + 1) % n;
        }
        entreesCircuit.forEach(function (e, idx) { parEntree.set(e.id, listes[idx]); });
    });

    return parEntree;
}

function genererEntrants(entreeCalendrier, semaine, rivauxUtilises, rivauxAssignes) {
    const tailleReelle = entreeCalendrier.taille_tableau;
    const utilises = rivauxUtilises || new Set();

    // Filet de securite contre un rival deja engage cette semaine-la dans un AUTRE
    // tournoi du meme circuit : rivauxUtilises ne survit jamais au-dela d'un seul
    // appel de executerAvancementSemaine, donc si 2 tournois de la meme semaine
    // sont crees lors d'appels separes (ex. l'un via l'ouverture S-5, l'autre via
    // le filet de securite d'un appel ulterieur), rien ne les empechait de piocher
    // le meme rival - source de verite = la base plutot que ce Set en memoire (bug
    // trouve en prod : meme rival a la fois a Brisbane et Hong Kong Open, tous
    // deux ATP S1).
    db.prepare(`
        SELECT DISTINCT tj.rival_id
        FROM tournoi_joueurs tj
        JOIN tournois t ON t.id = tj.tournoi_id
        WHERE t.semaine = ? AND t.circuit = ? AND tj.rival_id IS NOT NULL
    `).all(semaine, entreeCalendrier.circuit).forEach(function (r) { utilises.add(r.rival_id); });

    const entrants = [];

    assurerRoster(entreeCalendrier.circuit);

    let disponibles;
    if (Array.isArray(rivauxAssignes)) {
        // Draft pre-calcule par repartirRivauxSemaine : on respecte l'affectation,
        // en re-filtrant juste les rivaux engages ailleurs entre-temps (securite).
        disponibles = rivauxAssignes.filter(function (r) { return !utilises.has(r.id); }).slice(0, tailleReelle);
    } else {
        const rangs = calculerRangsLiveGlobal(entreeCalendrier.circuit);
        const roster = db.prepare('SELECT * FROM classement_joueurs WHERE circuit = ?').all(entreeCalendrier.circuit);
        disponibles = roster
            .filter(function (r) { return !utilises.has(r.id); })
            .sort(function (a, b) { return (rangs.get('rival:' + a.id) || Infinity) - (rangs.get('rival:' + b.id) || Infinity); })
            .slice(0, tailleReelle);
    }

    disponibles.forEach(function (r) {
        utilises.add(r.id);
        entrants.push({ nom: r.nom, nationalite: r.nationalite, niveau: r.niveau, est_reel: 0, player_id: null, rival_id: r.id });
    });

    // Filet de securite si le roster deduplique (tournois paralleles de la meme
    // semaine) venait vraiment a manquer - ne devrait jamais arriver avec 200
    // rivaux par circuit, mais un lambda exceptionnel vaut mieux qu'un tableau
    // incomplet qui plante.
    const estFeminin = entreeCalendrier.circuit === 'WTA';
    while (entrants.length < tailleReelle) {
        const lambda = genererJoueurLambda(entreeCalendrier.categorie, estFeminin);
        entrants.push({ nom: lambda.nom, nationalite: lambda.nationalite, niveau: lambda.niveau, est_reel: 0, player_id: null, rival_id: null });
    }

    return entrants;
}

// Entrants des Masters de fin de saison : les 8 (taille_tableau) premiers du
// classement Race du circuit, tous coachs confondus, calcules au moment du tirage
// (S-1, cf. l'exception 'finals' dans l'ouverture des inscriptions ci-dessus) - donc
// juste apres le dernier tournoi de la saison reguliere du circuit (Stockholm cote
// ATP, Hong Kong cote WTA), avec une semaine de battement avant le debut des Finals
// pour choisir les styles. Melange naturellement rivaux persistants et joueurs reels
// selon leurs points.
function genererEntrantsFinals(entreeCalendrier, semaine) {
    assurerRoster(entreeCalendrier.circuit);

    const positionSaisonBrute = ((semaine - 1) % LONGUEUR_SAISON) + 1;
    const debutSaison = semaine - positionSaisonBrute + 2;

    const classement = calculerClassementGlobal(entreeCalendrier.circuit, debutSaison, semaine);
    return classement.slice(0, entreeCalendrier.taille_tableau).map(function (c) {
        return {
            nom: c.nom, nationalite: c.nationalite, niveau: c.niveau,
            est_reel: !!c.playerId, player_id: c.playerId || null, rival_id: c.rivalId || null
        };
    });
}

// Ordre canonique de tetes de serie pour un tableau de n places (n = puissance de
// 2) : position -> numero de tete de serie, construit recursivement pour que le
// seed 1 et le seed 2 soient toujours sur des moities opposees, 3-4 dans les deux
// quarts restants, etc. (convention standard des tableaux de tennis).
function ordreSeeds(n) {
    if (n === 1) return [1];
    const precedent = ordreSeeds(n / 2);
    const resultat = [];
    precedent.forEach(function (s) {
        resultat.push(s);
        resultat.push(n + 1 - s);
    });
    return resultat;
}

// ordreSeeds() brut place le seed 2 en tete de la seconde moitie (position n/2),
// pas a la toute derniere position (n-1) comme l'exige la convention reelle du
// tennis - un simple deplacement ponctuel de la seule TDS 2 (essaye avant,
// corrige ici) cassait le rangement des autres etages en la faisant atterrir
// dans la zone d'un autre seed (bug signale par l'utilisateur, 2026-08-20 : TDS
// 2 et 4 pouvaient se rencontrer des les 1/4). La bonne correction est
// d'inverser l'ORDRE COMPLET de la seconde moitie (pas juste un seed) : ca
// deplace bien le seed 2 en derniere position tout en preservant la separation
// en quarts/huitiemes/etc. de tous les autres etages a l'interieur de cette
// moitie, puisque l'inversion est un simple miroir qui ne fait jamais
// chevaucher deux zones.
function ordreSeedsReel(n) {
    if (n === 1) return [1];
    const brut = ordreSeeds(n);
    const milieu = n / 2;
    return brut.slice(0, milieu).concat(brut.slice(milieu).reverse());
}

// Etages de tirage au sort des tetes de serie, convention reelle du tennis :
// TDS 1 seule, TDS 2 seule, 3-4 ensemble, 5-8 ensemble, 9-16, 17-32, 33-64...
// A l'interieur d'un etage, le tirage decide QUELLE tete de serie va dans QUELLE
// zone du tableau parmi celles reservees a cet etage (ex : la TDS 3 a autant de
// chances de tomber dans la moitie de la TDS 1 que dans celle de la TDS 2 - ce
// n'est jamais automatiquement l'une ou l'autre).
function etagesSeeds(nbTetes) {
    const bornes = [1, 2, 4, 8, 16, 32, 64, 128];
    const etages = [];
    for (let i = 0; i < bornes.length; i++) {
        const debut = i === 0 ? 1 : bornes[i - 1] + 1;
        if (debut > nbTetes) break;
        etages.push([debut, Math.min(bornes[i], nbTetes)]);
    }
    return etages;
}

// Tirage au sort : fige les tetes de serie et les positions dans le tableau (avec
// exemptions/byes pour les tailles non-puissance-de-2) a partir des entrants deja
// connus (crees a l'ouverture des inscriptions, S-5). Appele a S-1.
function tirerAuSort(tournoiId, entreeCalendrier) {
    const tailleReelle = entreeCalendrier.taille_tableau;
    let taillePuissance2 = 1;
    while (taillePuissance2 < tailleReelle) taillePuissance2 *= 2;
    const nbByes = taillePuissance2 - tailleReelle;

    // Tetes de serie basees sur le classement Live (pas le "niveau" brut, qui reste
    // la force de jeu utilisee pour la simulation des matchs mais dont l'echelle
    // differe entre rivaux et vrais joueurs) : le mieux classe herite de la tete de
    // serie la plus favorable, rival ou vrai joueur, sans distinction (demande
    // explicite de l'utilisateur, 2026-08-19).
    const rangsSeed = calculerRangsLiveGlobal(entreeCalendrier.circuit);
    function rangDeEntrant(e) {
        if (e.rival_id) return rangsSeed.get('rival:' + e.rival_id) || Infinity;
        if (e.est_reel) return rangsSeed.get('joueur:' + e.player_id) || Infinity;
        return Infinity;
    }
    const entrants = db.prepare('SELECT * FROM tournoi_joueurs WHERE tournoi_id = ?').all(tournoiId);
    const parRangAsc = entrants.slice().sort(function (a, b) { return rangDeEntrant(a) - rangDeEntrant(b); });
    const nbTetes = Math.min(entrants.length, Math.max(1, Math.floor(taillePuissance2 / 4)));

    const majTeteDeSerie = db.prepare('UPDATE tournoi_joueurs SET tete_de_serie = ? WHERE id = ?');
    // classement de chacun au moment du tirage, fige : c'est lui que le tableau affiche (2026-12-29)
    const majRangTirage = db.prepare('UPDATE tournoi_joueurs SET rang_tirage = ? WHERE id = ?');
    entrants.forEach(function (e) { const r = rangDeEntrant(e); majRangTirage.run(Number.isFinite(r) ? r : null, e.id); });
    parRangAsc.forEach(function (e, i) {
        e.tete_de_serie = i < nbTetes ? i + 1 : null;
        majTeteDeSerie.run(e.tete_de_serie, e.id);
    });

    // Zones canoniques reservees a chaque numero de tete de serie (garantit que le
    // seed 1 et le seed 2 restent sur des moities opposees, 3-4 dans les deux
    // quarts restants, etc. - la convention standard des tableaux de tennis).
    const positionDeSeed = {};
    ordreSeedsReel(taillePuissance2).forEach(function (seed, position) { positionDeSeed[seed] = position; });

    // Tirage au sort proprement dit : a l'interieur d'un etage (3-4, 5-8, 9-16...),
    // les zones canoniques de l'etage sont melangees avant d'y affecter les tetes
    // de serie dans l'ordre du classement - la TDS 3 peut donc atterrir dans la
    // zone canonique du 3 ou celle du 4, au hasard, jamais toujours la meme.
    const slots = new Array(taillePuissance2).fill(undefined);
    const positionParIndexSeed = {};
    etagesSeeds(nbTetes).forEach(function (etage) {
        const indices = [];
        for (let i = etage[0] - 1; i <= etage[1] - 1; i++) indices.push(i);
        const positionsMelangees = melanger(indices.map(function (i) { return positionDeSeed[i + 1]; }));
        indices.forEach(function (i, k) {
            slots[positionsMelangees[k]] = parRangAsc[i];
            positionParIndexSeed[i] = positionsMelangees[k];
        });
    });

    // Exemptions (byes) donnees en priorite aux meilleures tetes de serie, placees
    // dans la case adverse du round 1 de leur beneficiaire (comme en vrai : un
    // joueur exempte n'a simplement personne en face au 1er tour).
    for (let i = 0; i < nbByes; i++) {
        const positionSeed = positionParIndexSeed[i];
        const positionAdverse = positionSeed % 2 === 0 ? positionSeed + 1 : positionSeed - 1;
        slots[positionAdverse] = 'BYE';
    }

    const nonSeedes = melanger(parRangAsc.slice(nbTetes));
    let curseur = 0;
    for (let i = 0; i < slots.length; i++) {
        if (slots[i] === undefined) {
            slots[i] = nonSeedes[curseur];
            curseur++;
        }
    }

    const majPosition = db.prepare('UPDATE tournoi_joueurs SET position_tableau = ? WHERE id = ?');
    const insertBye = db.prepare(`
        INSERT INTO tournoi_joueurs (tournoi_id, nom, nationalite, niveau, est_reel, player_id, position_tableau, tete_de_serie)
        VALUES (?, 'BYE', NULL, -1, 0, NULL, ?, NULL)
    `);

    slots.forEach(function (e, index) {
        if (e === 'BYE') {
            insertBye.run(tournoiId, index);
        } else {
            majPosition.run(index, e.id);
        }
    });

    // Niveau des bots (rivaux + lambdas) recale sur la moyenne des joueurs reels
    // du circuit, une fois le tableau fige - cf. recalerNiveauxBotsTournoi.
    recalerNiveauxBotsTournoi(tournoiId, entreeCalendrier.circuit);

    db.prepare("UPDATE tournois SET statut = 'a_venir' WHERE id = ?").run(tournoiId);

    // Le tableau est fige : la liste d'attente n'a plus lieu d'etre (les confirmes
    // sont deja des lignes tournoi_joueurs permanentes, les non-retenus n'auront
    // jamais de slot pour cette edition precise).
    const semaineDuTournoi = db.prepare('SELECT semaine FROM tournois WHERE id = ?').get(tournoiId).semaine;
    db.prepare('DELETE FROM tournoi_liste_attente WHERE calendrier_id = ? AND semaine = ?').run(entreeCalendrier.id, semaineDuTournoi);
}

// Style de jeu en cours pour un joueur reel a l'interieur d'un tournoi. Le coach
// choisit un style PAR TOUR DU TABLEAU (style_choisi[i] = style du tour i, cf.
// calculerLabelsTours / joueur.html), y compris le 1er tour quand il en est exempte.
// En elimination directe, l'appelant fournit donc tourIndex (tournoi.tour_actuel) et
// c'est lui qui fait foi. Bug corrige le 2026-11-19 (signale par l'utilisateur) :
// l'index etait le NOMBRE DE MATCHS deja joues, or un bye (tete de serie exemptee)
// ne cree aucun match -> tous ses styles etaient decales d'un tour (au 2e tour il
// jouait le style prevu pour le 1er, etc.). Repli sur le nombre de matchs joues
// seulement sans tourIndex (phase de poules des Masters, qui n'a jamais de bye).
function styleDuTourCourant(tournoiId, player, entrant, tourIndex) {
    const index = Number.isInteger(tourIndex)
        ? tourIndex
        : db.prepare('SELECT COUNT(*) AS n FROM matchs WHERE tournoi_id = ? AND player_id = ?').get(tournoiId, player.id).n;
    let stylesChoisis = [];
    try { stylesChoisis = JSON.parse(entrant.style_choisi || '[]'); } catch (e) { stylesChoisis = []; }
    return stylesChoisis[index] || 'aucun';
}

// Perte du mental courant a l'issue d'un match, selon la categorie du tournoi et le
// tour atteint (bareme exact du PDF - 1000 et finals partagent le meme bareme).
const PERTE_MENTAL_COURANT = {
    slam: { premiers: 1.5, quarts: 2.5, demies: 4, finale: 6 },
    1000: { premiers: 1, quarts: 1.5, demies: 2, finale: 3 },
    finals: { premiers: 1, quarts: 1.5, demies: 2, finale: 3 },
    500: { premiers: 0.5, quarts: 1, demies: 1.5, finale: 2 },
    250: { premiers: 0.5, quarts: 1, demies: 1, finale: 1.5 }
};

function perteMentalCourant(categorie, label) {
    const bareme = PERTE_MENTAL_COURANT[categorie] || PERTE_MENTAL_COURANT[250];
    if (label === 'Finale') return bareme.finale;
    if (label === '1/2 finale' || label === 'Demi-finale') return bareme.demies;
    if (label === '1/4 finale') return bareme.quarts;
    return bareme.premiers;
}

// Consequences post-match sur un joueur reel (forme/usure/mental/automatisme/
// condition) selon SON PROPRE style. Taux de perte de forme (Prudence 0.08 / En
// Avant 0.12 / defaut 0.10), de gain de mental max (Mental d'acier 0.15 / defaut
// 0.1) et de gain d'automatisme (Reperage 6 / defaut 3) cf. tournoi_joueurs.style_choisi.
// styleAdversaire (optionnel) : le style joue par l'adversaire ce match-la - s'il
// vaut "marathonien", la perte de forme de CE joueur est majoree de 50 % (le
// marathonien fait courir son adversaire pour le fatiguer, regle PDF).
// moitie (optionnel, utilise par simulerRubberDouble en Coupe Davis/Fed Cup,
// demande explicite de l'utilisateur, 2026-08-26) : divise par 2 la perte de
// forme, la perte de mental courant et le gain de mental max - PAS l'usure, qui
// reste +1 dans tous les cas. Arrondi a 2 decimales au lieu d'1 dans ce cas (une
// valeur normalement a 1 decimale, une fois divisee par 2, peut tomber sur 2 -
// ex. 12,094 -> 12,10 plutot que 12,1 ou 12,0).
function appliquerEtatPostMatch(player, surface, style, totalJeux, pointsImportants, categorie, label, conditionFinale, moitie, styleAdversaire, nbAlertes) {
    const facteur = moitie ? 0.5 : 1;
    const decimales = moitie ? 100 : 10;
    // Style adverse "Marathonien" : l'adversaire fait courir ce joueur pour le
    // fatiguer -> sa perte de forme par jeu est accrue de 50 % (regle PDF).
    const facteurMarathonienAdverse = styleAdversaire === 'marathonien' ? 1.5 : 1;
    const tauxPerteForme = (style === 'prudence' ? 0.08 : (style === 'en_avant' ? 0.12 : 0.10)) * facteur * facteurMarathonienAdverse;
    const tauxGainMentalMax = (style === 'mental_acier' ? 0.15 : 0.1) * facteur;
    const gainAutomatisme = style === 'reperage' ? 6 : 3;
    const nouvelleForme = Math.max(0, player.forme - totalJeux * tauxPerteForme);
    const nouvelleUsure = player.usure + 1;
    const nouveauMentalMax = Math.round((player.mental_max + pointsImportants * tauxGainMentalMax) * decimales) / decimales;
    const nouveauMentalCourant = Math.max(0, Math.round((player.mental_courant - perteMentalCourant(categorie, label) * facteur) * decimales) / decimales);
    const cleAutomatisme = 'surface_' + surface + '_automatismes';
    const nouvelAutomatisme = Math.min(30, player[cleAutomatisme] + gainAutomatisme);
    // La condition finale est desormais determinee PENDANT le match (simulerMatch,
    // jeu par jeu, cf. tenterAlerteKine) et simplement appliquee ici - plus de
    // second tirage independant apres coup, qui pouvait diverger de ce qui avait
    // reellement ete raconte dans le teletexte.
    const nouvelleCondition = conditionFinale || player.condition || 'en_forme';
    db.prepare(`UPDATE players SET forme = ?, usure = ?, mental_max = ?, mental_courant = ?, ${cleAutomatisme} = ?, condition = ? WHERE id = ?`).run(
        Math.round(nouvelleForme * decimales) / decimales, nouvelleUsure, nouveauMentalMax, nouveauMentalCourant, nouvelAutomatisme, nouvelleCondition, player.id
    );
    const kineIntervenu = conditionSestDegradee(player.condition, nouvelleCondition);
    // PDF : une degradation reelle de condition (pas juste "deja diminue en arrivant")
    // coute aussi 1 point tire au sort parmi les competences techniques deja non-nulles
    // - 1 point PAR ALERTE (2026-11-13, demande explicite de l'utilisateur ; avant :
    // 1 seul point par match, meme avec 2 alertes Fatigue puis Diminue). nbAlertes
    // vient de simulerMatch ; repli a 1 si l'appelant ne le fournit pas.
    if (kineIntervenu) {
        const nbPertes = Math.max(1, nbAlertes || 0);
        for (let i = 0; i < nbPertes; i++) appliquerPerteCaracteristique(player.id);
    }
    return { kineIntervenu };
}

// Le moteur (simulerMatch/resoudreJeu) etiquette toujours son cote gagnant potentiel
// "A" comme "Toi" dans les textes d'evenements bruts. Pour la 2e ligne matchs d'un
// match reel-contre-reel (le journal du coach du cote B), il faut un miroir exact du
// meme deroule (pas une resimulation, qui tirerait un resultat different) : on
// inverse le texte Toi/Adversaire et les champs positionnels A/B.
function miroirEvenements(evenements) {
    return evenements.map(function (evt) {
        const copie = Object.assign({}, evt);
        if (typeof copie.texte === 'string') {
            copie.texte = copie.texte
                .replace(/\bToi\b/g, '@@MIROIR@@')
                .replace(/\bAdversaire\b/g, 'Toi')
                .replace(/@@MIROIR@@/g, 'Adversaire');
            // "Match termine : Victoire/Defaite <score>" (evt.type === 'match_fin') est
            // baker cote A (Victoire si A a gagne) - le remplacement Toi/Adversaire
            // ci-dessus ne touche jamais ces 2 mots ni les chiffres du score, laissant le
            // cote B avec une banniere Live/Teletexte totalement contradictoire (annonce
            // "Defaite" a un coach qui vient pourtant de gagner) - bug signale par
            // l'utilisateur, 2026-09-23. On inverse ici le mot ET le score (miroirScoreSur,
            // deja utilise pour matchs.score, gere aussi le suffixe "(Abandon)").
            copie.texte = copie.texte.replace(/^(Match termine : )(Victoire|Defaite) (.*)$/, function (m, prefixe, mot, score) {
                const motInverse = mot === 'Victoire' ? 'Defaite' : 'Victoire';
                return prefixe + motInverse + ' ' + miroirScoreSur(score);
            });
        }
        if (copie.setsA !== undefined && copie.setsB !== undefined) { const t = copie.setsA; copie.setsA = copie.setsB; copie.setsB = t; }
        if (copie.jeuxA !== undefined && copie.jeuxB !== undefined) { const t = copie.jeuxA; copie.jeuxA = copie.jeuxB; copie.jeuxB = t; }
        if (copie.ptsA !== undefined && copie.ptsB !== undefined) { const t = copie.ptsA; copie.ptsA = copie.ptsB; copie.ptsB = t; }
        if (copie.serveur === 'A') copie.serveur = 'B'; else if (copie.serveur === 'B') copie.serveur = 'A';
        return copie;
    });
}

// Un score peut porter un suffixe non-numerique en fin de chaine (ex. "6-4, 3-2
// (Abandon)") depuis l'ajout de l'abandon force par blessure mi-match - on le met
// de cote avant de miroiter les sets (sinon le "2" final se retrouverait fusionne
// avec le texte du suffixe) et on le rattache tel quel a la fin.
function miroirScore(score) {
    const correspondance = score.match(/^(.*?)( \([^)]*\))?$/);
    const setsBruts = correspondance[1];
    const suffixe = correspondance[2] || '';
    const setsMiroir = setsBruts.split(', ').map(function (set) {
        const parts = set.split('-');
        return parts[1] + '-' + parts[0];
    }).join(', ');
    return setsMiroir + suffixe;
}

// Version sure de miroirScore pour l'AFFICHAGE : un score non numerique (ex. "Forfait
// de X (blessure)") est renvoye tel quel, alors que miroirScore le transformerait en
// "undefined-...".
function miroirScoreSur(score) {
    if (!score) return score;
    const correspondance = score.match(/^(.*?)( \([^)]*\))?$/);
    const sets = correspondance[1].split(', ');
    if (!sets.every(function (set) { return /^\d+-\d+$/.test(set); })) return score;
    return miroirScore(score);
}

// tournoi_matchs.score est stocke du point de vue du cote "A" du moteur : le joueur
// REEL s'il n'y en a qu'un des deux (jouerMatchTournoi le simule toujours cote A, meme
// place en joueur2 du tableau), sinon joueur1. Un tableau affiche pourtant le score du
// point de vue du joueur1 (celui du HAUT) : un vrai joueur en bas du tableau qui gagne
// 6-3, 6-0 doit donc y apparaitre "3-6, 0-6" (demande explicite de l'utilisateur,
// 2026-09-19). Ne touche pas au stockage : d'autres calculs (poules, face-a-face)
// s'appuient sur cette convention.
function scoreVuDeJ1(score, j1EstReel, j2EstReel) {
    return (j2EstReel && !j1EstReel) ? miroirScoreSur(score) : score;
}

function jouerMatchTournoi(tournoi, label, j1, j2, tourIndex) {
    if (j1.est_reel && j2.est_reel) {
        return jouerMatchReelVsReel(tournoi, label, j1, j2, tourIndex);
    }

    const reel = j1.est_reel ? j1 : j2;
    const lambda = j1.est_reel ? j2 : j1;

    const player = db.prepare('SELECT * FROM players WHERE id = ?').get(reel.player_id);
    const niveauReel_normal = niveauNormal(player, tournoi.surface, (reel.energie_misee || 0) * 5);

    if (player.condition === 'blesse') {
        // Regle du PDF : un joueur blesse est contraint a l'abandon et declare forfait
        // pour ses eventuels autres matchs de la semaine (donc tous les tours restants
        // de ce tournoi, joues au fil des echeances de simulerUnTour). Aucune
        // simulation, aucun impact sur
        // forme/usure/mental/automatismes/condition puisqu'aucun match n'est reellement joue.
        const evenementForfait = [{ type: 'match_fin', texte: player.prenom + ' ' + player.nom.toUpperCase() + ' declare forfait (blesse) et perd le match.' }];
        const insertionForfait = db.prepare(`
            INSERT INTO matchs (user_id, player_id, surface, difficulte, semaine, vainqueur, score, niveau_joueur, niveau_adversaire, evenements, tournoi_id, numero_tour)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            player.user_id, player.id, tournoi.surface, 'tournoi', tournoi.semaine,
            'adversaire', 'Forfait (blessure)', Math.round(niveauReel_normal), Math.round(lambda.niveau),
            JSON.stringify(evenementForfait), tournoi.id, label
        );
        // Score cote tournoi_matchs (bracket) nomme la personne qui forfait, meme regle
        // que jouerMatchReelVsReel - la ligne matchs ci-dessus (perspective du coach
        // concerne) reste inchangee, deja sans ambiguite pour lui.
        return { vainqueur: lambda, score: 'Forfait de ' + player.prenom + ' ' + player.nom + ' (blessure)', matchId: insertionForfait.lastInsertRowid, matchIdJ2: null };
    }

    const entreeCalendrier = CALENDRIER_TOURNOIS.find(function (t) { return t.id === tournoi.calendrier_id; });
    const nbTours = calculerLabelsTours(entreeCalendrier.taille_tableau, tournoi.format).length;
    const bonus = calculerBonusDispositions(player, lambda, {
        esTeteDeSerie: !!reel.tete_de_serie,
        adversaireEsTeteDeSerie: !!lambda.tete_de_serie,
        estDemiOuFinale: label === '1/2 finale' || label === 'Finale',
        tourIndex: tourIndex,
        premiersToursMax: nbTours === 7 ? 2 : 1,
        estIndoor: !!(entreeCalendrier && entreeCalendrier.indoor)
    });
    // Malus de condition physique (PDF) : -50 fatigue, -100 diminue, 0 en pleine
    // forme - applique desormais DYNAMIQUEMENT jeu par jeu a l'interieur de
    // simulerMatch (via etatPhysiqueA), pas fige avant le match : niveauReel_normal
    // reste donc "brut" ici (sans malus, juste les dispositions).
    const niveauReel_normal_avecDispositions = niveauReel_normal + bonus.fixe;

    // Points importants : le mental REMPLACE la forme (regle PDF - la forme n'est
    // pas comptee sur ces points), il ne s'y ajoute pas.
    const niveauReel_mental = niveauReel_normal_avecDispositions - player.forme + player.mental_courant;
    const niveauLambda_normal = lambda.niveau;
    const niveauLambda_mental = niveauLambda_normal + BONUS_POINTS_IMPORTANTS_BOT;

    const styleA = styleDuTourCourant(tournoi.id, player, reel, tourIndex);

    // GC Hommes : 3 sets gagnants (5 max) au lieu de 2 (regle PDF), partout ailleurs
    // inchange.
    const meilleurDe5 = tournoi.circuit === 'ATP' && tournoi.categorie === 'slam';

    // Le joueur reel est toujours simule cote "A" : les evenements du moteur
    // (simulerMatch/resoudreJeu) etiquettent toujours 'A' comme "Toi", quelle que
    // soit sa position dans le tableau du tournoi.
    const resultat = simulerMatch(
        niveauReel_normal_avecDispositions, niveauReel_mental, niveauLambda_normal, niveauLambda_mental,
        styleA, player.mental_courant, null, undefined, bonus.sangFroid, 0, meilleurDe5,
        { forme: player.forme, pointsEnergie: player.points_energie, condition: player.condition, type: player.type },
        undefined, label === 'Finale' ? tournoi.nom : null
    );

    const { kineIntervenu } = appliquerEtatPostMatch(player, tournoi.surface, styleA, resultat.totalJeux, resultat.pointsImportants, tournoi.categorie, label, resultat.conditionFinaleA, false, undefined, resultat.nbAlertesA);

    const vainqueurEstReel = resultat.vainqueur === 'A';

    const insertion = db.prepare(`
        INSERT INTO matchs (user_id, player_id, surface, difficulte, semaine, vainqueur, score, niveau_joueur, niveau_adversaire, evenements, tournoi_id, numero_tour, kine_intervenu, balles_break_sauvees, niveau_mental_joueur, niveau_mental_adversaire)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        player.user_id, player.id, tournoi.surface, 'tournoi', tournoi.semaine,
        vainqueurEstReel ? 'joueur' : 'adversaire',
        resultat.score,
        Math.round(niveauReel_normal_avecDispositions), Math.round(niveauLambda_normal),
        JSON.stringify(resultat.evenements),
        tournoi.id, label, kineIntervenu ? 1 : 0, resultat.ballesBreakSauveesA,
        Math.round(niveauReel_mental), Math.round(niveauLambda_mental)
    );

    return { vainqueur: vainqueurEstReel ? reel : lambda, score: resultat.score, matchId: insertion.lastInsertRowid, matchIdJ2: null };
}

// Reel-contre-reel : deux coachs differents se retrouvent dans le meme tableau.
// Chaque cote garde ses propres stats/mental/style/forfait (pas de cote "lambda"
// simplifie) ; DEUX lignes matchs sont ecrites (une par coach, chacune de son propre
// point de vue), et tournoi_matchs.match_id/match_id_j2 les relient toutes les deux.
function jouerMatchReelVsReel(tournoi, label, j1, j2, tourIndex) {
    const player1 = db.prepare('SELECT * FROM players WHERE id = ?').get(j1.player_id);
    const player2 = db.prepare('SELECT * FROM players WHERE id = ?').get(j2.player_id);

    const blesse1 = player1.condition === 'blesse';
    const blesse2 = player2.condition === 'blesse';

    if (blesse1 || blesse2) {
        // Si les deux sont blesses en meme temps (rarissime), le cote 1 est
        // arbitrairement celui qui declare forfait - deterministe, aucune simulation
        // dans tous les cas des qu'un seul cote est blesse.
        const perdant = blesse1 ? player1 : player2;
        const gagnant = blesse1 ? player2 : player1;
        const perdantEntrant = blesse1 ? j1 : j2;
        const gagnantEntrant = blesse1 ? j2 : j1;
        const gagnantEstJ1 = !blesse1;
        const evenementForfait = [{ type: 'match_fin', texte: perdant.prenom + ' ' + perdant.nom.toUpperCase() + ' declare forfait (blesse) et perd le match.' }];

        const matchIdPerdant = db.prepare(`
            INSERT INTO matchs (user_id, player_id, surface, difficulte, semaine, vainqueur, score, niveau_joueur, niveau_adversaire, evenements, tournoi_id, numero_tour)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            perdant.user_id, perdant.id, tournoi.surface, 'tournoi', tournoi.semaine,
            'adversaire', 'Forfait (blessure)',
            Math.round(niveauNormal(perdant, tournoi.surface, (perdantEntrant.energie_misee || 0) * 5)),
            Math.round(niveauNormal(gagnant, tournoi.surface, (gagnantEntrant.energie_misee || 0) * 5)),
            JSON.stringify(evenementForfait), tournoi.id, label
        ).lastInsertRowid;
        const matchIdGagnant = db.prepare(`
            INSERT INTO matchs (user_id, player_id, surface, difficulte, semaine, vainqueur, score, niveau_joueur, niveau_adversaire, evenements, tournoi_id, numero_tour)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            gagnant.user_id, gagnant.id, tournoi.surface, 'tournoi', tournoi.semaine,
            'joueur', 'Forfait (blessure adverse)',
            Math.round(niveauNormal(gagnant, tournoi.surface, (gagnantEntrant.energie_misee || 0) * 5)),
            Math.round(niveauNormal(perdant, tournoi.surface, (perdantEntrant.energie_misee || 0) * 5)),
            JSON.stringify(evenementForfait), tournoi.id, label
        ).lastInsertRowid;

        return {
            // Score cote tournoi_matchs (bracket, visible de TOUS les coachs) : nomme la
            // personne qui forfait, contrairement aux 2 lignes matchs ci-dessus (perspective
            // propre a chaque coach, deja sans ambiguite pour eux) - sinon impossible de
            // savoir qui des deux a declare forfait en consultant juste le tableau (bug
            // signale par l'utilisateur, 2026-08-24).
            vainqueur: gagnantEstJ1 ? j1 : j2, score: 'Forfait de ' + perdant.prenom + ' ' + perdant.nom + ' (blessure)',
            matchId: gagnantEstJ1 ? matchIdGagnant : matchIdPerdant,
            matchIdJ2: gagnantEstJ1 ? matchIdPerdant : matchIdGagnant
        };
    }

    const entreeCalendrier = CALENDRIER_TOURNOIS.find(function (t) { return t.id === tournoi.calendrier_id; });
    const nbTours = calculerLabelsTours(entreeCalendrier.taille_tableau, tournoi.format).length;
    const contexteCommun = {
        estDemiOuFinale: label === '1/2 finale' || label === 'Finale',
        tourIndex: tourIndex,
        premiersToursMax: nbTours === 7 ? 2 : 1,
        estIndoor: !!(entreeCalendrier && entreeCalendrier.indoor)
    };
    const bonus1 = calculerBonusDispositions(player1, j2, Object.assign({ esTeteDeSerie: !!j1.tete_de_serie, adversaireEsTeteDeSerie: !!j2.tete_de_serie }, contexteCommun));
    const bonus2 = calculerBonusDispositions(player2, j1, Object.assign({ esTeteDeSerie: !!j2.tete_de_serie, adversaireEsTeteDeSerie: !!j1.tete_de_serie }, contexteCommun));

    // Malus de condition physique (PDF) : -50 fatigue, -100 diminue, 0 en pleine
    // forme - applique desormais DYNAMIQUEMENT jeu par jeu a l'interieur de
    // simulerMatch (via etatPhysiqueA/B), pas fige avant le match.
    // Points importants : le mental remplace la forme, ne s'y ajoute pas (regle PDF).
    const niveau1_normal = niveauNormal(player1, tournoi.surface, (j1.energie_misee || 0) * 5) + bonus1.fixe;
    const niveau1_mental = niveau1_normal - player1.forme + player1.mental_courant;
    const niveau2_normal = niveauNormal(player2, tournoi.surface, (j2.energie_misee || 0) * 5) + bonus2.fixe;
    const niveau2_mental = niveau2_normal - player2.forme + player2.mental_courant;

    const style1 = styleDuTourCourant(tournoi.id, player1, j1, tourIndex);
    const style2 = styleDuTourCourant(tournoi.id, player2, j2, tourIndex);

    // GC Hommes : 3 sets gagnants (5 max) au lieu de 2 (regle PDF), partout ailleurs
    // inchange.
    const meilleurDe5 = tournoi.circuit === 'ATP' && tournoi.categorie === 'slam';

    const resultat = simulerMatch(
        niveau1_normal, niveau1_mental, niveau2_normal, niveau2_mental,
        style1, player1.mental_courant, style2, player2.mental_courant, bonus1.sangFroid, bonus2.sangFroid, meilleurDe5,
        { forme: player1.forme, pointsEnergie: player1.points_energie, condition: player1.condition, type: player1.type },
        { forme: player2.forme, pointsEnergie: player2.points_energie, condition: player2.condition, type: player2.type },
        label === 'Finale' ? tournoi.nom : null
    );

    const etat1 = appliquerEtatPostMatch(player1, tournoi.surface, style1, resultat.totalJeux, resultat.pointsImportants, tournoi.categorie, label, resultat.conditionFinaleA, false, style2, resultat.nbAlertesA);
    const etat2 = appliquerEtatPostMatch(player2, tournoi.surface, style2, resultat.totalJeux, resultat.pointsImportants, tournoi.categorie, label, resultat.conditionFinaleB, false, style1, resultat.nbAlertesB);

    const j1Gagne = resultat.vainqueur === 'A';

    const matchId1 = db.prepare(`
        INSERT INTO matchs (user_id, player_id, surface, difficulte, semaine, vainqueur, score, niveau_joueur, niveau_adversaire, evenements, tournoi_id, numero_tour, kine_intervenu, balles_break_sauvees, niveau_mental_joueur, niveau_mental_adversaire)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        player1.user_id, player1.id, tournoi.surface, 'tournoi', tournoi.semaine,
        j1Gagne ? 'joueur' : 'adversaire', resultat.score,
        Math.round(niveau1_normal), Math.round(niveau2_normal),
        JSON.stringify(resultat.evenements), tournoi.id, label, etat1.kineIntervenu ? 1 : 0, resultat.ballesBreakSauveesA,
        Math.round(niveau1_mental), Math.round(niveau2_mental)
    ).lastInsertRowid;

    const matchId2 = db.prepare(`
        INSERT INTO matchs (user_id, player_id, surface, difficulte, semaine, vainqueur, score, niveau_joueur, niveau_adversaire, evenements, tournoi_id, numero_tour, kine_intervenu, balles_break_sauvees, niveau_mental_joueur, niveau_mental_adversaire)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        player2.user_id, player2.id, tournoi.surface, 'tournoi', tournoi.semaine,
        j1Gagne ? 'adversaire' : 'joueur', miroirScore(resultat.score),
        Math.round(niveau2_normal), Math.round(niveau1_normal),
        JSON.stringify(miroirEvenements(resultat.evenements)), tournoi.id, label, etat2.kineIntervenu ? 1 : 0, resultat.ballesBreakSauveesB,
        Math.round(niveau2_mental), Math.round(niveau1_mental)
    ).lastInsertRowid;

    return { vainqueur: j1Gagne ? j1 : j2, score: resultat.score, matchId: matchId1, matchIdJ2: matchId2 };
}

function resoudreMatchAdversaire(tournoi, label, j1, j2, tourIndex) {
    if (j1.est_reel || j2.est_reel) {
        return jouerMatchTournoi(tournoi, label, j1, j2, tourIndex);
    }
    // Meme les matchs 100% lambda jouent un vrai match (score plausible) plutot qu'un
    // simple tirage, pour que le tableau et les resultats du tournoi restent lisibles
    // et consultables meme quand le joueur du coach n'est pas implique. Le deroule
    // complet (evenements) est conserve directement sur tournoi_matchs (pas de ligne
    // matchs, qui exige un user_id/player_id reel) pour offrir Live/Resultat/Teletexte
    // meme sur ces matchs-la (demande explicite de l'utilisateur, 2026-08-20).
    // Meme regle que jouerMatchTournoi/jouerMatchReelVsReel (Grand Chelem ATP =
    // meilleur des 5 sets) - jamais transmise ici avant ce correctif, donc TOUS les
    // matchs 100% bots (y compris en Grand Chelem hommes) se jouaient a tort en 2
    // sets gagnants, produisant des scores en 2 manches impossibles pour un GC
    // (bug signale par l'utilisateur, 2026-08-20).
    const meilleurDe5 = tournoi.circuit === 'ATP' && tournoi.categorie === 'slam';
    const resultat = simulerMatch(j1.niveau, j1.niveau + BONUS_POINTS_IMPORTANTS_BOT, j2.niveau, j2.niveau + BONUS_POINTS_IMPORTANTS_BOT, null, undefined, null, undefined, 0, 0, meilleurDe5, undefined, undefined, label === 'Finale' ? tournoi.nom : null);
    // Le moteur etiquette toujours les 2 cotes "Toi"/"Adversaire" (perspective d'un
    // coach) - sans le moindre sens pour un match 100% bots, remplace par les vrais
    // noms des deux entrants avant stockage.
    const evenementsNommes = resultat.evenements.map(function (evt) {
        return evt.texte ? Object.assign({}, evt, { texte: evt.texte.replace(/\bToi\b/g, j1.nom).replace(/\bAdversaire\b/g, j2.nom) }) : evt;
    });
    return {
        vainqueur: resultat.vainqueur === 'A' ? j1 : j2, score: resultat.score,
        matchId: null, matchIdJ2: null, evenements: JSON.stringify(evenementsNommes)
    };
}

// manchePoules (optionnel) : numero du round de poules (1/2/3, cf. SCHEDULE_POULE_4)
// pour un match "Phase de poules" - sans ca, les 3 rounds partagent le meme
// numero_tour et un `ordre` remis a 0 a chaque round, donc impossible de les
// distinguer une fois plusieurs rounds joues (bug signale par l'utilisateur,
// 2026-08-24 : impossible de voir l'ordre des matchs de poules dans l'onglet
// Tableau). Toujours null pour les demies/finale (un seul match chacune).
function enregistrerMatchTournoi(tournoiId, label, ordre, j1, j2, vainqueur, score, matchId, matchIdJ2, evenements, manchePoules) {
    db.prepare(`
        INSERT INTO tournoi_matchs (tournoi_id, numero_tour, ordre, joueur1_id, joueur2_id, vainqueur_id, score, match_id, match_id_j2, evenements, manche_poules)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tournoiId, label, ordre, j1.id, j2 ? j2.id : null, vainqueur ? vainqueur.id : null, score || null, matchId || null, matchIdJ2 || null, evenements || null, manchePoules || null);
}

// XP verse en une fois a l'elimination/victoire, selon le nombre total de tours du
// tournoi et l'index (0-based, dans l'ordre de calculerLabelsTours) du tour atteint.
// Tournois 7 tours (2 semaines) : les valeurs des index 3-6 sont le COMPLEMENT verse
// a l'elimination/victoire en semaine 2 - le bonus fixe de qualification (verse a
// part, des la survie du tour d'index 2) n'est pas inclus ici.
const XP_QUALIFICATION_SEMAINE2 = 7;
const XP_TOURNOI = {
    5: [10, 10, 10, 9, 9],
    6: [10, 10, 11, 10, 9, 9],
    7: [10, 10, 11, 10, 10, 9, 9]
};

// Plafond de mise d'energie sacrifiable a l'inscription, selon la categorie du
// tournoi (PDF, table "Miser des points d'energie").
const PLAFOND_MISE_ENERGIE = { slam: 10, finals: 10, '1000': 10, '500': 5, '250': 5 };

// Ajoute cette XP au journal hebdomadaire de la semaine EN COURS (celle ou le tour
// est reellement simule, pas celle du prevu/realise deja pose par la transition
// hebdomadaire) - le journal ne tracait jusqu'ici que l'XP d'entrainement, jamais
// celle de tournoi (versee ici, dans un tout autre code path que
// executerAvancementSemaine) : le total affiche au coach etait donc toujours
// incomplet des qu'un tournoi etait en jeu (demande utilisateur, 2026-08-21). La
// ligne existe deja (creee par la transition qui a fait entrer le joueur dans
// cette semaine, toujours avant qu'un tour ne s'y joue) - simple ajout, pas de
// creation.
function crediterXpJournal(playerId, xp) {
    const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
    db.prepare('UPDATE journal_semaine_joueur SET xp_credite = xp_credite + ? WHERE player_id = ? AND semaine = ?').run(xp, playerId, semaineActuelle);
}

// Un match perdu sans avoir ete reellement joue jusqu'au bout (abandon en cours de
// match OU forfait pre-match, tous les deux dus a une blessure) n'ouvre jamais droit
// a l'XP de progression du tour concerne - meme regle pour les deux, demande
// explicite de l'utilisateur, 2026-08-21.
function matchSansXp(score) {
    return !!score && (score.indexOf('(Abandon)') !== -1 || score.indexOf('Forfait') !== -1);
}

// Contrairement a l'XP ci-dessus, les points de classement ATP/WTA ne doivent
// etre mis a zero que pour un vrai FORFAIT (blessure pre-match, le joueur ne s'est
// jamais presente) - un abandon EN COURS de match (il a reellement joue, mais a du
// se retirer) reste un tour effectivement dispute et garde donc les points du tour
// atteint, comme sur le vrai circuit (un retrait mi-match compte, un forfait pur
// non). Bug corrige le 2026-08-23 : la reutilisation de matchSansXp (qui couvre
// les deux cas) mettait par erreur aussi les points a zero pour un abandon.
function matchEstForfait(score) {
    return !!score && score.indexOf('Forfait') !== -1;
}

function verserXpTournoi(entrant, nbTours, tourIndex) {
    if (!entrant.est_reel || !entrant.player_id) return;
    const table = XP_TOURNOI[nbTours];
    const xp = table ? (table[tourIndex] || 0) : 0;
    if (xp > 0) {
        db.prepare('UPDATE players SET points_experience = points_experience + ? WHERE id = ?').run(xp, entrant.player_id);
        crediterXpJournal(entrant.player_id, xp);
    }
}

function verserXpQualificationSemaine2(entrant) {
    if (!entrant.est_reel || !entrant.player_id) return;
    db.prepare('UPDATE players SET points_experience = points_experience + ? WHERE id = ?').run(XP_QUALIFICATION_SEMAINE2, entrant.player_id);
    crediterXpJournal(entrant.player_id, XP_QUALIFICATION_SEMAINE2);
}

// Cout en fin de parcours (elimination ou victoire finale) pour un entrant reel :
// 1 PE fixe de participation + la mise eventuelle, definitivement perdue (PDF).
function deduireEnergieFinTournoi(entrant) {
    if (!entrant.est_reel || !entrant.player_id) return;
    const cout = 1 + (entrant.energie_misee || 0);
    db.prepare('UPDATE players SET points_energie = MAX(0, points_energie - ?) WHERE id = ?').run(cout, entrant.player_id);
}

// A l'issue de Miami, Wimbledon et l'US Open (ATP et WTA comptent comme le meme
// evenement), le mental max de TOUS les joueurs reels valides perd les 2/3 de ce
// qui depasse 100 (PDF, pour eviter une inflation indefinie). evenements_globaux
// dedoublonne : les deux tournois du meme evenement/de la meme semaine ne
// declenchent la reduction qu'une seule fois.
const EVENEMENTS_REDUCTION_MENTAL = {
    'atp-miami': 'miami', 'wta-miami': 'miami',
    'atp-wimbledon': 'wimbledon', 'wta-wimbledon': 'wimbledon',
    'atp-us-open': 'us_open', 'wta-us-open': 'us_open'
};

function appliquerReductionMentalSiEvenement(tournoiId) {
    const tournoi = db.prepare('SELECT calendrier_id, semaine FROM tournois WHERE id = ?').get(tournoiId);
    if (!tournoi) return;
    const evenement = EVENEMENTS_REDUCTION_MENTAL[tournoi.calendrier_id];
    if (!evenement) return;

    try {
        db.prepare('INSERT INTO evenements_globaux (evenement, semaine) VALUES (?, ?)').run(evenement, tournoi.semaine);
    } catch (e) {
        return; // deja applique pour cet evenement/cette semaine (contrainte PRIMARY KEY)
    }

    const joueurs = db.prepare("SELECT id, mental_max, mental_courant FROM players WHERE statut = 'valide'").all();
    const maj = db.prepare('UPDATE players SET mental_max = ?, mental_courant = ? WHERE id = ?');
    joueurs.forEach(function (j) {
        if (j.mental_max <= 100) return;
        const exces = j.mental_max - 100;
        const nouveauMax = Math.round((j.mental_max - exces * (2 / 3)) * 10) / 10;
        const nouveauCourant = Math.min(j.mental_courant, nouveauMax);
        maj.run(nouveauMax, nouveauCourant, j.id);
    });
}

// Simule UN SEUL tour d'un tournoi a elimination directe (le prochain non joue,
// deduit de tournois.tour_actuel), au lieu du tournoi entier d'un coup - appelee par
// executerAvancementTour au moment ou son creneau horaire est atteint (voir section
// creneaux). Idempotent : si le tournoi est deja termine, ne fait rien.
function simulerUnTour(tournoiId) {
    const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
    if (!tournoi || tournoi.statut !== 'a_venir') return;

    const bareme = BAREME_POINTS[tournoi.bareme] || [0];
    const labelsTours = calculerLabelsTours(tournoi.taille_tableau, tournoi.format);
    const nbTours = labelsTours.length;
    const tourIndex = tournoi.tour_actuel; // 0-based : prochain tour a jouer

    const vivants = db.prepare('SELECT * FROM tournoi_joueurs WHERE tournoi_id = ? AND tour_elimine IS NULL ORDER BY position_tableau').all(tournoiId);
    const joueursAvantTour = vivants.length;
    const label = ROUND_LABELS[joueursAvantTour] || (joueursAvantTour + 'e de finale');
    const estDernierTour = joueursAvantTour === 2;
    const qualifiesSemaine2 = [];

    for (let i = 0; i < vivants.length; i += 2) {
        const j1 = vivants[i];
        const j2 = vivants[i + 1];

        let vainqueur, score = null, matchId = null, matchIdJ2 = null, evenements = null;
        if (j1.nom === 'BYE') {
            vainqueur = j2;
        } else if (j2.nom === 'BYE') {
            vainqueur = j1;
        } else {
            const resultat = resoudreMatchAdversaire(tournoi, label, j1, j2, tourIndex);
            vainqueur = resultat.vainqueur;
            score = resultat.score;
            matchId = resultat.matchId;
            matchIdJ2 = resultat.matchIdJ2;
            evenements = resultat.evenements;
        }

        enregistrerMatchTournoi(tournoiId, label, i / 2, j1, j2, vainqueur, score, matchId, matchIdJ2, evenements);

        const perdant = vainqueur === j1 ? j2 : j1;
        if (perdant.nom !== 'BYE') {
            const profondeur = Math.round(Math.log2(joueursAvantTour));
            // XP : jamais versee pour un abandon en cours de match NI pour un forfait
            // pre-match (le joueur n'a pas reellement progresse ce tour dans les 2 cas).
            // Points de classement : mis a zero UNIQUEMENT pour un forfait (jamais
            // presente) - un abandon en cours de match a bel et bien ete dispute jusqu'a
            // l'arret, il garde donc les points du tour atteint, comme sur le vrai
            // circuit (bug corrige le 2026-08-23, matchSansXp couvrait les 2 a tort pour
            // les points).
            const estAbandon = matchSansXp(score);
            const estForfait = matchEstForfait(score);
            const points = estForfait ? 0 : bareme[Math.min(profondeur, bareme.length - 1)];
            db.prepare('UPDATE tournoi_joueurs SET tour_elimine = ?, points_gagnes = ? WHERE id = ?').run(label, points, perdant.id);
            if (!estAbandon) verserXpTournoi(perdant, nbTours, tourIndex);
            deduireEnergieFinTournoi(perdant);
        } else {
            // Le BYE lui-meme doit sortir de "vivants" (aucun point/XP/energie, ce
            // n'est pas un vrai competiteur) - sinon il reste tour_elimine IS NULL
            // indefiniment et fausse le compte des tours suivants des que le tableau
            // n'est pas une puissance de 2 exacte (28/48/56/96, tres frequent).
            db.prepare('UPDATE tournoi_joueurs SET tour_elimine = ? WHERE id = ?').run(label, perdant.id);
        }

        if (estDernierTour && vainqueur.nom !== 'BYE') {
            db.prepare('UPDATE tournoi_joueurs SET tour_elimine = ?, points_gagnes = ? WHERE id = ?').run('Vainqueur', bareme[0], vainqueur.id);
            verserXpTournoi(vainqueur, nbTours, tourIndex);
            deduireEnergieFinTournoi(vainqueur);
        } else if (nbTours === 7 && tourIndex === 2 && vainqueur.nom !== 'BYE') {
            qualifiesSemaine2.push(vainqueur);
        }
    }

    qualifiesSemaine2.forEach(function (v) { verserXpQualificationSemaine2(v); });

    const nouveauTourActuel = tourIndex + 1;
    // dernier_tour_le : heure reelle du tour joue (l'appli reste 3 h sur ce tour dans le Tableau, 2026-12-21)
    db.prepare('UPDATE tournois SET tour_actuel = ?, dernier_tour_le = ? WHERE id = ?').run(nouveauTourActuel, new Date().toISOString(), tournoiId);
    if (estDernierTour) {
        db.prepare("UPDATE tournois SET statut = 'termine' WHERE id = ?").run(tournoiId);
        calculerPointsPronostics(tournoiId);
        appliquerReductionMentalSiEvenement(tournoiId);
        // Packs de cartes (resultats + pronos, 2026-12-21) : jamais bloquant pour le tournoi
        try { collectionAvent.attribuerPacksFinTournoi(tournoiId); } catch (e) { console.error('[packs] tournoi ' + tournoiId + ' :', e.message); }
    }
}

// Calendrier fixe (methode du cercle) pour un round-robin a 4 joueurs : 3 tours, 2 matchs par tour.
const SCHEDULE_POULE_4 = [
    [[0, 3], [1, 2]],
    [[0, 2], [3, 1]],
    [[0, 1], [2, 3]]
];

// Repartition en 2 groupes de 4 par "serpentin" (1er, 4e, 5e, 8e niveau contre 2e,
// 3e, 6e, 7e) pour eviter que les deux meilleurs niveaux se retrouvent dans le meme
// groupe. Purement deterministe a partir du niveau (fixe depuis le tirage), donc
// recalculable a l'identique a chaque appel sans rien avoir a stocker.
// Groupes des Masters. Depuis le 2026-12-23 (demande explicite : aucun indice sur le
// niveau des joueurs, puis « un tirage au sort avec des tetes de serie », regle des
// vraies ATP/WTA Finals) : les 8 qualifies sont tetes de serie dans l'ordre du
// classement Race (ordre de creation des entrants, cf. genererEntrantsFinals) ; la
// n°1 va dans le groupe A, la n°2 dans le groupe B, puis les paires 3-4, 5-6 et 7-8
// sont tirees au sort, un joueur de chaque paire dans chaque groupe. Le tirage est
// fait une seule fois puis memorise (tournoi_joueurs.groupe_poule), sinon les groupes
// changeraient a chaque appel. Les Masters crees avant ce changement (semaine <
// SEMAINE_GROUPES_PAR_RACE) gardent l'ancienne regle (par niveau), sinon leurs groupes
// affiches ne correspondraient plus aux matchs joues.
const SEMAINE_GROUPES_PAR_RACE = 90;
function groupesPoules(tournoiId) {
    const t = db.prepare('SELECT semaine FROM tournois WHERE id = ?').get(tournoiId);
    if (!t || t.semaine < SEMAINE_GROUPES_PAR_RACE) {
        const anciens = db.prepare('SELECT * FROM tournoi_joueurs WHERE tournoi_id = ? ORDER BY niveau DESC').all(tournoiId);
        return {
            A: [anciens[0], anciens[3], anciens[4], anciens[7]],
            B: [anciens[1], anciens[2], anciens[5], anciens[6]]
        };
    }
    let joueurs = db.prepare("SELECT * FROM tournoi_joueurs WHERE tournoi_id = ? AND nom != 'BYE' ORDER BY id").all(tournoiId);
    if (joueurs.some(function (j) { return !j.groupe_poule; })) {
        const maj = db.prepare('UPDATE tournoi_joueurs SET groupe_poule = ? WHERE id = ?');
        db.transaction(function () {
            joueurs.forEach(function (j, i) {
                let groupe;
                if (i === 0) groupe = 'A';
                else if (i === 1) groupe = 'B';
                else if (i % 2 === 0) groupe = Math.random() < 0.5 ? 'A' : 'B'; // 1er de la paire tire au sort
                else groupe = joueurs[i - 1].groupe_poule === 'A' ? 'B' : 'A'; // l'autre va dans l'autre groupe
                j.groupe_poule = groupe;
                maj.run(groupe, j.id);
            });
        })();
    }
    return {
        A: joueurs.filter(function (j) { return j.groupe_poule === 'A'; }),
        B: joueurs.filter(function (j) { return j.groupe_poule === 'B'; })
    };
}

// Statistiques brutes d'un groupe de poules a partir des tournoi_matchs "Phase de
// poules" deja joues : victoires, matchs REELLEMENT disputes (un forfait n'en
// compte aucun), sets/jeux gagnes-perdus. Le score stocke est toujours "A-B" ou A
// est le joueur REEL si un seul des deux l'est (jouerMatchTournoi simule toujours
// le joueur reel cote A, meme positionne joueur2 du match), sinon A = joueur1
// (reel-vs-reel ou lambda-vs-lambda) - d'ou le drapeau `inverse` ci-dessous, sans
// quoi les jeux/sets de la moitie des matchs se retrouveraient attribues au
// mauvais joueur.
function statsGroupePoules(tournoiId, groupe) {
    const idsGroupe = new Set(groupe.map(function (j) { return j.id; }));
    const estReelParId = new Map(groupe.map(function (j) { return [j.id, !!j.est_reel]; }));
    const matchs = db.prepare("SELECT * FROM tournoi_matchs WHERE tournoi_id = ? AND numero_tour = 'Phase de poules'").all(tournoiId)
        .filter(function (m) { return idsGroupe.has(m.joueur1_id); });

    const stats = new Map();
    groupe.forEach(function (j) { stats.set(j.id, { victoires: 0, matchsJoues: 0, setsGagnes: 0, setsPerdus: 0, jeuxGagnes: 0, jeuxPerdus: 0 }); });
    const faceAFace = new Map();

    matchs.forEach(function (m) {
        if (m.vainqueur_id == null) return;
        stats.get(m.vainqueur_id).victoires++;
        faceAFace.set(m.joueur1_id + '-' + m.joueur2_id, m.vainqueur_id);
        faceAFace.set(m.joueur2_id + '-' + m.joueur1_id, m.vainqueur_id);

        if (matchEstForfait(m.score)) return; // aucun jeu/set reellement dispute

        stats.get(m.joueur1_id).matchsJoues++;
        stats.get(m.joueur2_id).matchsJoues++;

        const inverse = !estReelParId.get(m.joueur1_id) && estReelParId.get(m.joueur2_id);
        ((m.score || '').match(/(\d+)-(\d+)/g) || []).forEach(function (manche) {
            const parts = manche.split('-').map(Number);
            let a = parts[0], b = parts[1];
            if (inverse) { const t = a; a = b; b = t; }
            stats.get(m.joueur1_id).jeuxGagnes += a;
            stats.get(m.joueur1_id).jeuxPerdus += b;
            stats.get(m.joueur2_id).jeuxGagnes += b;
            stats.get(m.joueur2_id).jeuxPerdus += a;
            if (a > b) { stats.get(m.joueur1_id).setsGagnes++; stats.get(m.joueur2_id).setsPerdus++; }
            else if (b > a) { stats.get(m.joueur2_id).setsGagnes++; stats.get(m.joueur1_id).setsPerdus++; }
        });
    });

    return { stats, faceAFace };
}

// Classement d'un groupe de poules (Masters de fin de saison), selon l'ordre
// officiel ATP/WTA Finals 2026 fourni explicitement par l'utilisateur (2026-08-24) :
// 1) victoires, 2) matchs reellement disputes (utile en cas d'abandon/forfait en
// cours de poule), 3) si EXACTEMENT 2 sont encore a egalite : confrontation
// directe, 4) si 3 (ou plus) : % de sets gagnes, puis % de jeux gagnes, puis
// classement Live. Reconstruit a partir des tournoi_matchs "Phase de poules" deja
// joues - permet de rappeler cette fonction a n'importe quel moment (demi-finales,
// finale) sans avoir besoin de stocker le classement entre deux appels de
// simulerUnTourPoules.
function classementGroupe(tournoiId, groupe) {
    const tournoi = db.prepare('SELECT circuit FROM tournois WHERE id = ?').get(tournoiId);
    const { stats, faceAFace } = statsGroupePoules(tournoiId, groupe);
    const rangs = calculerRangsLiveGlobal(tournoi.circuit);
    function rangDe(j) {
        if (j.rival_id) return rangs.get('rival:' + j.rival_id) || Infinity;
        if (j.est_reel) return rangs.get('joueur:' + j.player_id) || Infinity;
        return Infinity;
    }

    const tries = groupe.slice().sort(function (a, b) {
        const sa = stats.get(a.id), sb = stats.get(b.id);
        if (sb.victoires !== sa.victoires) return sb.victoires - sa.victoires;
        return sb.matchsJoues - sa.matchsJoues;
    });

    const resultat = [];
    let i = 0;
    while (i < tries.length) {
        let j = i + 1;
        while (j < tries.length) {
            const sa = stats.get(tries[i].id), sb = stats.get(tries[j].id);
            if (sa.victoires !== sb.victoires || sa.matchsJoues !== sb.matchsJoues) break;
            j++;
        }
        const exAequo = tries.slice(i, j);
        if (exAequo.length === 2) {
            const gagnant = faceAFace.get(exAequo[0].id + '-' + exAequo[1].id);
            if (gagnant === exAequo[1].id) exAequo.reverse();
        } else if (exAequo.length > 2) {
            exAequo.sort(function (a, b) {
                const sa = stats.get(a.id), sb = stats.get(b.id);
                const totalSetsA = sa.setsGagnes + sa.setsPerdus, totalSetsB = sb.setsGagnes + sb.setsPerdus;
                const pctSetsA = totalSetsA > 0 ? sa.setsGagnes / totalSetsA : 0;
                const pctSetsB = totalSetsB > 0 ? sb.setsGagnes / totalSetsB : 0;
                if (pctSetsB !== pctSetsA) return pctSetsB - pctSetsA;
                const totalJeuxA = sa.jeuxGagnes + sa.jeuxPerdus, totalJeuxB = sb.jeuxGagnes + sb.jeuxPerdus;
                const pctJeuxA = totalJeuxA > 0 ? sa.jeuxGagnes / totalJeuxA : 0;
                const pctJeuxB = totalJeuxB > 0 ? sb.jeuxGagnes / totalJeuxB : 0;
                if (pctJeuxB !== pctJeuxA) return pctJeuxB - pctJeuxA;
                const rangA = rangDe(a), rangB = rangDe(b);
                if (rangA !== rangB) return rangA - rangB;
                return a.id - b.id; // filet de securite ultime (jamais le niveau, 2026-12-23 : aucun indice de niveau)
            });
        }
        resultat.push.apply(resultat, exAequo);
        i = j;
    }
    return resultat;
}

// Simule UNE SEULE etape des 5 que compte le format poules (Masters de fin de
// saison) : match 1/2/3 de la phase de groupes (les 2 groupes en meme temps),
// demi-finales, finale - au lieu de tout jouer d'un coup. Meme esprit que
// simulerUnTour pour l'elimination directe, pilotee par tournois.tour_actuel.
function simulerUnTourPoules(tournoiId) {
    const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
    if (!tournoi || tournoi.statut !== 'a_venir') return;

    const bareme = BAREME_POINTS[tournoi.bareme] || [0];
    const nbTours = 5; // le format poules compte toujours 5 etapes (calculerLabelsTours)
    const tourIndex = tournoi.tour_actuel;
    const groupes = groupesPoules(tournoiId);

    // estAbandon (facultatif) : le joueur perd cette elimination suite a un abandon
    // en cours de match (blessure) - jamais d'XP de progression dans ce cas (demande
    // explicite de l'utilisateur, 2026-08-21). Uniquement calculable pour les
    // eliminations directement liees a UN match precis (demies/finale) - pas pour
    // la sortie 3e/4e de poules, decidee sur le classement du groupe plutot que sur
    // un match unique.
    // score (optionnel) : XP jamais versee pour un abandon EN COURS de match NI un
    // forfait pre-match ; points de classement mis a zero UNIQUEMENT pour un
    // forfait, un abandon garde les points du tour reellement atteint (bug corrige
    // le 2026-08-23, cf. matchEstForfait plus haut).
    function eliminer(label, indexPoints, perdant, score) {
        const estAbandon = matchSansXp(score);
        const estForfait = matchEstForfait(score);
        const points = estForfait ? 0 : bareme[Math.min(indexPoints, bareme.length - 1)];
        db.prepare('UPDATE tournoi_joueurs SET tour_elimine = ?, points_gagnes = ? WHERE id = ?').run(label, points, perdant.id);
        if (!estAbandon) verserXpTournoi(perdant, nbTours, tourIndex);
        deduireEnergieFinTournoi(perdant);
    }

    if (tourIndex <= 2) {
        // Manche (tourIndex+1) sur 3 de la phase de poules, simultanement dans les 2 groupes.
        let ordre = 0;
        [groupes.A, groupes.B].forEach(function (groupe) {
            SCHEDULE_POULE_4[tourIndex].forEach(function (paire) {
                const j1 = groupe[paire[0]];
                const j2 = groupe[paire[1]];
                const resultat = resoudreMatchAdversaire(tournoi, 'Phase de poules', j1, j2);
                enregistrerMatchTournoi(tournoiId, 'Phase de poules', ordre++, j1, j2, resultat.vainqueur, resultat.score, resultat.matchId, resultat.matchIdJ2, resultat.evenements, tourIndex + 1);
            });
        });

        if (tourIndex === 2) {
            // Derniere manche jouee : classement final de chaque groupe, elimination des 3e/4e.
            const classementA = classementGroupe(tournoiId, groupes.A);
            const classementB = classementGroupe(tournoiId, groupes.B);
            classementA.slice(2).forEach(function (p) { eliminer('Poules', 3, p); });
            classementB.slice(2).forEach(function (p) { eliminer('Poules', 3, p); });
        }
    } else if (tourIndex === 3) {
        // Demi-finales : 1er groupe A vs 2e groupe B, 1er groupe B vs 2e groupe A.
        const classementA = classementGroupe(tournoiId, groupes.A);
        const classementB = classementGroupe(tournoiId, groupes.B);

        const sf1 = resoudreMatchAdversaire(tournoi, 'Demi-finale', classementA[0], classementB[1]);
        enregistrerMatchTournoi(tournoiId, 'Demi-finale', 100, classementA[0], classementB[1], sf1.vainqueur, sf1.score, sf1.matchId, sf1.matchIdJ2, sf1.evenements);
        eliminer('Demi-finale', 2, sf1.vainqueur === classementA[0] ? classementB[1] : classementA[0], sf1.score);

        const sf2 = resoudreMatchAdversaire(tournoi, 'Demi-finale', classementB[0], classementA[1]);
        enregistrerMatchTournoi(tournoiId, 'Demi-finale', 101, classementB[0], classementA[1], sf2.vainqueur, sf2.score, sf2.matchId, sf2.matchIdJ2, sf2.evenements);
        eliminer('Demi-finale', 2, sf2.vainqueur === classementB[0] ? classementA[1] : classementB[0], sf2.score);
    } else if (tourIndex === 4) {
        // Finale : les 2 seuls joueurs encore en lice.
        const finalistes = db.prepare('SELECT * FROM tournoi_joueurs WHERE tournoi_id = ? AND tour_elimine IS NULL').all(tournoiId);
        const resultat = resoudreMatchAdversaire(tournoi, 'Finale', finalistes[0], finalistes[1]);
        enregistrerMatchTournoi(tournoiId, 'Finale', 102, finalistes[0], finalistes[1], resultat.vainqueur, resultat.score, resultat.matchId, resultat.matchIdJ2, resultat.evenements);
        const champion = resultat.vainqueur;
        const runnerUp = champion.id === finalistes[0].id ? finalistes[1] : finalistes[0];
        eliminer('Finale', 1, runnerUp, resultat.score);
        db.prepare('UPDATE tournoi_joueurs SET tour_elimine = ?, points_gagnes = ? WHERE id = ?').run('Vainqueur', bareme[0], champion.id);
        verserXpTournoi(champion, nbTours, tourIndex);
        deduireEnergieFinTournoi(champion);
    }

    db.prepare('UPDATE tournois SET tour_actuel = ?, dernier_tour_le = ? WHERE id = ?').run(tourIndex + 1, new Date().toISOString(), tournoiId);
    if (tourIndex === 4) {
        db.prepare("UPDATE tournois SET statut = 'termine' WHERE id = ?").run(tournoiId);
        calculerPointsPronostics(tournoiId);
        appliquerReductionMentalSiEvenement(tournoiId);
        // Packs de cartes Masters : 1 par match gagne (2026-12-21)
        try { collectionAvent.attribuerPacksFinTournoi(tournoiId); } catch (e) { console.error('[packs] Masters ' + tournoiId + ' :', e.message); }
    }
}

// Un tournoi peut compter des dizaines de joueurs (souvent des bots) qui continuent
// a jouer bien apres que CE joueur ait ete elimine ou ait remporte le titre -
// tournois.statut ne repasse a 'termine' qu'une fois TOUT le monde fini, donc s'y
// fier laissait "Resultats en tournoi" vide tant que le tournoi entier n'etait pas
// bouclé, meme si le parcours du joueur etait deja termine depuis longtemps (bug
// signale par l'utilisateur, 2026-08-20). tj.tour_elimine est lui pose des que ce
// joueur precis est elimine/vainqueur (simulerUnTour), independamment du reste du
// tableau - c'est la bonne condition.
app.get('/api/tournois/historique/:playerId', (req, res) => {
    try {
        const { playerId } = req.params;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }

        const historique = db.prepare(`
            SELECT tournois.nom, tournois.semaine, tournois.categorie, tournois.surface, tournois.calendrier_id,
                   tj.tour_elimine, tj.points_gagnes,
                   EXISTS(
                       SELECT 1 FROM matchs
                       WHERE matchs.tournoi_id = tournois.id AND matchs.player_id = tj.player_id AND matchs.kine_intervenu = 1
                   ) AS kine_intervenu
            FROM tournois
            JOIN tournoi_joueurs tj ON tj.tournoi_id = tournois.id AND tj.player_id = ? AND tj.est_reel = 1
            WHERE tj.tour_elimine IS NOT NULL
            ORDER BY tournois.semaine DESC
        `).all(playerId);

        const deroulesKineTournoi = db.prepare('SELECT matchs.evenements FROM matchs JOIN tournois ON tournois.id = matchs.tournoi_id WHERE tournois.calendrier_id = ? AND tournois.semaine = ? AND matchs.player_id = ? AND matchs.kine_intervenu = 1');
        historique.forEach(function (h) {
            h.positionSemaine = positionSemaineAffichee(h.semaine);
            // saison affichee (2026-12-19) : resultats et matchs reunis par saison dans l'historique
            h.numeroSaison = phaseAffichee(h.semaine).numeroSaison;
            h.kineIntervenu = !!h.kine_intervenu;
            // Total des alertes sur tout le tournoi (une icone Kine par alerte, 2026-11-13).
            h.kineAlertes = h.kine_intervenu
                ? deroulesKineTournoi.all(h.calendrier_id, h.semaine, playerId).reduce(function (t, r) { return t + nbAlertesKineDansMatch(r.evenements); }, 0)
                : 0;
            delete h.kine_intervenu;
            const entreeCal = CALENDRIER_TOURNOIS.find(function (e) { return e.id === h.calendrier_id; });
            h.indoor = entreeCal ? !!entreeCal.indoor : false;
        });

        const totalPoints = historique.reduce(function (s, h) { return s + (h.points_gagnes || 0); }, 0);

        res.json({ success: true, historique, totalPoints });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Nombre de joueurs REELS engages par tournoi (cle 'calendrier_id-semaine'), pour
// l'affichage "X/taille" sur les cartes de calendrier : liste d'attente
// (tournoi_liste_attente) tant que le tableau n'est pas tire - peut depasser la
// taille du tableau, c'est assume -, puis entrants reels du tableau
// (tournoi_joueurs.est_reel = 1) une fois le tableau tire (la liste d'attente est
// alors purgee, cf. tirerAuSort). Un tournoi donne n'est jamais dans les deux
// etats a la fois ; l'ecrasement par la 2e passe couvre la transition.
function compterInscritsReelsParTournoi(debut, finAnnee) {
    const parCle = new Map();
    db.prepare(`
        SELECT calendrier_id, semaine, COUNT(*) AS n FROM tournoi_liste_attente
        WHERE semaine BETWEEN ? AND ? GROUP BY calendrier_id, semaine
    `).all(debut, finAnnee).forEach(function (r) { parCle.set(r.calendrier_id + '-' + r.semaine, r.n); });
    db.prepare(`
        SELECT t.calendrier_id, t.semaine, COUNT(*) AS n
        FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
        WHERE t.semaine BETWEEN ? AND ? AND tj.est_reel = 1
        GROUP BY t.calendrier_id, t.semaine
    `).all(debut, finAnnee).forEach(function (r) { parCle.set(r.calendrier_id + '-' + r.semaine, r.n); });
    return parCle;
}

// Drapeau du pays de chaque tournoi, par nom (bandeaux de tournoi de /abcef/, 2026-12-19).
app.get('/api/public/tournois-drapeaux', (req, res) => {
    const drapeaux = {};
    CALENDRIER_TOURNOIS.forEach(function (t) { const c = drapeau(t.pays); if (c) drapeaux[t.nom] = { code: c, pays: t.pays }; });
    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ success: true, drapeaux });
});

// Grand Chelem, Face-a-face, Musee et ecran de victoire de /abcef/ (2027-01-01) : voir
// refonte/resultats.js. Le resultat est garde en memoire jusqu'au prochain tour joue.
const nouveautes = require('./refonte/resultats')({
    db, calendrier: CALENDRIER_TOURNOIS, phase: phaseAffichee, position: positionSemaineAffichee, drapeau,
    ancre: function (s) {
        const ancre = db.prepare("SELECT debut_reel FROM semaines_reelles WHERE semaine = ? AND debut_reel >= '2000'").get(s);
        let d = ancre ? new Date(ancre.debut_reel) : new Date();
        if (!ancre) for (let k = db.prepare('SELECT semaine_actuelle AS s FROM jeu_etat WHERE id = 1').get().s; k < s; k++) d = prochaineEcheanceApres(d);
        return d;
    },
    attenteTour1: CRENEAUX_TOUR_2_SEMAINES_S1[0] * 3600 * 1000
});
app.get('/api/nouveautes/resultats', (req, res) => {
    try {
        const r = memoLourd('nouveautes-resultats', 10 * 60 * 1000, function () {
            const json = Buffer.from(JSON.stringify(nouveautes.resultats()));
            return { json, gz: require('zlib').gzipSync(json), tag: '"' + crypto.createHash('sha1').update(json).digest('hex').slice(0, 16) + '"' };
        });
        res.set({ 'Cache-Control': 'no-cache', ETag: r.tag, Vary: 'Accept-Encoding', 'Content-Type': 'application/json; charset=utf-8' });
        if (req.headers['if-none-match'] === r.tag) return res.status(304).end();
        if (!/gzip/.test(req.headers['accept-encoding'] || '')) return res.end(r.json);
        res.set('Content-Encoding', 'gzip').end(r.gz);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Impossible de charger les résultats.' });
    }
});
app.get('/api/nouveautes/victoire/:matchId', (req, res) => {
    try { res.json({ victoire: nouveautes.victoire(Number(req.params.matchId), req.userId) }); }
    catch (err) { console.error(err); res.status(500).json({ error: 'Erreur serveur.' }); }
});

// Dates reelles des semaines de jeu (2026-12-25, demande utilisateur : la date a
// cote du numero de semaine dans le calendrier). Une semaine de jeu commence a une
// echeance (lundi ou jeudi 8h, heure de Paris) et finit a la suivante. Semaines
// passees/en cours : ancre reelle (semaines_reelles) ; semaines a venir : k-ieme
// echeance apres le debut de la semaine en cours (estimation si la saison est en pause).
// Reponse : { dates: { [semaineAbsolue]: { debut, fin } } } (ISO, debut inclus).
// Loupe de recherche (2026-12-25, demande utilisateur) : joueurs (vrais joueurs et
// rivaux), coachs, tournois et pays, par nom, sans tenir compte des accents ni des
// majuscules. Aucun niveau renvoye (regle « aucun indice du niveau des autres »).
function sansAccents(t) { return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
app.get('/api/recherche', (req, res) => {
    try {
        const q = sansAccents(String(req.query.q || '').trim()).slice(0, 60);
        if (q.length < 2) return res.json({ success: true, joueurs: [], coachs: [], tournois: [], pays: [] });
        const trouve = function (t) { return sansAccents(t).includes(q); };
        const commence = function (t) { return sansAccents(t).split(/[\s'-]+/).some(function (m) { return m.startsWith(q); }) ? 0 : 1; };
        const trier = function (l, nom) { return l.sort(function (a, b) { return commence(nom(a)) - commence(nom(b)) || String(nom(a)).localeCompare(String(nom(b)), 'fr'); }); };

        const reels = db.prepare(`SELECT p.id, p.prenom, p.nom, p.type, p.nationalite, p.photo_avatar, p.user_id FROM players p
            JOIN users u ON u.id = p.user_id WHERE p.statut = 'valide' AND COALESCE(u.supprime, 0) = 0`).all()
            .filter(function (p) { return trouve(p.prenom + ' ' + p.nom); })
            .map(function (p) {
                return { type: 'reel', id: p.id, nom: p.prenom + ' ' + p.nom, circuit: p.type === 'joueur' ? 'ATP' : 'WTA', nationalite: p.nationalite,
                    drapeau: drapeau(p.nationalite), photo: p.photo_avatar || null, coach: nomCoach(p.user_id), coachId: p.user_id };
            });
        const rivaux = db.prepare('SELECT id, nom, circuit, nationalite FROM classement_joueurs').all()
            .filter(function (r) { return trouve(r.nom); })
            .map(function (r) { return { type: 'rival', id: r.id, nom: r.nom, circuit: r.circuit, nationalite: r.nationalite, drapeau: drapeau(r.nationalite) }; });
        const joueurs = trier(reels, function (x) { return x.nom; }).concat(trier(rivaux, function (x) { return x.nom; })).slice(0, 25);

        const coachs = trier(db.prepare('SELECT id FROM users WHERE COALESCE(supprime, 0) = 0').all()
            .map(function (u) { return { id: u.id, nom: nomCoach(u.id) }; })
            .filter(function (c) { return c.nom && trouve(c.nom); }), function (x) { return x.nom; }).slice(0, 15);

        const derniereEdition = db.prepare('SELECT semaine FROM tournois WHERE calendrier_id = ? ORDER BY semaine DESC LIMIT 1');
        const tournois = trier(CALENDRIER_TOURNOIS.filter(function (t) { return trouve(t.nom); }).map(function (t) {
            const ed = derniereEdition.get(t.id);
            return { calendrierId: t.id, nom: t.nom, circuit: t.circuit, categorie: t.categorie, surface: t.surface, pays: t.pays,
                drapeau: drapeau(t.pays), positionSemaine: t.semaine_debut, semaine: ed ? ed.semaine : null };
        }), function (x) { return x.nom; }).slice(0, 15);

        const nations = new Set();
        db.prepare("SELECT DISTINCT nationalite FROM players WHERE statut = 'valide' AND nationalite IS NOT NULL").all().forEach(function (r) { nations.add(r.nationalite); });
        db.prepare('SELECT DISTINCT nationalite FROM classement_joueurs WHERE nationalite IS NOT NULL').all().forEach(function (r) { nations.add(r.nationalite); });
        const pays = trier([...nations].filter(trouve).map(function (n) { return { nom: n, drapeau: drapeau(n) }; }), function (x) { return x.nom; }).slice(0, 10);

        res.json({ success: true, joueurs, coachs, tournois, pays });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/semaines/dates', (req, res) => {
    try {
        const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
        let de = Number(req.query.de) || semaineActuelle;
        let a = Number(req.query.a) || (semaineActuelle + 60);
        de = Math.max(1, Math.min(de, a));
        a = Math.min(a, de + 120);
        const ancres = new Map(db.prepare("SELECT semaine, debut_reel FROM semaines_reelles WHERE debut_reel >= '2000' AND semaine BETWEEN ? AND ?")
            .all(de, Math.min(a + 1, semaineActuelle)).map(function (r) { return [r.semaine, new Date(r.debut_reel)]; }));
        // debut de la semaine en cours : son ancre, sinon la derniere echeance passee
        const ancreActuelle = db.prepare("SELECT debut_reel FROM semaines_reelles WHERE semaine = ? AND debut_reel >= '2000'").get(semaineActuelle);
        const maintenant = new Date();
        let debutActuelle = ancreActuelle ? new Date(ancreActuelle.debut_reel) : null;
        if (!debutActuelle) {
            let d = prochaineEcheanceApres(new Date(maintenant.getTime() - 5 * 24 * 3600 * 1000)), prec = d;
            while (d.getTime() <= maintenant.getTime()) { prec = d; d = prochaineEcheanceApres(d); }
            debutActuelle = prec;
        }
        const futurs = new Map();
        let courant = debutActuelle;
        for (let s = semaineActuelle + 1; s <= a + 1; s++) { courant = prochaineEcheanceApres(courant); futurs.set(s, courant); }
        const debutDe = function (s) {
            if (s === semaineActuelle) return debutActuelle;
            if (s > semaineActuelle) return futurs.get(s) || null;
            return ancres.get(s) || null;
        };
        const dates = {};
        for (let s = de; s <= a; s++) {
            const debut = debutDe(s);
            if (!debut) continue;
            const fin = debutDe(s + 1) || prochaineEcheanceApres(debut);
            dates[s] = { debut: debut.toISOString(), fin: fin.toISOString() };
        }
        res.json({ success: true, semaineActuelle, dates });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/tournois/calendrier/:playerId', (req, res) => {
    try {
        const { playerId } = req.params;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const debut = etat.semaine_actuelle + 1;
        const finOuvert = debut + 4;
        const circuit = player.type === 'joueur' ? 'ATP' : 'WTA';
        const cycleLongueur = LONGUEUR_SAISON;

        // On s'arrete a la fin du passage en cours dans le cycle (pas de bouclage sur la
        // saison suivante) : apres les Masters de fin de saison, plus rien a afficher tant
        // qu'on n'a pas vraiment atteint la semaine 1 de la nouvelle saison.
        const positionDebut = ((debut - 1) % cycleLongueur) + 1;
        const finAnnee = debut + (cycleLongueur - positionDebut);

        const eligibles = [];
        // Coupe Davis (ATP) / Fed Cup (WTA) : aucun tournoi individuel ne se joue ces
        // semaines-la (cf. SEMAINES_COUPES_EQUIPE), le calendrier serait sinon vide et
        // silencieux ces semaines-la - simple visibilite, pas d'inscription possible.
        const nomCoupe = circuit === 'ATP' ? 'Coupe Davis' : 'Fed Cup';
        for (let semaine = debut; semaine <= finAnnee; semaine++) {
            const phase = phaseDeSemaine(semaine);
            if (phase.type !== 'tournoi') continue;
            CALENDRIER_TOURNOIS
                // !tournoiDejaCreeCetteSaison : un tournoi deja cree/joue cette saison a
                // une AUTRE position (decalage de calendrier, cf. tournoiDejaCreeCetteSaison
                // plus bas) ne doit pas reapparaitre ici comme "a venir" - sinon la liste
                // annonce une 2e edition du meme tournoi (Stockholm/Finals...) qui ne sera
                // jamais reellement creee (le meme garde-fou bloque sa creation reelle),
                // laissant une inscription possible mais sans effet (bug signale par
                // l'utilisateur, 2026-08-24, suite au decalage de calendrier du meme jour).
                .filter(function (t) { return t.circuit === circuit && t.semaine_debut === phase.positionSemaine && !tournoiDejaCreeCetteSaison(t.id, semaine); })
                .forEach(function (t) { eligibles.push(Object.assign({}, t, { semaine, positionSemaine: t.semaine_debut, ouvert: semaine <= finOuvert })); });
            // Pas de Coupe Davis/Fed Cup en Saison 1 (cf. assurerTableauCoupe).
            SEMAINES_COUPES_EQUIPE
                .filter(function (sc) { return sc.semaine === phase.positionSemaine && phaseAffichee(semaine).numeroSaison >= 2; })
                .forEach(function (sc) {
                    eligibles.push({
                        id: 'coupe-' + circuit + '-' + sc.manche, estCoupe: true, circuit: circuit,
                        nom: nomCoupe, manche: sc.manche, semaine: semaine, positionSemaine: sc.semaine
                    });
                });
        }

        const tournoisExistants = db.prepare('SELECT id, calendrier_id, semaine, statut FROM tournois WHERE semaine BETWEEN ? AND ?').all(debut, finAnnee);
        const tournoiMap = new Map(tournoisExistants.map(function (t) { return [t.calendrier_id + '-' + t.semaine, t]; }));

        // "Inscrit" reflete tournoi_liste_attente (confirme OU en liste d'attente),
        // pas seulement une ligne est_reel=1 dans tournoi_joueurs - sinon un joueur en
        // attente reverrait "S'inscrire" au lieu de "Se desinscrire".
        const inscriptionsReelles = db.prepare(`
            SELECT calendrier_id, semaine FROM tournoi_liste_attente
            WHERE semaine BETWEEN ? AND ? AND player_id = ?
        `).all(debut, finAnnee, playerId);
        const inscritSet = new Set(inscriptionsReelles.map(function (i) { return i.calendrier_id + '-' + i.semaine; }));

        const favoris = db.prepare('SELECT calendrier_id, semaine FROM tournoi_favoris WHERE player_id = ? AND semaine BETWEEN ? AND ?').all(playerId, debut, finAnnee);
        const favoriSet = new Set(favoris.map(function (f) { return f.calendrier_id + '-' + f.semaine; }));

        // Inscription "validee" = le joueur occupe vraiment un slot du tableau
        // (tournoi_joueurs.est_reel = 1), pas juste une ligne en liste d'attente.
        const slotsConfirmes = new Set(
            db.prepare(`
                SELECT t.calendrier_id, t.semaine FROM tournoi_joueurs tj
                JOIN tournois t ON t.id = tj.tournoi_id
                WHERE tj.est_reel = 1 AND tj.player_id = ? AND t.semaine BETWEEN ? AND ?
            `).all(playerId, debut, finAnnee).map(function (r) { return r.calendrier_id + '-' + r.semaine; })
        );

        // estTop30 : le joueur est-il dans le Top 30 fixe de la saison en cours -
        // detrmine si "estObligatoire" doit vraiment declencher l'avertissement pour
        // CE coach (un tournoi obligatoire ne concerne que les joueurs Top 30, cf.
        // pointsRetenusParEntiteCircuit). Plus d'inscription forcee depuis le
        // 2026-08-24 (demande explicite de l'utilisateur) : ne pas participer reste
        // possible, mais l'occurrence obligatoire comptera quand meme dans le
        // classement Live/Race avec 0 point si le joueur etait Top 30.
        const saisonAffichee = nombreSaisonAffichee();
        const estTop30 = !!db.prepare('SELECT 1 FROM classement_top30 WHERE saison = ? AND circuit = ? AND cle = ?')
            .get(saisonAffichee, circuit, 'joueur:' + playerId);

        const nbInscritsMap = compterInscritsReelsParTournoi(debut, finAnnee);

        eligibles.forEach(function (t) {
            const tournoi = tournoiMap.get(t.id + '-' + t.semaine);
            t.inscrit = inscritSet.has(t.id + '-' + t.semaine);
            t.tournoiId = tournoi ? tournoi.id : null;
            // Inscriptions fermees une fois le tableau tire (S-1), meme si "ouvert" au sens
            // de la fenetre de 5 semaines : coherent avec le vrai delai avant tirage au sort.
            t.inscriptionFermee = !!tournoi && tournoi.statut !== 'inscriptions';
            t.favori = favoriSet.has(t.id + '-' + t.semaine);
            t.inscritConfirme = slotsConfirmes.has(t.id + '-' + t.semaine);
            t.estObligatoire = !t.estCoupe && estTop30 && estTournoiObligatoireTop30(circuit, t.id, t.categorie);
            t.nbInscrits = t.estCoupe ? null : (nbInscritsMap.get(t.id + '-' + t.semaine) || 0);
        });

        res.json({ success: true, semaineActuelle: etat.semaine_actuelle, debut, finOuvert, tournois: eligibles });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Variante du calendrier ci-dessus, sans aucun joueur (avant meme la creation des
// personnages) - demande explicite de l'utilisateur, 2026-08-28 : pouvoir
// consulter tout le calendrier de l'annee, sans pouvoir s'inscrire (pas de champs
// inscrit/favori/estObligatoire, qui n'ont pas de sens sans joueur reel). Circuit
// passe en parametre plutot que deduit de player.type.
app.get('/api/tournois/calendrier-circuit/:circuit', (req, res) => {
    try {
        const circuit = req.params.circuit === 'WTA' ? 'WTA' : 'ATP';

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const debut = etat.semaine_actuelle + 1;
        const finOuvert = debut + 4;
        const cycleLongueur = LONGUEUR_SAISON;
        const positionDebut = ((debut - 1) % cycleLongueur) + 1;
        const finAnnee = debut + (cycleLongueur - positionDebut);

        const eligibles = [];
        const nomCoupe = circuit === 'ATP' ? 'Coupe Davis' : 'Fed Cup';
        for (let semaine = debut; semaine <= finAnnee; semaine++) {
            const phase = phaseDeSemaine(semaine);
            if (phase.type !== 'tournoi') continue;
            CALENDRIER_TOURNOIS
                .filter(function (t) { return t.circuit === circuit && t.semaine_debut === phase.positionSemaine && !tournoiDejaCreeCetteSaison(t.id, semaine); })
                .forEach(function (t) { eligibles.push(Object.assign({}, t, { semaine, positionSemaine: t.semaine_debut, ouvert: semaine <= finOuvert })); });
            SEMAINES_COUPES_EQUIPE
                .filter(function (sc) { return sc.semaine === phase.positionSemaine && phaseAffichee(semaine).numeroSaison >= 2; })
                .forEach(function (sc) {
                    eligibles.push({
                        id: 'coupe-' + circuit + '-' + sc.manche, estCoupe: true, circuit: circuit,
                        nom: nomCoupe, manche: sc.manche, semaine: semaine, positionSemaine: sc.semaine
                    });
                });
        }

        const tournoisExistants = db.prepare('SELECT id, calendrier_id, semaine, statut FROM tournois WHERE semaine BETWEEN ? AND ?').all(debut, finAnnee);
        const tournoiMap = new Map(tournoisExistants.map(function (t) { return [t.calendrier_id + '-' + t.semaine, t]; }));

        const nbInscritsMap = compterInscritsReelsParTournoi(debut, finAnnee);

        eligibles.forEach(function (t) {
            const tournoi = tournoiMap.get(t.id + '-' + t.semaine);
            t.tournoiId = tournoi ? tournoi.id : null;
            t.inscriptionFermee = !!tournoi && tournoi.statut !== 'inscriptions';
            t.nbInscrits = t.estCoupe ? null : (nbInscritsMap.get(t.id + '-' + t.semaine) || 0);
        });

        res.json({ success: true, semaineActuelle: etat.semaine_actuelle, debut, finOuvert, tournois: eligibles });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/tournois/mes/:userId', (req, res) => {
    try {
        const userId = req.userId;
        // "Mes" tournois = ceux ou l'un de mes joueurs a une inscription reelle
        // (tournoi_joueurs.player_id parmi mes joueurs, est_reel = 1) - le tournoi
        // lui-meme est un objet partage, l'appartenance vit sur l'inscription.
        const tournois = db.prepare(`
            SELECT tournois.*, players.prenom, players.nom AS nom_joueur, players.type,
                   moi.tour_elimine AS tour_elimine_joueur, moi.points_gagnes AS points_gagnes_joueur,
                   vainqueur_j.nom AS nom_vainqueur
            FROM tournoi_joueurs AS moi
            JOIN tournois ON tournois.id = moi.tournoi_id
            JOIN players ON players.id = moi.player_id
            LEFT JOIN tournoi_joueurs AS vainqueur_j
                ON vainqueur_j.tournoi_id = tournois.id AND vainqueur_j.tour_elimine = 'Vainqueur'
            WHERE moi.est_reel = 1 AND players.user_id = ?
            ORDER BY tournois.semaine DESC, tournois.id DESC
        `).all(userId);
        tournois.forEach(function (t) { t.positionSemaine = positionSemaineAffichee(t.semaine); });
        res.json({ success: true, tournois });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// TOUS les tournois de la semaine en cours pour un circuit (inscrit ou non) -
// contrairement a /api/tournois/mes, qui ne remonte que les tournois ou l'appelant
// a une inscription reelle. "participe"/tour_elimine_joueur/points_gagnes_joueur
// restent alimentes via une jointure sur mes propres joueurs quand j'y suis
// inscrit, pour garder le meme affichage de resultat cote frontend.
app.get('/api/tournois/cette-semaine/:circuit', (req, res) => {
    try {
        const circuit = req.params.circuit === 'WTA' ? 'WTA' : 'ATP';
        const type = circuit === 'ATP' ? 'joueur' : 'joueuse';
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();

        // semaine BETWEEN (pas = ) : un tournoi sur 2 semaines (GC/M1000 96) garde
        // tournois.semaine fige a sa semaine de DEBUT pendant toute sa duree - une
        // egalite stricte le faisait disparaitre de "Tournois de la semaine" des que
        // semaine_actuelle avancait vers sa 2e semaine, alors qu'il est toujours en
        // cours (bug signale par l'utilisateur, 2026-08-22). Meme logique que
        // tournoisDeLaSemaine (accueil.html), filtre par duree reelle applique ensuite en JS.
        const tournois = db.prepare(`
            SELECT tournois.*,
                   (moi.id IS NOT NULL) AS participe,
                   moi.tour_elimine AS tour_elimine_joueur, moi.points_gagnes AS points_gagnes_joueur,
                   vainqueur_j.nom AS nom_vainqueur
            FROM tournois
            LEFT JOIN tournoi_joueurs AS moi
                ON moi.tournoi_id = tournois.id AND moi.est_reel = 1
                AND moi.player_id IN (SELECT id FROM players WHERE user_id = ? AND type = ?)
            LEFT JOIN tournoi_joueurs AS vainqueur_j
                ON vainqueur_j.tournoi_id = tournois.id AND vainqueur_j.tour_elimine = 'Vainqueur'
            WHERE tournois.circuit = ? AND tournois.semaine BETWEEN ? AND ?
            ORDER BY tournois.id
        `).all(req.userId, type, circuit, etat.semaine_actuelle - 1, etat.semaine_actuelle)
            .filter(function (t) {
                const entree = CALENDRIER_TOURNOIS.find(function (e) { return e.id === t.calendrier_id; });
                const duree = entree ? entree.duree : 1;
                return t.semaine <= etat.semaine_actuelle && etat.semaine_actuelle < t.semaine + duree;
            });

        tournois.forEach(function (t) {
            t.positionSemaine = positionSemaineAffichee(t.semaine);
            const entreeCal = CALENDRIER_TOURNOIS.find(function (e) { return e.id === t.calendrier_id; });
            t.indoor = entreeCal ? !!entreeCal.indoor : false;
        });
        res.json({ success: true, tournois });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/tournois/passes/:playerId', (req, res) => {
    try {
        const { playerId } = req.params;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const circuit = player.type === 'joueur' ? 'ATP' : 'WTA';
        const cycleLongueur = LONGUEUR_SAISON;

        // Reellement termines uniquement (statut de la ligne tournois elle-meme, pas
        // seulement "la semaine du calendrier est atteinte") - un tournoi de la
        // semaine en cours, pas encore joue ou encore en cours, ne doit jamais
        // apparaitre ici tant que son dernier tour n'est pas simule.
        //
        // Part DIRECTEMENT des lignes `tournois` reellement jouees (semaine stockee,
        // immuable) plutot que de re-deriver une semaine attendue en parcourant
        // CALENDRIER_TOURNOIS a partir de son semaine_debut ACTUEL : un tournoi deja
        // joue avant un decalage de calendrier (ex. Cincinnati Open+1 le 2026-08-24)
        // garde sa vraie semaine en base, mais semaine_debut a change entre-temps,
        // donc le recalcul retombait a cote et le tournoi disparaissait purement et
        // simplement de "Tournois passes" (bug signale par l'utilisateur, meme jour).
        const passes = db.prepare("SELECT id, calendrier_id, semaine FROM tournois WHERE circuit = ? AND statut = 'termine' AND semaine BETWEEN ? AND ?")
            .all(circuit, etat.semaine_actuelle - cycleLongueur, etat.semaine_actuelle)
            // Exclut la "Saison 0" : les tournois joues par les bots pour pre-remplir
            // les classements avant le vrai depart de la partie (cf. saison_offset).
            // "Tournois passes" ne montre que l'historique des vraies saisons (>= 1).
            .filter(function (row) { return phaseAffichee(row.semaine).numeroSaison >= 1; })
            .map(function (row) {
                const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === row.calendrier_id; });
                if (!entree) return null; // entree calendaire disparue (ne devrait jamais arriver)
                return Object.assign({}, entree, { semaine: row.semaine, positionSemaine: positionSemaineAffichee(row.semaine), tournoiId: row.id });
            })
            .filter(Boolean);

        // Mes inscriptions reelles (le tournoi lui-meme est partage, l'appartenance vit
        // sur tournoi_joueurs.player_id/est_reel), jointes a tournois pour le statut et
        // le resultat propre a CE joueur (tj.tour_elimine/points_gagnes, pas une colonne
        // denormalisee sur tournois qui n'aurait plus de sens sur une ligne partagee).
        const registrations = db.prepare(`
            SELECT t.id, t.statut, tj.tour_elimine AS tour_elimine_joueur, tj.points_gagnes AS points_gagnes_joueur
            FROM tournoi_joueurs tj
            JOIN tournois t ON t.id = tj.tournoi_id
            WHERE tj.player_id = ? AND tj.est_reel = 1 AND t.semaine BETWEEN ? AND ?
        `).all(playerId, etat.semaine_actuelle - cycleLongueur, etat.semaine_actuelle);
        const regMap = new Map(registrations.map(function (r) { return [r.id, r]; }));

        passes.forEach(function (t) {
            const reg = regMap.get(t.tournoiId);
            if (reg && reg.statut === 'termine') {
                t.participe = true;
                t.tourElimineJoueur = reg.tour_elimine_joueur;
                t.pointsGagnesJoueur = reg.points_gagnes_joueur;
            } else {
                t.participe = false;
            }

            // Vainqueur affiche dans tous les cas (participation ou non) - demande
            // explicite de l'utilisateur : "Tournois passes" doit montrer TOUS les
            // tournois du circuit, avec le nom et le drapeau du vainqueur.
            const vainqueur = db.prepare("SELECT nom, nationalite, est_reel, player_id, rival_id FROM tournoi_joueurs WHERE tournoi_id = ? AND tour_elimine = 'Vainqueur'").get(t.tournoiId);
            t.nomVainqueur = vainqueur ? vainqueur.nom : null;
            t.drapeauVainqueur = vainqueur ? drapeau(vainqueur.nationalite) : null;
            // Pour rendre le nom cliquable (fiche adversaire) : un vrai joueur ou un rival
            // a une fiche, un lambda jetable non.
            t.vainqueurPlayerId = vainqueur && vainqueur.est_reel ? vainqueur.player_id : null;
            t.vainqueurRivalId = vainqueur && !vainqueur.est_reel ? vainqueur.rival_id : null;
        });

        passes.sort(function (a, b) { return b.semaine - a.semaine; });

        res.json({ success: true, tournois: passes });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Niveau, style de jeu et mise d'energie des joueurs d'un tableau : confidentiels,
// visibles seulement pour les joueurs du coach qui consulte (meme regle que
// /api/tournois/fiche/:calendrierId). Fuite signalee par un coach le 2026-12-23 :
// /api/tournois/:id et /api/pronostics/tournoi/:id renvoyaient ces 3 champs pour
// TOUT le tableau (SELECT *), lisibles en ouvrant directement l'adresse de l'API.
function masquerConfidentielTableau(joueurs, userId) {
    const mesJoueurs = new Set(userId ? db.prepare('SELECT id FROM players WHERE user_id = ?').all(userId).map(function (p) { return p.id; }) : []);
    joueurs.forEach(function (j) {
        if (j.est_reel && mesJoueurs.has(j.player_id)) return;
        j.niveau = null; j.style_choisi = null; j.energie_misee = null;
    });
}

app.get('/api/tournois/:id', (req, res) => {
    try {
        const { id } = req.params;

        const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(id);
        if (!tournoi) {
            return res.status(404).json({ error: 'Tournoi introuvable.' });
        }

        const joueurs = db.prepare('SELECT * FROM tournoi_joueurs WHERE tournoi_id = ? ORDER BY position_tableau').all(id);
        // Drapeau + pseudo coach (2026-09-16, pour l'affichage du tableau sur
        // pronostics.html) : meme enrichissement que /api/pronostics/tournoi/:id.
        joueurs.forEach(function (j) {
            j.drapeau = drapeau(j.nationalite);
            if (j.est_reel && j.player_id) {
                const player = db.prepare('SELECT user_id FROM players WHERE id = ?').get(j.player_id);
                if (player) j.coachPseudo = nomCoach(player.user_id);
            }
        });

        // Resultats deja joues (2026-09-18, pour que le tableau de pronostics.html
        // avance avec les vrais scores/qualifies comme celui de tournoi-detail.html,
        // au lieu de rester fige sur le seul tirage initial). Meme forme de lignes
        // que la requete equivalente de /api/tournois/fiche/:calendrierId, sans les
        // champs lies a un playerId particulier (pronostics.html n'a pas ce contexte).
        const matchs = db.prepare(`
            SELECT tournoi_matchs.id, tournoi_matchs.numero_tour, tournoi_matchs.ordre, tournoi_matchs.score,
                   j1.nom AS joueur1_nom, j1.nationalite AS joueur1_nationalite, j1.est_reel AS joueur1_est_reel,
                   j1.rival_id AS joueur1_rival_id, j1.player_id AS joueur1_player_id, j1.tete_de_serie AS joueur1_seed,
                   j2.nom AS joueur2_nom, j2.nationalite AS joueur2_nationalite, j2.est_reel AS joueur2_est_reel,
                   j2.rival_id AS joueur2_rival_id, j2.player_id AS joueur2_player_id, j2.tete_de_serie AS joueur2_seed,
                   vj.nom AS vainqueur_nom
            FROM tournoi_matchs
            JOIN tournoi_joueurs AS j1 ON j1.id = tournoi_matchs.joueur1_id
            LEFT JOIN tournoi_joueurs AS j2 ON j2.id = tournoi_matchs.joueur2_id
            LEFT JOIN tournoi_joueurs AS vj ON vj.id = tournoi_matchs.vainqueur_id
            WHERE tournoi_matchs.tournoi_id = ?
            ORDER BY tournoi_matchs.ordre
        `).all(id);
        matchs.forEach(function (m) {
            m.score = scoreVuDeJ1(m.score, m.joueur1_est_reel, m.joueur2_est_reel);
            m.joueur1_drapeau = drapeau(m.joueur1_nationalite);
            m.joueur2_drapeau = drapeau(m.joueur2_nationalite);
        });

        // Masters (poules) : la page Pronostics reconstruisait les 2 groupes en triant
        // par niveau - le groupe est desormais donne par le serveur (meme ordre que
        // groupesPoules), le niveau n'etant plus envoye.
        if (tournoi.format === 'poules') {
            const groupes = groupesPoules(tournoi.id);
            ['A', 'B'].forEach(function (g) {
                groupes[g].forEach(function (e, i) {
                    const j = e && joueurs.find(function (x) { return x.id === e.id; });
                    if (j) { j.groupe = g; j.ordreGroupe = i; }
                });
            });
        }
        masquerConfidentielTableau(joueurs, req.userId);

        res.json({ success: true, tournoi, joueurs, matchs });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Un calendrier_id ne doit jamais avoir 2 editions creees la meme saison. Garde-fou
// necessaire depuis le decalage de calendrier du 2026-08-24 (Cincinnati+1 et ses
// consequences en cascade sur Stockholm/ATP Finals/WTA Finals, decales une 2e ou 3e
// fois le meme jour) : un tournoi deja cree/joue cette saison a son ANCIENNE position
// se retrouve, sous le calendrier ACTUEL, associe a une position plus tardive encore
// a venir cette meme saison - sans ce garde-fou, il serait recree et rejoue une 2e
// fois (ex. une 2e WTA Finals dans la meme saison, avec un 2e "vainqueur").
// Distance absolue plutot que re-derivation du numero de saison via
// phaseDeSemaine : un changement de LONGUEUR_SAISON (ex. 50->51 le 2026-08-24)
// reinterprete RETROACTIVEMENT la saison de N'IMPORTE QUELLE semaine passee, y
// compris une ligne creee des annees de jeu plus tot sous une autre valeur.
// Deux occurrences a moins d'une demi-saison d'ecart sont presque certainement
// un doublon (decalage de calendrier), deux occurrences a l'ecart d'une saison
// complete ou plus sont deux editions differentes - stable quel que soit
// LONGUEUR_SAISON au moment de la comparaison, contrairement au recalcul de saison.
// r.semaine !== semaineReference (ajoute le 2026-08-25) : sans cette exclusion,
// un tournoi deja cree A CETTE POSITION EXACTE (le cas normal - cree a S-5,
// tire a S-1) se detectait lui-meme comme "doublon" des qu'il apparaissait dans
// la liste "Tournois de l'annee", le faisant disparaitre completement de
// l'affichage (bug signale par l'utilisateur pour l'Open d'Australie et la
// semaine 7 de la saison 2 - les 2 avaient deja ete crees a leur bonne position
// et se sont donc mis a se filtrer eux-memes). Les appels cote creation
// verifient deja `!tournoiRow`/`!existe` en position exacte avant d'appeler
// cette fonction, donc l'exclusion ne change rien pour eux.
function tournoiDejaCreeCetteSaison(calendrierId, semaineReference) {
    const seuil = LONGUEUR_SAISON / 2;
    return db.prepare('SELECT semaine FROM tournois WHERE calendrier_id = ?').all(calendrierId)
        .some(function (r) { return r.semaine !== semaineReference && Math.abs(r.semaine - semaineReference) < seuil; });
}

// Cree un tournoi au stade "inscriptions" : le pool d'entrants existe (visible dans
// l'onglet Inscrits) mais le tableau n'est pas encore tire au sort (ca arrive a S-1,
// voir tirerAuSort). position_tableau = -1 est le marqueur "pas encore tire".
function creerTournoi(entree, semaine, rivauxUtilises, rivauxAssignes) {
    const insertionTournoi = db.prepare(`
        INSERT INTO tournois (calendrier_id, nom, circuit, categorie, surface, taille_tableau, semaine, bareme, format, statut)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'inscriptions')
    `).run(
        entree.id, entree.nom, entree.circuit, String(entree.categorie),
        entree.surface, entree.taille_tableau, semaine, entree.bareme, entree.format || 'elimination'
    );

    const tournoiId = insertionTournoi.lastInsertRowid;
    const entrants = entree.categorie === 'finals'
        ? genererEntrantsFinals(entree, semaine)
        : genererEntrants(entree, semaine, rivauxUtilises, rivauxAssignes);

    const insertJoueur = db.prepare(`
        INSERT INTO tournoi_joueurs (tournoi_id, nom, nationalite, niveau, est_reel, player_id, rival_id, position_tableau, tete_de_serie)
        VALUES (?, ?, ?, ?, ?, ?, ?, -1, NULL)
    `);
    entrants.forEach(function (entrant) {
        insertJoueur.run(
            tournoiId, entrant.nom, entrant.nationalite || null, entrant.niveau,
            entrant.est_reel ? 1 : 0, entrant.player_id || null, entrant.rival_id || null
        );
    });

    return tournoiId;
}

// Reequilibre le tableau d'un tournoi encore en inscriptions a partir de
// tournoi_liste_attente (source de verite unique de "qui s'est inscrit"). Un vrai
// joueur a TOUJOURS priorite sur un rival (demande explicite de l'utilisateur,
// 2026-08-19) : les "capacite" premiers inscrits reels (par classement) delogent
// systematiquement des rivaux, quel que soit le classement de ces derniers - seul
// le surplus de vrais joueurs au-dela de la capacite totale part en liste d'attente.
// Les rivaux ne se disputent qu'ENTRE EUX les slots qui restent une fois tous les
// vrais joueurs places, toujours les mieux classes en priorite. Plus jamais de bot
// tant que le roster de rivaux (200/circuit) n'est pas epuise. La priorite au vrai
// joueur ne s'applique qu'ici (qui entre dans le tableau) - une fois dedans, le
// tirage au sort (tirerAuSort) seede tout le monde par classement sans distinction,
// un rival mieux classe qu'un vrai joueur reste tete de serie devant lui. Appelee
// apres CHAQUE inscription/desinscription reelle.
function rebalancerTournoi(tournoiId, entree, semaine) {
    const rangs = calculerRangsLiveGlobal(entree.circuit);

    const inscriptions = db.prepare(`
        SELECT p.* FROM tournoi_liste_attente tla
        JOIN players p ON p.id = tla.player_id
        WHERE tla.calendrier_id = ? AND tla.semaine = ?
    `).all(entree.id, semaine).map(function (p) {
        return { type: 'reel', id: p.id, rang: rangs.get('joueur:' + p.id) || Infinity, data: p, niveau: Math.round(niveauNormal(p, entree.surface)) };
    }).sort(function (a, b) { return a.rang - b.rang; });

    const lignes = db.prepare("SELECT * FROM tournoi_joueurs WHERE tournoi_id = ? AND nom != 'BYE'").all(tournoiId);
    const capacite = lignes.length;

    const retenusReels = inscriptions.slice(0, capacite);
    const slotsRivaux = capacite - retenusReels.length;

    // Rivaux retenus pour les slots restants : ceux deja dans ce tableau, plus tout
    // rival du roster non deja utilise par un AUTRE tournoi de la meme semaine -
    // les mieux classes en priorite.
    const rivauxActuelsSet = new Set(lignes.filter(function (l) { return l.rival_id !== null; }).map(function (l) { return l.rival_id; }));
    const utilisesAilleursSemaine = new Set(
        db.prepare('SELECT DISTINCT rival_id FROM tournoi_joueurs WHERE rival_id IS NOT NULL AND tournoi_id IN (SELECT id FROM tournois WHERE semaine = ? AND id != ?)')
            .all(semaine, tournoiId).map(function (r) { return r.rival_id; })
    );
    const candidatsRivaux = db.prepare('SELECT id FROM classement_joueurs WHERE circuit = ?').all(entree.circuit)
        .map(function (r) { return r.id; })
        .filter(function (id) { return rivauxActuelsSet.has(id) || !utilisesAilleursSemaine.has(id); })
        .sort(function (a, b) { return (rangs.get('rival:' + a) || Infinity) - (rangs.get('rival:' + b) || Infinity); });

    const retenus = retenusReels.concat(
        candidatsRivaux.slice(0, slotsRivaux).map(function (id) { return { type: 'rival', id: id, rang: rangs.get('rival:' + id) || Infinity }; })
    );

    const idsReelsRetenus = new Set(retenusReels.map(function (c) { return c.id; }));
    const idsRivauxRetenus = new Set(retenus.filter(function (c) { return c.type === 'rival'; }).map(function (c) { return c.id; }));

    // Slots dont l'occupant actuel n'est plus retenu.
    const slotsLibres = lignes.filter(function (l) {
        if (l.est_reel) return !idsReelsRetenus.has(l.player_id);
        if (l.rival_id !== null) return !idsRivauxRetenus.has(l.rival_id);
        return true; // ancien bot de secours residuel, toujours remplacable
    });

    // Retenus qui n'ont pas deja la ligne qui leur correspond.
    const dejaEnPlace = new Set();
    lignes.forEach(function (l) {
        if (l.est_reel && idsReelsRetenus.has(l.player_id)) dejaEnPlace.add('reel:' + l.player_id);
        if (l.rival_id !== null && idsRivauxRetenus.has(l.rival_id)) dejaEnPlace.add('rival:' + l.rival_id);
    });

    let curseur = 0;
    retenus.filter(function (c) { return !dejaEnPlace.has(c.type + ':' + c.id); }).forEach(function (c) {
        const slot = slotsLibres[curseur];
        curseur++;
        if (!slot) return; // ne devrait pas arriver, comptes verifies ci-dessus
        if (c.type === 'reel') {
            // .toUpperCase() sur le nom de famille (2026-09-18, coherence avec les
            // autres points d'insertion d'un vrai joueur, ex. genererEntrantsFinals) -
            // cet instantane etait le seul a stocker le nom brut tel que saisi a la
            // creation, sans la convention "Prenom NOM" du reste du site.
            db.prepare('UPDATE tournoi_joueurs SET nom = ?, nationalite = ?, niveau = ?, est_reel = 1, player_id = ?, rival_id = NULL, energie_misee = 0 WHERE id = ?')
                .run(c.data.prenom + ' ' + c.data.nom.toUpperCase(), c.data.nationalite, c.niveau, c.id, slot.id);
        } else {
            const r = db.prepare('SELECT * FROM classement_joueurs WHERE id = ?').get(c.id);
            db.prepare('UPDATE tournoi_joueurs SET nom = ?, nationalite = ?, niveau = ?, est_reel = 0, player_id = NULL, rival_id = ? WHERE id = ?')
                .run(r.nom, r.nationalite, r.niveau, r.id, slot.id);
        }
    });

    // Filet de secours ultime (roster de 200 rivaux/circuit vraiment epuise, ne
    // devrait jamais arriver en pratique) : bouche les slots encore libres avec un
    // bot plutot que de laisser une ligne orpheline.
    const estFeminin = entree.circuit === 'WTA';
    slotsLibres.slice(curseur).forEach(function (slot) {
        const lambda = genererJoueurLambda(entree.categorie, estFeminin);
        db.prepare('UPDATE tournoi_joueurs SET nom = ?, nationalite = ?, niveau = ?, est_reel = 0, player_id = NULL, rival_id = NULL, energie_misee = 0 WHERE id = ?')
            .run(lambda.nom, lambda.nationalite, lambda.niveau, slot.id);
    });

    // Si jamais un bot de secours existe, son niveau reste toujours plus faible que
    // n'importe quel vrai joueur confirme (demande explicite de l'utilisateur,
    // 2026-08-18).
    const niveauxConfirmes = retenus.filter(function (c) { return c.type === 'reel'; }).map(function (c) { return c.niveau; });
    if (niveauxConfirmes.length > 0) {
        const niveauPlancher = Math.min.apply(null, niveauxConfirmes);
        db.prepare("UPDATE tournoi_joueurs SET niveau = ? WHERE tournoi_id = ? AND est_reel = 0 AND rival_id IS NULL AND nom != 'BYE'").run(niveauPlancher, tournoiId);
    }
}

// Une inscription reelle n'est plus jamais rejetee pour "tableau complet" (liste
// d'attente illimitee, 2026-08-18) : elle est enregistree dans
// tournoi_liste_attente, puis rebalancerTournoi() decide qui occupe reellement un
// slot. La mise d'energie ne se choisit plus ici (voir POST /api/tournois/mise-
// energie), toujours 0 a l'inscription.
// Un joueur blesse peut s'inscrire a un tournoi de la semaine `semaineTournoi` des
// qu'un REPOS est planifie sur une semaine future strictement avant ce tournoi :
// ce repos le remettra "en forme" a l'entree de sa semaine, avant le tournoi
// (demande explicite de l'utilisateur, 2026-11-11). Les lignes de `plannings`
// sont supprimees des leur consommation, donc seules les semaines futures y sont.
function reposPlanifieAvant(playerId, semaineTournoi) {
    const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    return !!db.prepare("SELECT 1 FROM plannings WHERE player_id = ? AND action = 'repos' AND semaine > ? AND semaine < ?")
        .get(playerId, etat.semaine_actuelle, semaineTournoi);
}

// Trace permanente d'une tentative d'inscription/desinscription ou d'un coeur pose/
// retire (table inscription_historique, database.js - 2026-11-12). Ne doit JAMAIS
// faire echouer l'action tracee : toute erreur d'ecriture est juste loggee.
function tracerInscription(playerId, userId, calendrierId, semaine, action, source, resultat) {
    try {
        db.prepare(`INSERT INTO inscription_historique (player_id, user_id, calendrier_id, semaine, action, source, resultat, horodatage)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(playerId != null ? Number(playerId) : null, userId != null ? userId : null, calendrierId || null,
                semaine != null ? Number(semaine) : null, action, source, resultat || 'ok', new Date().toISOString());
    } catch (e) {
        console.error('[inscription_historique] echec de la trace :', e.message);
    }
}

// Enveloppe res.json d'une route pour tracer son issue (succes ou message d'erreur
// renvoye), quel que soit le "return" emprunte - evite d'oublier une sortie.
// `infos()` est rappelee au moment de la reponse, pour lire les valeurs connues
// a ce moment-la (ex. calendrier_id/semaine du tournoi pour une desinscription).
function tracerReponse(res, infos) {
    const jsonOriginal = res.json.bind(res);
    res.json = function (body) {
        const i = infos();
        tracerInscription(i.playerId, i.userId, i.calendrierId, i.semaine, i.action, 'manuel',
            body && body.error ? body.error : 'ok');
        return jsonOriginal(body);
    };
}

// Semaine absolue REELLE du tournoi vise par un coeur "Programmer l'inscription"
// (tournoi_favoris.semaine est figee au moment du clic et n'a jamais ete recalee par
// les changements de calendrier) - meme calcul que l'auto-inscription. null si la
// semaine stockee ne tombe meme plus sur une semaine de tournoi.
function semaineCibleFavori(favori) {
    const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === favori.calendrier_id; });
    const phase = phaseDeSemaine(favori.semaine);
    if (!entree || phase.type !== 'tournoi') return null;
    return favori.semaine + (entree.semaine_debut - phase.positionSemaine);
}

// Recale en base chaque coeur dont la semaine stockee n'est plus celle de son tournoi
// (2026-11-19, bug signale par le coach de Koga : desinscrite 3 fois de Roland-Garros,
// reinscrite a chaque passage de semaine). Un coeur decale etait INVISIBLE sur le
// calendrier (cherche a la semaine exacte), JAMAIS supprime par la desinscription
// (idem), mais toujours reinscrit par l'auto-inscription (qui, elle, recalait). Si le
// coach a deja un autre coeur sur la semaine cible (contrainte UNIQUE player/semaine),
// le coeur decale est supprime : c'est le coeur visible qui fait foi.
function realignerFavoris() {
    let recales = 0, supprimes = 0;
    db.prepare('SELECT id, player_id, calendrier_id, semaine FROM tournoi_favoris').all().forEach(function (f) {
        const cible = semaineCibleFavori(f);
        if (cible === null || cible === f.semaine) return;
        const conflit = db.prepare('SELECT id FROM tournoi_favoris WHERE player_id = ? AND semaine = ? AND id != ?').get(f.player_id, cible, f.id);
        if (conflit) {
            db.prepare('DELETE FROM tournoi_favoris WHERE id = ?').run(f.id);
            supprimes++;
        } else {
            db.prepare('UPDATE tournoi_favoris SET semaine = ? WHERE id = ?').run(cible, f.id);
            recales++;
        }
        console.log('[realigner_favoris] joueur ' + f.player_id + ', ' + f.calendrier_id + ' : semaine ' + f.semaine + ' -> ' + cible + (conflit ? ' (supprime, autre coeur deja sur cette semaine)' : ''));
    });
    if (recales || supprimes) console.log('[realigner_favoris] ' + recales + ' coeur(s) recale(s), ' + supprimes + ' supprime(s)');
}

// Retire l'inscription (confirmee ou en liste d'attente) d'un joueur a un tournoi
// encore ouvert, rebalance le tableau et retire le coeur "Programmer l'inscription"
// correspondant. Partage par /api/tournois/desinscription et la desinscription
// forcee d'un joueur blesse sans repos (desinscrireBlesseSansRepos).
function retirerInscriptionTournoi(playerId, tournoi) {
    db.prepare('DELETE FROM tournoi_liste_attente WHERE calendrier_id = ? AND semaine = ? AND player_id = ?').run(tournoi.calendrier_id, tournoi.semaine, playerId);
    const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === tournoi.calendrier_id; });
    rebalancerTournoi(tournoi.id, entree, tournoi.semaine);
    // Sans ca, la semaine restait affichee verrouillee "Tournoi vise" sur la
    // planification malgre la desinscription, ET l'inscription automatique retentee
    // chaque semaine (voir executerAvancementSemaine) re-inscrivait le joueur malgre
    // lui des le prochain changement de semaine (bug signale par l'utilisateur, 2026-09-22).
    // Tout coeur de CE tournoi pour ce joueur, y compris un coeur dont la semaine
    // stockee est decalee (cf. realignerFavoris) - avant le 2026-11-19, seul le coeur
    // pile a la semaine du tournoi etait supprime, un coeur decale survivait et
    // reinscrivait le joueur a chaque passage de semaine.
    db.prepare('SELECT id, calendrier_id, semaine FROM tournoi_favoris WHERE player_id = ? AND calendrier_id = ?').all(playerId, tournoi.calendrier_id)
        .forEach(function (f) {
            if (f.semaine === tournoi.semaine || semaineCibleFavori(f) === tournoi.semaine) {
                db.prepare('DELETE FROM tournoi_favoris WHERE id = ?').run(f.id);
            }
        });
}

// Joueur blesse dont le repos vient d'etre annule (remplace par un autre ordre ou
// efface) : il est obligatoirement desinscrit de chacun de ses tournois des 5
// prochaines semaines qui n'est plus precede d'aucun repos planifie (2026-11-11).
// Seuls les tournois encore ouverts aux inscriptions sont concernes (un tableau
// deja tire ne peut de toute facon pas etre precede d'un repos futur). Renvoie
// les noms des tournois retires, pour prevenir le coach.
function desinscrireBlesseSansRepos(playerId) {
    const player = db.prepare('SELECT condition FROM players WHERE id = ?').get(playerId);
    if (!player || player.condition !== 'blesse') return [];
    const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    const tournois = db.prepare(`
        SELECT t.* FROM tournoi_liste_attente tla
        JOIN tournois t ON t.calendrier_id = tla.calendrier_id AND t.semaine = tla.semaine
        WHERE tla.player_id = ? AND tla.semaine > ? AND tla.semaine <= ? AND t.statut = 'inscriptions'
        ORDER BY t.semaine
    `).all(playerId, etat.semaine_actuelle, etat.semaine_actuelle + 5);
    const retires = [];
    tournois.forEach(function (t) {
        if (reposPlanifieAvant(playerId, t.semaine)) return;
        retirerInscriptionTournoi(playerId, t);
        tracerInscription(playerId, null, t.calendrier_id, t.semaine, 'desinscription', 'blesse_sans_repos', 'ok');
        retires.push(t.nom);
    });
    return retires;
}

function inscrireJoueurAuTournoi(userId, player, entree, semaine) {
    // Un joueur blesse est contraint de declarer forfait pour les tournois a venir
    // (regle du PDF) : pas de nouvelle inscription tant que la condition n'est pas
    // revenue a "en_forme"... SAUF si un repos est deja planifie avant ce tournoi
    // (2026-11-11, voir reposPlanifieAvant).
    if (player.condition === 'blesse' && !reposPlanifieAvant(player.id, semaine)) {
        return { error: 'Ce joueur est blesse : il faut d abord planifier un repos sur une semaine avant ce tournoi pour pouvoir s y inscrire.' };
    }

    // Le tournoi est un objet GLOBAL partage par tous les coachs : le pool peut deja
    // exister (cree a l'ouverture des inscriptions S-5, ou par un autre coach deja
    // inscrit) independamment de ce joueur precis.
    const dejaInscrit = db.prepare('SELECT * FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(entree.id, semaine);

    if (dejaInscrit) {
        const dejaEnListe = db.prepare('SELECT 1 FROM tournoi_liste_attente WHERE calendrier_id = ? AND semaine = ? AND player_id = ?').get(entree.id, semaine, player.id);
        if (dejaEnListe) {
            return { error: 'Deja inscrit a ce tournoi.' };
        }
        if (dejaInscrit.statut !== 'inscriptions') {
            return { error: 'Les inscriptions sont fermees pour ce tournoi (le tableau a deja ete tire).' };
        }
    }

    const autreTournoiCetteSemaine = db.prepare(`
        SELECT 1 FROM tournoi_liste_attente WHERE semaine = ? AND player_id = ? AND calendrier_id != ?
    `).get(semaine, player.id, entree.id);
    if (autreTournoiCetteSemaine) {
        return { error: 'Ce joueur est deja inscrit a un autre tournoi cette semaine-la.' };
    }

    // Assure l'existence du pool partage (le cree si personne, coach ou lambda, n'y
    // est encore jamais entre) avant d'enregistrer l'inscription.
    const tournoiId = dejaInscrit ? dejaInscrit.id : creerTournoi(entree, semaine);
    db.prepare('INSERT OR IGNORE INTO tournoi_liste_attente (calendrier_id, semaine, player_id) VALUES (?, ?, ?)').run(entree.id, semaine, player.id);
    rebalancerTournoi(tournoiId, entree, semaine);

    return { tournoiId };
}

app.post('/api/tournois/inscription', (req, res) => {
    try {
        const { playerId, calendrierId, semaine } = req.body;
        // Trace de CHAQUE tentative, reussie ou refusee (2026-11-12).
        tracerReponse(res, function () {
            return { playerId, userId: req.userId, calendrierId, semaine, action: 'inscription' };
        });

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        if (player.statut !== 'valide') {
            return res.status(400).json({ error: 'Ce joueur doit d abord etre valide par l administrateur.' });
        }
        if (aDesPertesDispositionsEnAttente(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de disposition a retirer.' });
        }
        if (aDesCompetencesARepartir(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de competences de la moulinette.' });
        }
        if (player.points_energie < 1) {
            return res.status(400).json({ error: 'Ce joueur n a plus de points d energie : impossible de s inscrire (cout fixe de 1 PE par participation).' });
        }

        const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === calendrierId; });
        if (!entree) {
            return res.status(400).json({ error: 'Tournoi introuvable dans le calendrier.' });
        }
        if (entree.circuit !== (player.type === 'joueur' ? 'ATP' : 'WTA')) {
            return res.status(400).json({ error: 'Ce tournoi n est pas sur le circuit de ce joueur.' });
        }

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        if (semaine <= etat.semaine_actuelle || semaine > etat.semaine_actuelle + 5) {
            return res.status(400).json({ error: 'Ce tournoi n est pas (ou plus) ouvert aux inscriptions.' });
        }

        // La mise d energie ne se choisit plus ici : elle se regle sur la page
        // planification, juste a cote des styles de jeu, tant que le tournoi n a pas
        // commence (voir POST /api/tournois/mise-energie). L inscription demarre donc
        // toujours a 0.
        const resultat = inscrireJoueurAuTournoi(req.userId, player, entree, semaine);
        if (resultat.error) {
            return res.status(409).json({ error: resultat.error });
        }

        res.json({ success: true, tournoiId: resultat.tournoiId });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/tournois/favori', (req, res) => {
    try {
        const { playerId, calendrierId, semaine } = req.body;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        if (aDesPertesDispositionsEnAttente(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de disposition a retirer.' });
        }
        if (aDesCompetencesARepartir(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de competences de la moulinette.' });
        }

        const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === calendrierId; });
        if (!entree) {
            return res.status(400).json({ error: 'Tournoi introuvable dans le calendrier.' });
        }

        const existant = db.prepare('SELECT id, calendrier_id FROM tournoi_favoris WHERE player_id = ? AND semaine = ?').get(playerId, semaine);
        if (existant && existant.calendrier_id === calendrierId) {
            db.prepare('DELETE FROM tournoi_favoris WHERE id = ?').run(existant.id);
            tracerInscription(playerId, req.userId, calendrierId, semaine, 'favori_retire', 'manuel', 'ok');
            return res.json({ success: true, favori: false });
        }

        db.prepare(`
            INSERT INTO tournoi_favoris (player_id, calendrier_id, semaine) VALUES (?, ?, ?)
            ON CONFLICT(player_id, semaine) DO UPDATE SET calendrier_id = excluded.calendrier_id
        `).run(playerId, calendrierId, semaine);
        // Un coeur pose sur un AUTRE tournoi de la meme semaine remplace l'ancien.
        if (existant) tracerInscription(playerId, req.userId, existant.calendrier_id, semaine, 'favori_retire', 'manuel', 'remplace par ' + calendrierId);
        tracerInscription(playerId, req.userId, calendrierId, semaine, 'favori_ajoute', 'manuel', 'ok');

        res.json({ success: true, favori: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/tournois/desinscription', (req, res) => {
    try {
        const { playerId, tournoiId } = req.body;
        // Trace de CHAQUE tentative (2026-11-12) ; calendrier/semaine lus au moment de
        // la reponse, une fois le tournoi retrouve.
        let tournoiTrace = null;
        tracerReponse(res, function () {
            return { playerId, userId: req.userId, calendrierId: tournoiTrace ? tournoiTrace.calendrier_id : 'tournoi#' + tournoiId,
                semaine: tournoiTrace ? tournoiTrace.semaine : null, action: 'desinscription' };
        });

        // Le tournoi lui-meme est partage (plus de user_id/player_id dessus) :
        // l'ownership passe par le joueur (players.user_id) + sa ligne d'inscription
        // reelle (tournoi_joueurs.player_id/est_reel) dans ce tournoi precis.
        const player = db.prepare('SELECT id FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        if (aDesPertesDispositionsEnAttente(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de disposition a retirer.' });
        }
        if (aDesCompetencesARepartir(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de competences de la moulinette.' });
        }
        const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
        tournoiTrace = tournoi || null;
        if (!tournoi) {
            return res.status(404).json({ error: 'Inscription introuvable.' });
        }
        if (tournoi.statut !== 'inscriptions') {
            return res.status(400).json({ error: 'Le tableau de ce tournoi est deja tire, impossible de se desinscrire.' });
        }

        const inscription = db.prepare('SELECT id FROM tournoi_liste_attente WHERE calendrier_id = ? AND semaine = ? AND player_id = ?').get(tournoi.calendrier_id, tournoi.semaine, playerId);
        if (!inscription) {
            return res.status(400).json({ error: 'Ce joueur n est pas inscrit a ce tournoi.' });
        }

        // Retire l'inscription (confirmee ou en liste d'attente), puis rebalancerTournoi
        // se charge de tout : si ce joueur occupait un slot dans le tableau, il revient
        // lambda et un inscrit mieux classe encore en attente prend sa place le cas
        // echeant. Retire aussi le coeur "Programmer l'inscription" de ce tournoi.
        retirerInscriptionTournoi(playerId, tournoi);

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Styles interdits pour un tournoi OU une rencontre de Coupe Davis/Fed Cup donne(e) :
// l'ensemble (sans doublon, "aucun" exclu) de tous les styles utilises a
// l'evenement PRECEDENT joue par ce joueur CETTE MEME SAISON (le plus recent par
// semaine, strictement avant `semaineActuelle` mais pas avant la Pre-saison en
// cours) - une rencontre de Coupe Davis/Fed Cup compte desormais comme un
// tournoi pour cette restriction, dans les 2 sens (demande explicite de
// l'utilisateur, 2026-08-26 : "la CD/FC compte comme un tournoi"). Une nouvelle
// saison repart avec tous les styles disponibles (demande explicite,
// 2026-08-24). Pas de restriction a l'interieur d'un meme tournoi/d'une meme
// rencontre : on peut tres bien garder le meme style partout, y compris
// consecutif (simple aller ET retour d'une meme rencontre CD/FC par exemple).
function stylesInterditsEvenementPrecedent(playerId, semaineActuelle) {
    const positionSaisonBrute = ((semaineActuelle - 1) % LONGUEUR_SAISON) + 1;
    const debutSaison = semaineActuelle - positionSaisonBrute + 2;

    const dernierTournoi = db.prepare(`
        SELECT t.semaine AS semaine, tj.style_choisi AS styles
        FROM tournois t
        JOIN tournoi_joueurs tj ON tj.tournoi_id = t.id AND tj.player_id = ? AND tj.est_reel = 1
        WHERE t.semaine < ? AND t.semaine > ?
        ORDER BY t.semaine DESC
        LIMIT 1
    `).get(playerId, semaineActuelle, debutSaison);
    // Un tournoi joue SANS styles valides compte comme "aucun style" : il n'interdit
    // rien au suivant (2026-11-25, demande explicite de l'utilisateur - avant, il etait
    // saute et c'etait le tournoi d'avant qui imposait ses styles).

    const player = db.prepare('SELECT nationalite, type FROM players WHERE id = ?').get(playerId);
    let dernierTie = null;
    if (player) {
        const circuit = player.type === 'joueur' ? 'ATP' : 'WTA';
        dernierTie = db.prepare(`
            SELECT ce.id AS tieId, ce.semaine AS semaine
            FROM coupe_equipes ce
            WHERE ce.circuit = ? AND (ce.nation_domicile = ? OR ce.nation_exterieur = ?)
              AND ce.semaine < ? AND ce.semaine > ?
              AND EXISTS (SELECT 1 FROM coupe_styles cs WHERE cs.coupe_equipe_id = ce.id AND cs.player_id = ?)
            ORDER BY ce.semaine DESC
            LIMIT 1
        `).get(circuit, player.nationalite, player.nationalite, semaineActuelle, debutSaison, playerId);
    }

    if (!dernierTournoi && !dernierTie) return [];
    // Le plus RECENT des 2 (semaine la plus proche de semaineActuelle) l'emporte -
    // c'est lui, et lui seul, qui interdit ses propres styles.
    if (dernierTie && (!dernierTournoi || dernierTie.semaine > dernierTournoi.semaine)) {
        const lignes = db.prepare('SELECT style FROM coupe_styles WHERE coupe_equipe_id = ? AND player_id = ?').all(dernierTie.tieId, playerId);
        return Array.from(new Set(lignes.map(function (r) { return r.style; }).filter(function (s) { return s !== 'aucun'; })));
    }
    let stylesPrecedents = [];
    try { stylesPrecedents = JSON.parse(dernierTournoi.styles || '[]'); } catch (e) { stylesPrecedents = []; }
    return Array.from(new Set(stylesPrecedents.filter(function (s) { return s !== 'aucun'; })));
}

// Joueur exempte (bye) au 1er tour d'un tableau a elimination directe : la case
// voisine de la sienne au 1er tour (positions 0-1, 2-3...) est un BYE. Les byes
// n'existent qu'au 1er tour (tirerAuSort). Jamais en phase de poules.
function estExempteTour1(tournoi, positionTableau) {
    if (tournoi.format === 'poules' || positionTableau === null || positionTableau === undefined) return false;
    return !!db.prepare("SELECT 1 FROM tournoi_joueurs WHERE tournoi_id = ? AND position_tableau = ? AND nom = 'BYE'").get(tournoi.id, positionTableau ^ 1);
}

app.post('/api/tournois/style', (req, res) => {
    try {
        const { playerId, tournoiId, styles } = req.body;

        if (!Array.isArray(styles) || styles.length === 0) {
            return res.status(400).json({ error: 'Liste de styles invalide.' });
        }
        if (!styles.every(function (s) { return STYLES_JEU.includes(s); })) {
            return res.status(400).json({ error: 'Un des styles de jeu choisis est invalide.' });
        }

        const player = db.prepare('SELECT id FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        if (aDesPertesDispositionsEnAttente(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de disposition a retirer.' });
        }
        if (aDesCompetencesARepartir(playerId)) {
            return res.status(400).json({ error: 'Il faut d abord repartir les points de competences de la moulinette.' });
        }
        const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
        if (!tournoi) {
            return res.status(404).json({ error: 'Tournoi introuvable.' });
        }
        if (tournoi.statut !== 'a_venir') {
            return res.status(400).json({ error: 'Les styles de jeu ne peuvent etre choisis qu une fois le tableau tire, et avant le debut du tournoi.' });
        }

        const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === tournoi.calendrier_id; });
        const labelsAttendus = calculerLabelsTours(entree.taille_tableau, tournoi.format);
        if (styles.length !== labelsAttendus.length) {
            return res.status(400).json({ error: 'Il faut choisir exactement un style pour chacun des ' + labelsAttendus.length + ' tours possibles de ce tournoi.' });
        }

        const ligneReelle = db.prepare('SELECT id, style_choisi, position_tableau FROM tournoi_joueurs WHERE tournoi_id = ? AND player_id = ? AND est_reel = 1').get(tournoiId, playerId);
        if (!ligneReelle) {
            return res.status(400).json({ error: 'Ce joueur n est pas inscrit a ce tournoi.' });
        }
        // Tour exempte (bye) : aucun match, donc aucun style - force a "aucun" quoi que
        // le client envoie (l'appli mobile ne connait pas encore toursBye).
        if (estExempteTour1(tournoi, ligneReelle.position_tableau)) styles[0] = 'aucun';

        const stylesInterdits = stylesInterditsEvenementPrecedent(playerId, tournoi.semaine);
        if (styles.some(function (s) { return stylesInterdits.includes(s); })) {
            return res.status(400).json({ error: 'Impossible d utiliser un style deja utilise au tournoi ou a la rencontre de Coupe Davis/Fed Cup precedent(e).' });
        }
        // Sens inverse (2026-11-25) : un tournoi sans styles ne bloque plus le suivant ;
        // si le tournoi SUIVANT a deja ses styles, ce tournoi-ci ne peut pas les reprendre
        // (sinon : T3 en Prudence choisi d'abord, puis T2 en Prudence = 2 de suite).
        const suivant = db.prepare(`
            SELECT t.semaine AS semaine, tj.style_choisi AS styles
            FROM tournois t
            JOIN tournoi_joueurs tj ON tj.tournoi_id = t.id AND tj.player_id = ? AND tj.est_reel = 1
            WHERE t.semaine > ? AND t.semaine <= ? AND t.id <> ?
            ORDER BY t.semaine ASC
            LIMIT 1
        `).get(playerId, tournoi.semaine, tournoi.semaine - (((tournoi.semaine - 1) % LONGUEUR_SAISON) + 1) + LONGUEUR_SAISON, tournoi.id);
        if (suivant && suivant.styles) {
            let stylesSuivant = [];
            try { stylesSuivant = JSON.parse(suivant.styles).filter(function (s) { return s !== 'aucun'; }); } catch (e) { stylesSuivant = []; }
            const repris = styles.filter(function (s) { return s !== 'aucun' && stylesSuivant.includes(s); });
            if (repris.length > 0) {
                return res.status(400).json({ error: 'Impossible : le style ' + repris[0] + ' est deja choisi pour ton tournoi suivant, deux tournois de suite ne peuvent pas avoir le meme style.' });
            }
        }

        if (ligneReelle.style_choisi) {
            const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;

            // Verrouille des que la semaine de DEBUT du tournoi commence, y compris pour
            // les tournois 2 semaines (7 tours, GC/M1000 96) : avant, leurs tours de la
            // 2e semaine (3-6) restaient modifiables jusqu'a leur propre semaine, permettant
            // de changer le style en cours de route une fois le tournoi deja entame -
            // desormais un seul verrou global, comme les tournois classiques (demande
            // explicite de l'utilisateur, 2026-08-20).
            if (semaineActuelle >= tournoi.semaine) {
                return res.status(400).json({ error: 'Les styles de ce tournoi ne sont plus modifiables une fois sa semaine commencee.' });
            }
        }

        db.prepare('UPDATE tournoi_joueurs SET style_choisi = ? WHERE id = ?').run(JSON.stringify(styles), ligneReelle.id);

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/tournois/style-en-attente/:playerId', (req, res) => {
    try {
        const { playerId } = req.params;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;

        // TOUS les tournois "a_venir" (tableau deja tire) ou ce joueur est engage, pas
        // seulement le premier : le tableau du PROCHAIN tournoi peut deja etre tire
        // (S-1) alors que le joueur est encore engage dans le tournoi en cours, et les
        // 2 doivent pouvoir etre planifies en meme temps (demande explicite de
        // l'utilisateur, 2026-08-20 - avant, le 2e restait invisible jusqu'a la fin du
        // 1er). La semaine >= semaine_actuelle exclut toute ligne orpheline restee
        // bloquee en 'a_venir' tres loin dans le passe.
        const tournois = db.prepare(`
            SELECT tournois.*
            FROM tournois
            JOIN tournoi_joueurs ON tournoi_joueurs.tournoi_id = tournois.id
            WHERE tournois.statut = 'a_venir' AND tournois.semaine >= ?
              AND tournoi_joueurs.player_id = ? AND tournoi_joueurs.est_reel = 1
            ORDER BY tournois.semaine ASC
        `).all(semaineActuelle, playerId);

        const resultat = tournois.map(function (tournoi) {
            const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === tournoi.calendrier_id; });
            const labelsTours = calculerLabelsTours(entree.taille_tableau, tournoi.format);

            const ligneReelle = db.prepare('SELECT style_choisi, energie_misee, position_tableau FROM tournoi_joueurs WHERE tournoi_id = ? AND player_id = ? AND est_reel = 1').get(tournoi.id, playerId);
            let stylesActuels = [];
            try { stylesActuels = JSON.parse(ligneReelle.style_choisi || '[]'); } catch (e) { stylesActuels = []; }

            // Exempte (bye) au 1er tour : son adversaire de 1er tour (case voisine du
            // tableau, positions 0-1, 2-3...) est un BYE. joueur.html affiche alors ce
            // tour grise "BYE" et envoie "aucun" pour lui (2026-11-19, demande de
            // l'utilisateur, avec la correction du decalage des styles apres un bye).
            const exempteTour1 = estExempteTour1(tournoi, ligneReelle.position_tableau);

            const stylesInterdits = stylesInterditsEvenementPrecedent(playerId, tournoi.semaine);

            return {
                tournoi: { id: tournoi.id, nom: tournoi.nom, calendrierId: tournoi.calendrier_id, semaine: tournoi.semaine, positionSemaine: positionSemaineAffichee(tournoi.semaine), tour_actuel: tournoi.tour_actuel },
                // Verrouille des que la semaine de DEBUT du tournoi commence (meme regle
                // que /api/tournois/style, cf. juste en dessous) - remplace tour_actuel > 0
                // cote frontend, qui restait faux tant qu'aucun tour n'avait encore ete
                // simule cette semaine-la.
                verrouille: semaineActuelle >= tournoi.semaine,
                labelsTours,
                toursBye: exempteTour1 ? [0] : [],
                stylesActuels,
                stylesInterdits,
                energieMiseeActuelle: ligneReelle.energie_misee || 0,
                plafondMiseEnergie: PLAFOND_MISE_ENERGIE[String(entree.categorie)] || 0
            };
        });

        res.json({ success: true, tournois: resultat, pointsEnergieDisponibles: player.points_energie });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Prochain match de MON joueur dans chaque tableau tire ou il est encore en lice
// (2026-12-26, demande explicite de l'utilisateur : bloc « Prochain match » de « Mes
// joueurs » sur /abcef/). Meme appariement que simulerUnTour : les joueurs encore en
// lice, ranges par position, jouent 2 par 2 (0-1, 2-3...). Rien sur le niveau ni le
// style de l'adversaire (regle absolue) : nom, drapeau, classement, coach, lien fiche.
function prochainsMatchs(player) {
    const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
    const circuit = player.type === 'joueur' ? 'ATP' : 'WTA';
    const tournois = db.prepare(`
        SELECT tournois.* FROM tournois
        JOIN tournoi_joueurs ON tournoi_joueurs.tournoi_id = tournois.id
        WHERE tournois.statut = 'a_venir' AND tournois.semaine >= ? AND tournois.semaine <= ?
          AND tournoi_joueurs.player_id = ? AND tournoi_joueurs.est_reel = 1 AND tournoi_joueurs.tour_elimine IS NULL
        ORDER BY tournois.semaine ASC
    `).all(semaineActuelle - 1, semaineActuelle + 1, player.id);
    const matchs = [];
    tournois.forEach(function (t) {
        const base = { tournoiId: t.id, tournoiNom: t.nom, calendrierId: t.calendrier_id, semaine: t.semaine, positionSemaine: positionSemaineAffichee(t.semaine) };
        if (t.format === 'poules') { matchs.push(Object.assign(base, { tour: 'Phase de poules', poules: true })); return; }
        const vivants = db.prepare('SELECT * FROM tournoi_joueurs WHERE tournoi_id = ? AND tour_elimine IS NULL ORDER BY position_tableau').all(t.id);
        const i = vivants.findIndex(function (v) { return v.est_reel === 1 && v.player_id === player.id; });
        if (i < 0 || vivants.length < 2) return;
        const tour = ROUND_LABELS[vivants.length] || (vivants.length + 'e de finale');
        const a = vivants[i ^ 1];
        if (!a || a.nom === 'BYE') {
            // exempte de ce tour : il affrontera le vainqueur du match voisin
            const suivant = ROUND_LABELS[vivants.length / 2] || ((vivants.length / 2) + 'e de finale');
            matchs.push(Object.assign(base, { tour: suivant, exempte: tour, adversaire: null }));
            return;
        }
        const cle = a.player_id ? 'joueur:' + a.player_id : (a.rival_id ? 'rival:' + a.rival_id : null);
        let coach = null;
        if (a.player_id) { const p = db.prepare('SELECT user_id FROM players WHERE id = ?').get(a.player_id); coach = p ? nomCoach(p.user_id) : null; }
        matchs.push(Object.assign(base, { tour, adversaire: {
            nom: a.nom, drapeau: drapeau(a.nationalite), nationalite: a.nationalite,
            // dernier classement photographie (la semaine en cours peut ne pas l'etre encore)
            classement: cle ? ((db.prepare('SELECT rang FROM classement_historique WHERE cle = ? AND circuit = ? AND semaine <= ? ORDER BY semaine DESC LIMIT 1').get(cle, circuit, semaineActuelle) || {}).rang || null) : null,
            playerId: a.player_id || null, rivalId: a.rival_id || null, coach
        } }));
    });
    return matchs;
}
app.get('/api/joueur/prochains-matchs/:playerId', (req, res) => {
    try {
        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(req.params.playerId, req.userId);
        if (!player) return res.status(404).json({ error: 'Joueur introuvable.' });
        res.json({ success: true, matchs: prochainsMatchs(player) });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});
// Face-a-face de /abcef/ (2027-01-01) : prochain match de chacun de mes joueurs, le plus proche d'abord.
app.get('/api/nouveautes/mon-duel', (req, res) => {
    try {
        const duels = db.prepare("SELECT * FROM players WHERE user_id = ? AND statut = 'valide'").all(req.userId).map(function (p) {
            const m = prochainsMatchs(p).find(function (x) { return x.adversaire; });
            return m ? { joueur: p.id, tournoi: m.tournoiNom, tour: m.tour, semaine: m.semaine, quand: dateProchainTour(m.tournoiId), adversaire: m.adversaire } : null;
        }).filter(Boolean).sort(function (a, b) { return a.quand - b.quand; });
        res.json({ duels });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Erreur serveur.' }); }
});
function dateProchainTour(tournoiId) {
    const t = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
    const deuxSemaines = t.taille_tableau > 64, suite = deuxSemaines && t.tour_actuel >= 3;
    const heures = !deuxSemaines ? CRENEAUX_TOUR_1_SEMAINE[t.tour_actuel] : suite ? CRENEAUX_TOUR_2_SEMAINES_S2[t.tour_actuel - 3] : CRENEAUX_TOUR_2_SEMAINES_S1[t.tour_actuel];
    return nouveautes.ancre(t.semaine + (suite ? 1 : 0)).getTime() + (heures || 0) * 3600 * 1000;
}
app.get('/api/nouveautes/rival/:id', (req, res) => {
    try { res.json(nouveautes.rival(Number(req.params.id))); }
    catch (err) { console.error(err); res.status(500).json({ error: 'Erreur serveur.' }); }
});

// Reglage de la mise d energie, deplace sur la page planification (juste a cote des
// styles de jeu) plutot qu a l inscription : librement modifiable tant que le
// tournoi n a pas commence (tour_actuel === 0), verrouille ensuite - la mise
// s applique a la totalite du tournoi, pas tour par tour, donc pas de logique de
// re-choix partiel comme pour les styles des tournois 7 tours.
app.post('/api/tournois/mise-energie', (req, res) => {
    try {
        const { playerId, tournoiId, energieMisee } = req.body;

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }
        const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
        if (!tournoi) {
            return res.status(404).json({ error: 'Tournoi introuvable.' });
        }
        // Meme regle que les styles de jeu : modifiable tant que la semaine en cours
        // n'a pas atteint celle du tournoi, verrouillee des que la semaine change pour
        // y entrer (executerAvancementSemaine), meme si le 1er tour n'est pas encore simule.
        const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
        if (tournoi.statut !== 'a_venir' || semaineActuelle >= tournoi.semaine) {
            return res.status(400).json({ error: 'La mise d energie ne peut plus etre modifiee, la semaine du tournoi a deja commence.' });
        }

        const ligneReelle = db.prepare('SELECT id FROM tournoi_joueurs WHERE tournoi_id = ? AND player_id = ? AND est_reel = 1').get(tournoiId, playerId);
        if (!ligneReelle) {
            return res.status(400).json({ error: 'Ce joueur n est pas inscrit a ce tournoi.' });
        }

        const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === tournoi.calendrier_id; });
        const plafondCategorie = PLAFOND_MISE_ENERGIE[String(entree.categorie)] || 0;
        const miseDemandee = Math.floor(Number(energieMisee) || 0);
        if (miseDemandee < 0 || miseDemandee > plafondCategorie) {
            return res.status(400).json({ error: 'La mise d energie doit etre comprise entre 0 et ' + plafondCategorie + ' pour ce tournoi.' });
        }
        if (miseDemandee > player.points_energie) {
            return res.status(400).json({ error: 'Ce joueur n a pas assez de points d energie pour cette mise.' });
        }

        db.prepare('UPDATE tournoi_joueurs SET energie_misee = ? WHERE id = ?').run(miseDemandee, ligneReelle.id);

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/tournois/fiche/:calendrierId', (req, res) => {
    try {
        const { calendrierId } = req.params;
        const { semaine } = req.query;
        let { playerId } = req.query;
        const userId = req.userId;

        const entree = CALENDRIER_TOURNOIS.find(function (t) { return t.id === calendrierId; });
        if (!entree) {
            return res.status(404).json({ error: 'Tournoi introuvable dans le calendrier.' });
        }

        // Lien sans playerId (articles de Presse, en-tetes de tournoi des derniers
        // matchs d'une fiche joueur...) : on prend le personnage du visiteur sur le
        // circuit du tournoi - avant, la page renvoyait directement au Calendrier
        // (bug signale par l'utilisateur, 2026-10-04).
        if (!playerId || playerId === 'null' || playerId === 'undefined') {
            const monPerso = db.prepare('SELECT id FROM players WHERE user_id = ? AND type = ?').get(userId, entree.circuit === 'ATP' ? 'joueur' : 'joueuse');
            playerId = monPerso ? monPerso.id : null;
        }

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, userId);
        if (!player) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }

        const semaineNum = parseInt(semaine, 10);
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const bareme = BAREME_POINTS[entree.bareme] || [];

        const instanceRow = db.prepare('SELECT * FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(calendrierId, semaineNum);
        // Vrai si confirme dans le tableau (tournoi_joueurs, seule source qui survit
        // au tirage au sort - la liste d'attente est videe a ce moment-la) OU encore en
        // liste d'attente (tant que le tableau n'a pas ete tire).
        const estInscrit = (!!instanceRow && !!db.prepare('SELECT 1 FROM tournoi_joueurs WHERE tournoi_id = ? AND player_id = ? AND est_reel = 1').get(instanceRow.id, playerId))
            || !!db.prepare('SELECT 1 FROM tournoi_liste_attente WHERE calendrier_id = ? AND semaine = ? AND player_id = ?').get(calendrierId, semaineNum, playerId);

        let instance = null;
        if (instanceRow) {
            const rangs = calculerRangsLiveGlobal(entree.circuit);
            const rangsRace = calculerRangsRaceGlobal(entree.circuit);
            function rangDe(table, rivalId, estReel, playerId) {
                if (rivalId) return table.get('rival:' + rivalId) || null;
                if (estReel) return table.get('joueur:' + playerId) || null;
                return null;
            }

            const joueurs = db.prepare(`
                SELECT tj.*, p.user_id AS coach_user_id
                FROM tournoi_joueurs tj
                LEFT JOIN players p ON p.id = tj.player_id
                WHERE tj.tournoi_id = ?
                ORDER BY tj.position_tableau
            `).all(instanceRow.id);
            // Classement affiche une fois le tableau tire : celui du moment du tirage
            // (tournoi_joueurs.rang_tirage, fige par tirerAuSort), pas celui du jour
            // (demande utilisateur, 2026-12-29). Tableau tire avant ce changement : on
            // reprend la photo hebdomadaire d'avant le tirage (classement_historique de
            // la semaine S-2, le tirage se fait a l'entree en S-1, avant les resultats de
            // S-1), a defaut le classement du jour, et on le fige au passage.
            const tableauTire = instanceRow.statut !== 'inscriptions';
            const majRangTirage = db.prepare('UPDATE tournoi_joueurs SET rang_tirage = ? WHERE id = ?');
            const rangParTj = new Map();
            joueurs.forEach(function (j) {
                j.drapeau = drapeau(j.nationalite);
                j.rang = rangDe(rangs, j.rival_id, j.est_reel, j.player_id);
                if (tableauTire && j.nom !== 'BYE') {
                    if (j.rang_tirage == null) {
                        const cle = j.rival_id ? 'rival:' + j.rival_id : (j.est_reel ? 'joueur:' + j.player_id : null);
                        const r = classementALaSemaine(entree.circuit, cle, instanceRow.semaine - 2) || j.rang;
                        if (r) { j.rang_tirage = r; majRangTirage.run(r, j.id); }
                    }
                    j.rang = j.rang_tirage || null;
                }
                rangParTj.set(j.id, j.rang);
                j.rangRace = rangDe(rangsRace, j.rival_id, j.est_reel, j.player_id);
                j.coachNom = j.est_reel ? nomCoach(j.coach_user_id) : null;
            });
            // Style de jeu choisi et mise d'energie : confidentiels avant le match (un
            // coach ne doit pas pouvoir preparer son match en connaissant a l'avance le
            // style/la mise de l'adversaire) - "SELECT tj.*" ci-dessus les incluait en
            // clair pour TOUS les joueurs du tableau, effaces ici pour tout le monde sauf
            // mon propre joueur. Corrige a la demande de l'utilisateur, 2026-09-27.
            joueurs.forEach(function (j) {
                const estMoi = j.est_reel && j.player_id === Number(playerId);
                if (!estMoi) { j.style_choisi = null; j.energie_misee = null; }
            });
            // Tri : tetes de serie d'abord (dans l'ordre), puis par classement Live
            // (le rang affiche cote client) - jamais par niveau, qui est confidentiel
            // et donnerait un ordre incoherent avec le numero montre a l'ecran.
            joueurs.sort(function (a, b) {
                if (a.tete_de_serie && b.tete_de_serie) return a.tete_de_serie - b.tete_de_serie;
                if (a.tete_de_serie) return -1;
                if (b.tete_de_serie) return 1;
                return (a.rang || 99999) - (b.rang || 99999);
            });
            // Niveau efface du JSON envoye au client pour tout le monde sauf le joueur
            // qui consulte - sinon la valeur resterait visible brute dans l'onglet
            // reseau du navigateur meme si l'affichage la masque.
            joueurs.forEach(function (j) {
                const estMoi = j.est_reel && j.player_id === Number(playerId);
                if (!estMoi) j.niveau = null;
            });
            // Liste d'attente : inscriptions reelles qui n'ont pas (ou plus) de ligne
            // confirmee dans tournoi_joueurs - affichees a part (fond rouge cote client),
            // triees par classement comme la priorite qui determine qui passe devant qui.
            const idsConfirmes = new Set(joueurs.filter(function (j) { return j.est_reel; }).map(function (j) { return j.player_id; }));
            const enAttente = db.prepare(`
                SELECT p.*
                FROM tournoi_liste_attente tla
                JOIN players p ON p.id = tla.player_id
                WHERE tla.calendrier_id = ? AND tla.semaine = ?
            `).all(calendrierId, semaineNum)
                .filter(function (w) { return !idsConfirmes.has(w.id); })
                .map(function (w) {
                    const estMoi = w.id === Number(playerId);
                    return {
                        nom: w.prenom + ' ' + w.nom, nationalite: w.nationalite, drapeau: drapeau(w.nationalite),
                        coachNom: nomCoach(w.user_id), player_id: w.id, est_reel: 1,
                        niveau: estMoi ? Math.round(niveauNormal(w, entree.surface)) : null,
                        rang: rangs.get('joueur:' + w.id) || null,
                        rangRace: rangsRace.get('joueur:' + w.id) || null
                    };
                })
                .sort(function (a, b) { return (a.rang || Infinity) - (b.rang || Infinity); });

            instance = Object.assign({}, instanceRow, { joueurs, enAttente });

            // Format poules (Masters de fin de saison) : le niveau brut reste
            // confidentiel (efface juste au-dessus pour tout le monde sauf "moi"), donc
            // le frontend ne peut pas reconstruire lui-meme la repartition en groupes
            // (basee sur le niveau) ni le classement de poule - on les calcule ici et on
            // envoie uniquement des noms/victoires/rang, jamais le niveau (demande
            // explicite de l'utilisateur, 2026-08-24 : les poules etaient invisibles
            // dans l'onglet Tableau, aussi bien avant que pendant/apres le tournoi).
            if (instanceRow.format === 'poules') {
                const groupes = groupesPoules(instanceRow.id);
                const groupeParId = new Map();
                groupes.A.forEach(function (j) { groupeParId.set(j.id, 'A'); });
                groupes.B.forEach(function (j) { groupeParId.set(j.id, 'B'); });
                joueurs.forEach(function (j) { j.groupe = groupeParId.get(j.id) || null; });

                function pourClientPoules(j) {
                    return {
                        id: j.id, nom: j.nom, drapeau: drapeau(j.nationalite),
                        est_reel: j.est_reel, player_id: j.player_id, rival_id: j.rival_id,
                        estMoi: !!(j.est_reel && j.player_id === Number(playerId))
                    };
                }

                // % de sets gagnes affiche a cote des victoires (demande explicite de
                // l'utilisateur, 2026-08-24) - c'est aussi le 4e critere de departage
                // officiel ATP/WTA Finals utilise par classementGroupe, cf. statsGroupePoules.
                function pourStandings(groupe) {
                    const stats = statsGroupePoules(instanceRow.id, groupe).stats;
                    return classementGroupe(instanceRow.id, groupe).map(function (j, i) {
                        const s = stats.get(j.id);
                        const totalSets = s.setsGagnes + s.setsPerdus;
                        return Object.assign(pourClientPoules(j), {
                            rang: i + 1, victoires: s.victoires,
                            pctSets: totalSets > 0 ? Math.round((s.setsGagnes / totalSets) * 100) : null
                        });
                    });
                }

                // Composition FIGEE des groupes (ordre du tirage, jamais re-triee) - sert au
                // frontend a reconstruire les 3 manches de poules (SCHEDULE_POULE_4) meme
                // avant qu'elles ne soient jouees. Le classement, lui, evolue avec les
                // resultats (regle officielle, cf. classementGroupe).
                instance.groupesPoules = { A: groupes.A.map(pourClientPoules), B: groupes.B.map(pourClientPoules) };
                instance.classementPoules = { A: pourStandings(groupes.A), B: pourStandings(groupes.B) };
            }

            const matchs = db.prepare(`
                SELECT tournoi_matchs.*,
                       j1.nom AS joueur1_nom, j1.nationalite AS joueur1_nationalite, j1.est_reel AS joueur1_est_reel,
                       j1.rival_id AS joueur1_rival_id, j1.player_id AS joueur1_player_id, j1.tete_de_serie AS joueur1_seed,
                       j2.nom AS joueur2_nom, j2.nationalite AS joueur2_nationalite, j2.est_reel AS joueur2_est_reel,
                       j2.rival_id AS joueur2_rival_id, j2.player_id AS joueur2_player_id, j2.tete_de_serie AS joueur2_seed,
                       vj.nom AS vainqueur_nom
                FROM tournoi_matchs
                JOIN tournoi_joueurs AS j1 ON j1.id = tournoi_matchs.joueur1_id
                LEFT JOIN tournoi_joueurs AS j2 ON j2.id = tournoi_matchs.joueur2_id
                LEFT JOIN tournoi_joueurs AS vj ON vj.id = tournoi_matchs.vainqueur_id
                WHERE tournoi_matchs.tournoi_id = ?
                ORDER BY tournoi_matchs.ordre
            `).all(instanceRow.id);
            matchs.forEach(function (m) {
                m.score = scoreVuDeJ1(m.score, m.joueur1_est_reel, m.joueur2_est_reel);
                m.joueur1_drapeau = drapeau(m.joueur1_nationalite);
                m.joueur2_drapeau = drapeau(m.joueur2_nationalite);
                m.joueur1_rang = rangParTj.has(m.joueur1_id) ? rangParTj.get(m.joueur1_id) : rangDe(rangs, m.joueur1_rival_id, m.joueur1_est_reel, m.joueur1_player_id);
                m.joueur2_rang = rangParTj.has(m.joueur2_id) ? rangParTj.get(m.joueur2_id) : rangDe(rangs, m.joueur2_rival_id, m.joueur2_est_reel, m.joueur2_player_id);
                // Match reel-contre-reel : 2 lignes matchs distinctes existent (une par
                // coach), tournoi_matchs.match_id/match_id_j2 les relient toutes les deux.
                // On ne renvoie au client que celle qui appartient au joueur consulte (ou
                // rien s'il n'est implique dans ce match precis) - meme contrat qu'avant
                // pour le frontend (un seul champ m.match_id), aucun changement JS requis.
                const estMonMatch = m.joueur1_player_id === Number(playerId) || m.joueur2_player_id === Number(playerId);
                const aUnDeroulePublic = !!m.evenements || !!m.match_id || !!m.match_id_j2;
                if (m.joueur2_player_id === Number(playerId)) {
                    // Reel-vs-reel : ma ligne est match_id_j2. Reel-vs-bot avec mon joueur tire
                    // en position joueur2 : match_id_j2 est NULL et ma ligne reste match_id
                    // (elle pointe toujours vers l'unique vrai joueur) - l'ecraser par NULL
                    // faisait perdre a MON match les 3 modes Live/Resultat/Teletexte.
                    m.match_id = m.match_id_j2 || m.match_id;
                } else if (m.joueur1_player_id !== Number(playerId)) {
                    m.match_id = null;
                }
                // Deroule complet (bots ou vrai joueur d'un AUTRE coach) : jamais envoye
                // tel quel ici (spoilerait le score des l'ouverture de l'onglet), seulement
                // un indicateur - le vrai contenu se recupere a la demande via
                // /api/tournois/match-bot/:id quand le coach clique un mode de visionnage.
                m.aReplayBot = !estMonMatch && aUnDeroulePublic;
                delete m.evenements;
            });
            instance.matchs = matchs;
        }

        const autreTournoiCetteSemaine = db.prepare(`
            SELECT 1 FROM tournoi_liste_attente WHERE semaine = ? AND player_id = ? AND calendrier_id != ?
        `).get(semaineNum, playerId, calendrierId);

        const peutInscrire = !estInscrit
            && semaineNum > etat.semaine_actuelle
            && semaineNum <= etat.semaine_actuelle + 5
            && (!instanceRow || instanceRow.statut === 'inscriptions')
            && !autreTournoiCetteSemaine
            && (player.condition !== 'blesse' || reposPlanifieAvant(player.id, semaineNum))
            && player.points_energie >= 1;

        // Palmares = TOUS les vainqueurs des editions terminees de ce tournoi, que ce
        // joueur y ait participe ou non (comme "Tournois passes" sur tournois.html) -
        // avant, ne montrait QUE les propres resultats du joueur (jamais rien si
        // c'etait sa 1ere fois sur cette edition, meme si le tournoi a une longue
        // histoire), demande utilisateur 2026-08-21. semaine <= (pas <) pour que
        // l'edition qu'on est justement en train de consulter apparaisse des qu'elle
        // passe a statut='termine', sans attendre la prochaine saison.
        let palmares = db.prepare(`
            SELECT tournois.id, tournois.semaine, tournois.categorie, tournois.surface,
                   vainqueur_j.nom AS nom_vainqueur, vainqueur_j.nationalite AS vainqueur_nationalite
            FROM tournois
            LEFT JOIN tournoi_joueurs AS vainqueur_j
                ON vainqueur_j.tournoi_id = tournois.id AND vainqueur_j.tour_elimine = 'Vainqueur'
            WHERE tournois.calendrier_id = ? AND tournois.statut = 'termine' AND tournois.semaine <= ?
            ORDER BY tournois.semaine DESC
        `).all(calendrierId, semaineNum);
        const mesResultatsParTournoi = db.prepare('SELECT tour_elimine, points_gagnes FROM tournoi_joueurs WHERE tournoi_id = ? AND player_id = ? AND est_reel = 1');
        palmares.forEach(function (p) {
            p.positionSemaine = positionSemaineAffichee(p.semaine);
            p.numeroSaison = phaseAffichee(p.semaine).numeroSaison;
            p.drapeauVainqueur = drapeau(p.vainqueur_nationalite);
            const monResultat = mesResultatsParTournoi.get(p.id, playerId);
            p.participe = !!monResultat;
            p.tourElimineJoueur = monResultat ? monResultat.tour_elimine : null;
            p.pointsGagnesJoueur = monResultat ? monResultat.points_gagnes : null;
        });
        // "Saison 0" affichee = la periode simulee par des bots avant le vrai debut
        // de la partie - une edition jouee (et gagnee par un rival) durant cette
        // periode n'a aucun sens pour un coach, jamais dans un palmares (2026-09-14,
        // meme correctif que pour la Fiche Pays).
        palmares = palmares.filter(function (p) { return p.numeroSaison >= 1; });

        // Tournoi jumeau sur l'autre circuit (2026-11-27, demande explicite : logos ATP /
        // WTA a cote du nom pour passer de l'un a l'autre) = meme identifiant hors
        // prefixe atp-/wta- ET meme semaine (Roland-Garros, Canada...). Les homonymes
        // joues a d'autres dates (Hambourg, Stuttgart...) ne sont pas lies.
        const suffixe = calendrierId.replace(/^(atp|wta)-/, '');
        const jumeauEntree = CALENDRIER_TOURNOIS.find(function (t) {
            return t.circuit !== entree.circuit && t.id.replace(/^(atp|wta)-/, '') === suffixe && t.semaine_debut === entree.semaine_debut;
        });

        res.json({
            success: true,
            playerId: player.id,
            info: Object.assign({}, entree, { baremePoints: bareme, paysDrapeau: drapeau(entree.pays) }),
            jumeau: jumeauEntree ? { calendrierId: jumeauEntree.id, circuit: jumeauEntree.circuit, nom: jumeauEntree.nom } : null,
            semaine: semaineNum,
            estInscrit,
            peutInscrire,
            joueurCondition: player.condition,
            // Blesse mais repos planifie avant ce tournoi -> inscription autorisee (2026-11-11).
            reposPrevuAvant: player.condition === 'blesse' && reposPlanifieAvant(player.id, semaineNum),
            joueurPointsEnergie: player.points_energie,
            instance,
            // onglet « Favoris » de la fiche (2026-12-15) : null tant qu'aucun match n'est joue
            favoris: instanceRow ? favorisTournoi(instanceRow) : null,
            palmares
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Vue d'ensemble "Accueil" : TOUS les tournois actuellement en cours de
// deroulement (tableau deja tire, pas encore termine) sur les deux circuits -
// pas seulement ceux ou le coach a un personnage engage. Un "(Toi)" est ajoute
// sur les tournois ou l'un de ses 2 personnages a une inscription reelle.
function estMoiDansTournoi(tournoiId, userId) {
    return !!db.prepare(`
        SELECT 1 FROM tournoi_joueurs tj
        JOIN players p ON p.id = tj.player_id
        WHERE tj.tournoi_id = ? AND tj.est_reel = 1 AND p.user_id = ?
    `).get(tournoiId, userId);
}

// "Tournois de la semaine" (ex "Tournois en cours", renomme 2026-08-21) : tous les
// tournois dont la semaine du calendrier couvre la semaine ingame actuelle, MEME
// s'ils sont deja 'termine' - avant, un tournoi disparaissait de l'accueil des
// qu'il se terminait, souvent avant meme la fin de la semaine reelle (bug/demande
// utilisateur). Le "termine" gagne desormais un etat dedie plutot que le texte
// "En cours" errone qu'il aurait recu sinon. taille = duree du calendrier (1 ou 2
// semaines) pour couvrir les tournois a cheval sur 2 semaines ingame.
function tournoisDeLaSemaine(semaineActuelle) {
    const lignes = db.prepare("SELECT * FROM tournois WHERE statut != 'inscriptions' ORDER BY semaine ASC, circuit ASC").all();
    return lignes.filter(function (t) {
        const entree = CALENDRIER_TOURNOIS.find(function (e) { return e.id === t.calendrier_id; });
        const duree = entree ? entree.duree : 1;
        return t.semaine <= semaineActuelle && semaineActuelle < t.semaine + duree;
    });
}

function etatTournoiAccueil(t) {
    if (t.statut === 'termine') return 'Terminé';
    if (t.tour_actuel === 0) return 'Tableau tiré — pas encore commencé';
    const labels = calculerLabelsTours(t.taille_tableau, t.format);
    return 'En cours — prochain tour : ' + (labels[t.tour_actuel] || 'tour final');
}

app.get('/api/accueil/tournois-en-cours/:userId', (req, res) => {
    try {
        const userId = req.userId;
        const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;

        const tournois = tournoisDeLaSemaine(semaineActuelle).map(function (t) {
            return {
                nom: t.nom, circuit: t.circuit, categorie: t.categorie, etat: etatTournoiAccueil(t),
                estMoi: estMoiDansTournoi(t.id, userId),
                calendrierId: t.calendrier_id, semaine: t.semaine
            };
        });

        res.json({ success: true, tournois });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Versions publiques (page d'accueil avant connexion) des deux blocs ci-dessus :
// memes donnees globales, sans aucune notion de coach ("estMoi" / classement
// d'un userId precis) puisqu'aucun visiteur n'est identifie a ce stade.
app.get('/api/public/tournois-en-cours', (req, res) => {
    try {
        const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;

        const tournois = tournoisDeLaSemaine(semaineActuelle).map(function (t) {
            return { nom: t.nom, circuit: t.circuit, categorie: t.categorie, etat: etatTournoiAccueil(t) };
        });

        res.json({ success: true, tournois });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/public/classement', (req, res) => {
    try {
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;

        function top5(circuit) {
            return calculerClassementGlobal(circuit, semaineActuelle - FENETRE_LIVE, semaineActuelle)
                .slice(0, 5)
                .map(function (c, i) {
                    return { rang: i + 1, nom: c.nom, drapeau: c.drapeau, points: c.points };
                });
        }

        res.json({ success: true, atp: top5('ATP'), wta: top5('WTA') });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// ---------- API publique du bot Discord (2026-12-17, demande utilisateur) ----------
// Lecture seule, sans connexion. N'expose QUE des informations deja visibles par tous
// les coachs (resultats, palmares, classements) : jamais de niveau de jeu, de style,
// de mise d'energie, de deroule de match ni d'identifiant de compte.
// Identifiant d'un joueur : "joueur:12" (joueur d'un coach) ou "rival:5" (bot), le
// meme dans toutes ces routes ; null pour un joueur de complement sans suivi.
function routeBot(fn) {
    return function (req, res) {
        try {
            const r = fn(req);
            if (r.erreur) return res.status(400).json({ error: r.erreur });
            res.json(Object.assign({ success: true }, r));
        } catch (err) {
            console.error(err);
            res.status(500).json({ error: 'Erreur interne.' });
        }
    };
}
function circuitBot(valeur) {
    const c = String(valeur || '').toUpperCase();
    return c === 'ATP' || c === 'WTA' ? c : null;
}
function entierBot(valeur, defaut, min, max) {
    const n = parseInt(valeur, 10);
    return isNaN(n) ? defaut : Math.min(max, Math.max(min, n));
}
function semaineActuelleBot() {
    return db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
}
function bornesSaisonBot(saison) {
    const debut = (saison + decalageSaison() - 1) * LONGUEUR_SAISON + 1;
    return [debut, debut + LONGUEUR_SAISON - 1];
}
// Filtres communs aux tournois : ?circuit= &saison= &semaine= (semaine de la saison) &tournoi= (id)
function filtresTournoiBot(q) {
    const cond = [], params = [];
    if (q.circuit !== undefined) {
        const c = circuitBot(q.circuit);
        if (!c) return { erreur: 'circuit doit valoir ATP ou WTA.' };
        cond.push('t.circuit = ?'); params.push(c);
    }
    for (const cle of ['saison', 'semaine', 'tournoi']) {
        if (q[cle] !== undefined && !/^\d{1,9}$/.test(String(q[cle]))) return { erreur: cle + ' doit être un nombre.' };
    }
    if (q.semaine !== undefined && q.saison === undefined) return { erreur: 'semaine demande aussi saison.' };
    if (q.saison !== undefined) {
        const b = bornesSaisonBot(Number(q.saison));
        if (q.semaine !== undefined) { cond.push('t.semaine = ?'); params.push(b[0] + 1 + Number(q.semaine)); }
        else { cond.push('t.semaine BETWEEN ? AND ?'); params.push(b[0], b[1]); }
    }
    if (q.tournoi !== undefined) { cond.push('t.id = ?'); params.push(Number(q.tournoi)); }
    return { cond, params };
}
function joueurBot(l, prefixe, coachs) {
    if (!l[prefixe + 'nom']) return null;
    const playerId = l[prefixe + 'reel'] ? l[prefixe + 'player'] : null;
    let coach = null, coachId = null;
    if (playerId) {
        if (!coachs.has(playerId)) {
            const p = db.prepare('SELECT user_id FROM players WHERE id = ?').get(playerId);
            coachs.set(playerId, p ? { nom: nomCoach(p.user_id), id: p.user_id } : null);
        }
        const c = coachs.get(playerId);
        if (c) { coach = c.nom; coachId = c.id; }
    }
    return {
        id: playerId ? 'joueur:' + playerId : (l[prefixe + 'rival'] ? 'rival:' + l[prefixe + 'rival'] : null),
        nom: l[prefixe + 'nom'], nationalite: l[prefixe + 'nat'], drapeau: drapeau(l[prefixe + 'nat']), coach, coachId
    };
}

// Portraits (avatars) des joueurs et joueuses : ?circuit=ATP|WTA, ?joueur=joueur:12
// (ou rival:5, plusieurs separes par des virgules), ?avecPhoto=1 pour ne garder que
// ceux qui ont une vraie photo. portrait = adresse complete de l'image (photo envoyee
// par l'admin/un redacteur, sinon l'icone par defaut du site).
app.get('/api/bot/portraits', routeBot(function (req) {
    const base = (process.env.SITE_URL || (req.protocol + '://' + req.get('host'))).replace(/\/+$/, '');
    const icone = function (circuit) { return base + (circuit === 'ATP' ? '/icone-joueur.png' : '/icone-joueuse.png'); };
    let circuit = null;
    if (req.query.circuit !== undefined) {
        circuit = circuitBot(req.query.circuit);
        if (!circuit) return { erreur: 'circuit doit valoir ATP ou WTA.' };
    }
    const avecPhoto = req.query.avecPhoto === '1' || req.query.avecPhoto === 'true';
    let ids = null, rivaux = [];
    if (req.query.joueur !== undefined) {
        const morceaux = String(req.query.joueur).split(',').map(function (x) { return x.trim(); }).filter(Boolean);
        if (!morceaux.length || morceaux.length > 200) return { erreur: 'joueur : entre 1 et 200 identifiants.' };
        ids = [];
        for (const m of morceaux) {
            const r = /^(joueur|rival):(\d{1,9})$/.exec(m);
            if (!r) return { erreur: 'joueur doit être de la forme joueur:12 ou rival:5.' };
            (r[1] === 'joueur' ? ids : rivaux).push(Number(r[2]));
        }
    }
    const cond = ["p.statut = 'valide'", 'COALESCE(u.supprime, 0) = 0'], params = [];
    if (circuit) { cond.push('p.type = ?'); params.push(circuit === 'ATP' ? 'joueur' : 'joueuse'); }
    if (avecPhoto) cond.push('p.photo_avatar IS NOT NULL');
    if (ids) {
        if (!ids.length) cond.push('0');
        else { cond.push('p.id IN (' + ids.map(function () { return '?'; }).join(',') + ')'); params.push.apply(params, ids); }
    }
    const portraits = db.prepare('SELECT p.id, p.type, p.prenom, p.nom, p.nationalite, p.photo_avatar FROM players p JOIN users u ON u.id = p.user_id WHERE '
        + cond.join(' AND ') + ' ORDER BY p.type, p.nom, p.prenom').all(params).map(function (p) {
        const c = p.type === 'joueur' ? 'ATP' : 'WTA';
        return { id: 'joueur:' + p.id, nom: p.prenom + ' ' + p.nom, circuit: c, nationalite: p.nationalite, drapeau: drapeau(p.nationalite),
            portrait: p.photo_avatar ? base + p.photo_avatar : icone(c), personnalise: !!p.photo_avatar };
    });
    // Les rivaux (bots) n'ont pas de photo : icone par defaut, seulement s'ils sont demandes.
    if (rivaux.length && !avecPhoto) {
        const lire = db.prepare('SELECT id, nom, nationalite, circuit FROM classement_joueurs WHERE id = ?');
        rivaux.forEach(function (id) {
            const r = lire.get(id);
            if (!r || (circuit && r.circuit !== circuit)) return;
            portraits.push({ id: 'rival:' + r.id, nom: r.nom, circuit: r.circuit, nationalite: r.nationalite, drapeau: drapeau(r.nationalite),
                portrait: icone(r.circuit), personnalise: false });
        });
    }
    return { total: portraits.length, portraits };
}));

// Resultats de tous les matchs de tournoi joues, du plus recent au plus ancien.
// Filtres : circuit, saison, semaine, tournoi, joueur ; pagination : page, parPage (500 max).
app.get('/api/bot/matchs', routeBot(function (req) {
    const f = filtresTournoiBot(req.query);
    if (f.erreur) return f;
    const cond = f.cond.concat(["m.vainqueur_id IS NOT NULL", "j1.nom != 'BYE'", "j2.nom != 'BYE'"]), params = f.params.slice();
    if (req.query.joueur !== undefined) {
        const m = /^(joueur|rival):(\d{1,9})$/.exec(String(req.query.joueur));
        if (!m) return { erreur: 'joueur doit avoir la forme joueur:12 ou rival:5.' };
        const id = Number(m[2]);
        cond.push(m[1] === 'joueur'
            ? '((j1.est_reel = 1 AND j1.player_id = ?) OR (j2.est_reel = 1 AND j2.player_id = ?))'
            : '((j1.est_reel = 0 AND j1.rival_id = ?) OR (j2.est_reel = 0 AND j2.rival_id = ?))');
        params.push(id, id);
    }
    const page = entierBot(req.query.page, 1, 1, 1000000), parPage = entierBot(req.query.parPage, 100, 1, 500);
    const source = `FROM tournoi_matchs m JOIN tournois t ON t.id = m.tournoi_id
        JOIN tournoi_joueurs j1 ON j1.id = m.joueur1_id JOIN tournoi_joueurs j2 ON j2.id = m.joueur2_id
        WHERE ${cond.join(' AND ')}`;
    const total = db.prepare('SELECT COUNT(*) AS n ' + source).get(...params).n;
    const coachs = new Map();
    const matchs = db.prepare(`
        SELECT m.id, m.numero_tour, m.score, m.vainqueur_id, m.joueur1_id,
            t.id AS tid, t.nom AS tnom, t.circuit, t.categorie, t.surface, t.semaine,
            j1.nom AS a_nom, j1.nationalite AS a_nat, j1.est_reel AS a_reel, j1.player_id AS a_player, j1.rival_id AS a_rival,
            j2.nom AS b_nom, j2.nationalite AS b_nat, j2.est_reel AS b_reel, j2.player_id AS b_player, j2.rival_id AS b_rival
        ${source} ORDER BY t.semaine DESC, m.id DESC LIMIT ? OFFSET ?
    `).all(...params, parPage, (page - 1) * parPage).map(function (l) {
        return {
            id: l.id, saison: phaseAffichee(l.semaine).numeroSaison, semaine: positionSemaineAffichee(l.semaine),
            tournoi: { id: l.tid, nom: l.tnom, circuit: l.circuit, categorie: l.categorie, surface: l.surface },
            tour: l.numero_tour, joueur1: joueurBot(l, 'a_', coachs), joueur2: joueurBot(l, 'b_', coachs),
            vainqueur: l.vainqueur_id === l.joueur1_id ? 1 : 2, score: l.score
        };
    });
    return { total, page, parPage, pages: Math.ceil(total / parPage), matchs };
}));

// Tournois tires au sort, en cours ou termines, avec vainqueur et finaliste.
// Filtres : circuit, saison, semaine, tournoi, statut=termine|en_cours|a_venir.
// Ville de chaque tournoi (2026-12-27, demande explicite : posts automatiques du forum a
// la sortie des tableaux) - cle = id du calendrier sans le prefixe atp-/wta-.
const VILLE_TOURNOI = {
    brisbane: 'Brisbane', 'hong-kong': 'Hong Kong', adelaide: 'Adélaïde', auckland: 'Auckland', ao: 'Melbourne', hobart: 'Hobart',
    montpellier: 'Montpellier', dallas: 'Dallas', rotterdam: 'Rotterdam', 'delray-beach': 'Delray Beach', marseille: 'Marseille',
    'buenos-aires': 'Buenos Aires', doha: 'Doha', rio: 'Rio de Janeiro', dubai: 'Dubaï', acapulco: 'Acapulco', santiago: 'Santiago',
    'indian-wells': 'Indian Wells', miami: 'Miami', marrakech: 'Marrakech', 'monte-carlo': 'Monte-Carlo', barcelone: 'Barcelone',
    munich: 'Munich', madrid: 'Madrid', rome: 'Rome', hambourg: 'Hambourg', geneve: 'Genève', rg: 'Paris', queens: 'Londres',
    halle: 'Halle', stuttgart: 'Stuttgart', 's-hertogenbosch': "'s-Hertogenbosch", mallorca: 'Majorque', eastbourne: 'Eastbourne',
    wimbledon: 'Londres', 'los-cabos': 'Los Cabos', bastad: 'Båstad', gstaad: 'Gstaad', umag: 'Umag', kitzbuhel: 'Kitzbühel',
    washington: 'Washington', canada: 'Montréal / Toronto', cincinnati: 'Cincinnati', 'winston-salem': 'Winston-Salem',
    'us-open': 'New York', chengdu: 'Chengdu', hangzhou: 'Hangzhou', beijing: 'Pékin', tokyo: 'Tokyo', shanghai: 'Shanghai',
    almaty: 'Almaty', bruxelles: 'Bruxelles', stockholm: 'Stockholm', vienne: 'Vienne', bale: 'Bâle', paris: 'Paris', finals: 'Turin',
    linz: 'Linz', singapour: 'Singapour', 'abou-dabi': 'Abou Dabi', merida: 'Mérida', austin: 'Austin', charleston: 'Charleston',
    bogota: 'Bogota', rouen: 'Rouen', rabat: 'Rabat', strasbourg: 'Strasbourg', berlin: 'Berlin', 'bad-homburg': 'Bad Homburg',
    rosmalen: 'Rosmalen', nottingham: 'Nottingham', iasi: 'Iași', prague: 'Prague', cleveland: 'Cleveland', monterrey: 'Monterrey',
    'sao-paulo': 'São Paulo', guadalajara: 'Guadalajara', seoul: 'Séoul', wuhan: 'Wuhan', ningbo: 'Ningbo', osaka: 'Osaka',
    guangzhou: 'Canton', chennai: 'Chennai'
};
app.get('/api/bot/tournois', routeBot(function (req) {
    const f = filtresTournoiBot(req.query);
    if (f.erreur) return f;
    const etats = { termine: "t.statut = 'termine'", en_cours: "t.statut = 'a_venir' AND t.tour_actuel > 0", a_venir: "t.statut != 'termine' AND COALESCE(t.tour_actuel, 0) = 0" };
    const cond = f.cond.slice();
    if (req.query.statut !== undefined) {
        if (!Object.prototype.hasOwnProperty.call(etats, req.query.statut)) return { erreur: 'statut doit valoir termine, en_cours ou a_venir.' };
        cond.push(etats[req.query.statut]);
    }
    const coachs = new Map();
    const finale = db.prepare(`SELECT tj.nom AS x_nom, tj.nationalite AS x_nat, tj.est_reel AS x_reel, tj.player_id AS x_player, tj.rival_id AS x_rival
        FROM tournoi_joueurs tj WHERE tj.tournoi_id = ? AND tj.tour_elimine = ?`);
    const score = db.prepare("SELECT score, joueur1_id, vainqueur_id FROM tournoi_matchs WHERE tournoi_id = ? AND numero_tour = 'Finale' ORDER BY id DESC LIMIT 1");
    // tetes de serie fixees par tirerAuSort (S-1)
    const tirage = db.prepare('SELECT COUNT(*) AS n, SUM(tete_de_serie IS NOT NULL) AS tetes FROM tournoi_joueurs WHERE tournoi_id = ?');
    const tournois = db.prepare(`SELECT t.id, t.calendrier_id, t.nom, t.circuit, t.categorie, t.surface, t.taille_tableau, t.semaine, t.statut, t.tour_actuel, t.format
        FROM tournois t ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY t.semaine DESC, t.id DESC`).all(...f.params).map(function (t) {
        const fini = t.statut === 'termine';
        const entreeCal = CALENDRIER_TOURNOIS.find(function (e) { return e.id === t.calendrier_id; }) || {};
        const tr = tirage.get(t.id) || {};
        const poules = t.format === 'poules';
        // statut 'inscriptions' jusqu'au tirage (positions a -1), 'a_venir' une fois tire
        const tableauDisponible = t.statut !== 'inscriptions' && (tr.n || 0) > 0;
        let p2 = 1;
        while (p2 < t.taille_tableau) p2 *= 2;
        const v = fini ? finale.get(t.id, 'Vainqueur') : null, d = fini ? finale.get(t.id, 'Finale') : null, s = fini ? score.get(t.id) : null;
        return {
            id: t.id, calendrierId: t.calendrier_id, semaineAbsolue: t.semaine, nom: t.nom, circuit: t.circuit, categorie: t.categorie, surface: t.surface, tailleTableau: t.taille_tableau,
            // 2026-12-27 (posts automatiques du forum a la sortie des tableaux)
            ville: VILLE_TOURNOI[String(t.calendrier_id || '').replace(/^(atp|wta)-/, '')] || null,
            pays: entreeCal.pays || null,
            nombreTours: calculerLabelsTours(t.taille_tableau, t.format).length,
            // tetes de serie reelles une fois le tableau tire, sinon la regle du tirage (taille/4) ; Masters : aucune
            nombreTetesSerie: poules ? 0 : (tableauDisponible ? (tr.tetes || 0) : Math.max(1, Math.floor(p2 / 4))),
            tableauDisponible,
            saison: phaseAffichee(t.semaine).numeroSaison, semaine: positionSemaineAffichee(t.semaine),
            statut: fini ? 'termine' : (t.tour_actuel > 0 ? 'en_cours' : 'a_venir'),
            vainqueur: v ? joueurBot(v, 'x_', coachs) : null, finaliste: d ? joueurBot(d, 'x_', coachs) : null,
            // score donne du point de vue du vainqueur
            scoreFinale: s && s.score ? (s.vainqueur_id === s.joueur1_id ? s.score : s.score.replace(/(\d+)-(\d+)/g, '$2-$1')) : null
        };
    });
    return { total: tournois.length, tournois };
}));

// Meilleures affiches du prochain tour, tous tournois en cours confondus (2026-12-18,
// demande utilisateur) : classees par moyenne des niveaux de jeu des deux joueurs,
// la meme valeur que celle utilisee par le moteur au depart du match (joueur d'un
// coach : niveau normal sur la surface + mise d'energie ; bot : niveau du tableau).
// Seul l'ORDRE est expose, jamais les niveaux. ?circuit=ATP|WTA, ?limite=4 (20 max).
app.get('/api/bot/affiches', routeBot(function (req) {
    const circuit = circuitBot(req.query.circuit);
    if (!circuit) return { erreur: 'circuit doit valoir ATP ou WTA.' };
    const semaine = semaineActuelleBot();
    const liste = memoLourd('bot-affiches-' + circuit + '-' + semaine, 60000, function () {
        const coachs = new Map(), affiches = [];
        const lirePlayer = db.prepare('SELECT * FROM players WHERE id = ?');
        const tournois = db.prepare("SELECT * FROM tournois WHERE circuit = ? AND statut = 'a_venir' AND semaine <= ? AND COALESCE(format, '') != 'poules'").all(circuit, semaine);
        tournois.forEach(function (t) {
            const vivants = db.prepare('SELECT * FROM tournoi_joueurs WHERE tournoi_id = ? AND tour_elimine IS NULL ORDER BY position_tableau').all(t.id);
            if (vivants.length < 2) return;
            const tour = ROUND_LABELS[vivants.length] || (vivants.length + 'e de finale');
            const entreeCal = CALENDRIER_TOURNOIS.find(function (e) { return e.id === t.calendrier_id; });
            const indoor = !!(entreeCal && entreeCal.indoor);
            const niveau = function (j) {
                if (!j.est_reel || !j.player_id) return j.niveau;
                const p = lirePlayer.get(j.player_id);
                return p ? niveauNormal(p, t.surface, (j.energie_misee || 0) * 5) : j.niveau;
            };
            const joueur = function (j) {
                return joueurBot({ x_nom: j.nom, x_nat: j.nationalite, x_reel: j.est_reel, x_player: j.player_id, x_rival: j.rival_id }, 'x_', coachs);
            };
            for (let i = 0; i + 1 < vivants.length; i += 2) {
                const a = vivants[i], b = vivants[i + 1];
                if (a.nom === 'BYE' || b.nom === 'BYE') continue;
                affiches.push({ moyenne: (niveau(a) + niveau(b)) / 2,
                    tournoi: { id: t.id, calendrierId: t.calendrier_id, semaineAbsolue: t.semaine, nom: t.nom, categorie: t.categorie, surface: t.surface, indoor: indoor }, tour,
                    joueur1: joueur(a), joueur2: joueur(b) });
            }
        });
        affiches.sort(function (x, y) { return y.moyenne - x.moyenne; });
        return affiches.map(function (x) { return { tournoi: x.tournoi, tour: x.tour, joueur1: x.joueur1, joueur2: x.joueur2 }; });
    });
    // Les N affiches au plus haut niveau, mais dans un ordre ALEATOIRE (2026-12-23,
    // demande explicite) : l'ordre ne doit donner aucun indice sur le niveau des joueurs.
    const choisies = liste.slice(0, entierBot(req.query.limite, 4, 1, 20));
    for (let i = choisies.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); const x = choisies[i]; choisies[i] = choisies[k]; choisies[k] = x; }
    return { circuit, total: liste.length, affiches: choisies };
}));

// Classement complet. ?type=live (defaut, 52 semaines glissantes) ou race ; ?limite=100
app.get('/api/bot/classement/:circuit', routeBot(function (req) {
    const circuit = circuitBot(req.params.circuit);
    if (!circuit) return { erreur: 'circuit doit valoir ATP ou WTA.' };
    const type = req.query.type === undefined ? 'live' : req.query.type;
    if (type !== 'live' && type !== 'race') return { erreur: 'type doit valoir live ou race.' };
    const semaine = semaineActuelleBot();
    const min = type === 'race' ? semaine - ((semaine - 1) % LONGUEUR_SAISON) + 1 : semaine - FENETRE_LIVE;
    const liste = memoLourd('bot-classement-' + circuit + '-' + type + '-' + semaine, 60000, function () {
        // evolution = places gagnees (+) ou perdues (-) depuis la semaine precedente,
        // meme calcul que la page Classements ; null si pas de points avant ou maintenant
        const brut = calculerClassementGlobal(circuit, min, semaine);
        return enrichirClassementEvolution(circuit, brut, min, type === 'race' ? min : min - 1, semaine, type === 'live').map(function (c, i) {
            return { rang: i + 1, id: c.cle, nom: c.nom, nationalite: c.nationalite, drapeau: c.drapeau, points: c.points, evolution: c.evolutionRang, nouveau: !!c.nouveauClasse, coach: c.userId ? nomCoach(c.userId) : null, coachId: c.userId || null };
        });
    });
    return { circuit, type, saison: phaseAffichee(semaine).numeroSaison, semaine: positionSemaineAffichee(semaine), total: liste.length,
        classement: liste.slice(0, entierBot(req.query.limite, liste.length, 1, 5000)) };
}));

// Evolution du classement Live semaine par semaine : ?joueur=joueur:12, sinon les
// ?top=20 (500 max) premiers du classement actuel. ?saison= pour une seule saison.
app.get('/api/bot/historique-classement/:circuit', routeBot(function (req) {
    const circuit = circuitBot(req.params.circuit);
    if (!circuit) return { erreur: 'circuit doit valoir ATP ou WTA.' };
    if (req.query.saison !== undefined && !/^\d{1,9}$/.test(String(req.query.saison))) return { erreur: 'saison doit être un nombre.' };
    const semaine = semaineActuelleBot();
    const liste = memoLourd('bot-noms-' + circuit + '-' + semaine, 60000, function () {
        return calculerClassementGlobal(circuit, semaine - FENETRE_LIVE, semaine).map(function (c) { return { id: c.cle, nom: c.nom }; });
    });
    const choisis = req.query.joueur !== undefined
        ? liste.filter(function (c) { return c.id === req.query.joueur; })
        : liste.slice(0, entierBot(req.query.top, 20, 1, 500));
    const b = req.query.saison !== undefined ? bornesSaisonBot(Number(req.query.saison)) : [0, semaine];
    const photos = db.prepare('SELECT semaine, rang FROM classement_historique WHERE cle = ? AND circuit = ? AND semaine BETWEEN ? AND ? ORDER BY semaine, id');
    return { circuit, joueurs: choisis.map(function (c) {
        return { id: c.id, nom: c.nom, historique: photos.all(c.id, circuit, b[0], b[1]).map(function (h) {
            const phase = phaseAffichee(h.semaine);
            return { saison: phase.numeroSaison, semaine: phase.type === 'tournoi' ? phase.positionSemaine : 0, rang: h.rang };
        }) };
    }) };
}));

// Classement NATION public (classements.html) = meme logique que le seeding reel
// de la Coupe Davis/Fed Cup (cf. classementNationsTop4) : cumul des points Live des
// 4 meilleurs joueurs de la nation, calcule circuit par circuit puis additionne.
// circuits = ['ATP'], ['WTA'] ou ['ATP','WTA'] pour la version combinee (onglet Coach).
function classementNationsSomme(circuits) {
    // Meme precaution que dans classementNationsTop4 : fusionner ATP et WTA sur une
    // cle normalisee, sinon "Coree du Sud" (cote ATP) et "Corée du Sud" (cote WTA)
    // resteraient deux lignes distinctes au lieu de s'additionner.
    const parNation = new Map();
    circuits.forEach(function (circuit) {
        classementNationsTop4(circuit).forEach(function (points, nation) {
            const cle = normaliserPays(nation);
            const existant = parNation.get(cle) || { total: 0, libelle: nation };
            existant.total += points;
            parNation.set(cle, existant);
        });
    });
    const cles = Array.from(parNation.keys()).sort(function (a, b) { return parNation.get(b).total - parNation.get(a).total; });
    return cles.map(function (cle, i) {
        const v = parNation.get(cle);
        return { rang: i + 1, nation: v.libelle, drapeau: drapeau(v.libelle), points: v.total };
    });
}

// Classement COACH = somme des points (Live ou Race) des DEUX personnages (ATP +
// WTA) d'un meme coach - un coach sans l'un des deux personnages est quand meme
// classe, sur la seule somme de celui qu'il a.
function classementCoachSomme(circuits, semaineMin, semaineActuelle, monUserId) {
    // Par coach : points cumules + le joueur ATP et la joueuse WTA eux-memes (nom +
    // drapeau), pour que l'affichage puisse montrer "Coach (drapeau Joueur - drapeau
    // Joueuse)" plutot que le seul pseudo du coach.
    const parCoach = new Map();
    circuits.forEach(function (circuit) {
        calculerClassementGlobal(circuit, semaineMin, semaineActuelle).forEach(function (c) {
            if (!c.userId) return; // ignore les rivaux, un "coach" a toujours un vrai compte
            if (!parCoach.has(c.userId)) parCoach.set(c.userId, { points: 0, atp: null, wta: null });
            const entree = parCoach.get(c.userId);
            entree.points += c.points;
            entree[circuit === 'ATP' ? 'atp' : 'wta'] = { nom: c.nom, drapeau: c.drapeau };
        });
    });
    return Array.from(parCoach.keys())
        .sort(function (a, b) { return parCoach.get(b).points - parCoach.get(a).points; })
        .map(function (uid) {
            const entree = parCoach.get(uid);
            return { userId: uid, nom: nomCoach(uid), points: entree.points, estMoi: Number(uid) === Number(monUserId), joueurAtp: entree.atp, joueurWta: entree.wta };
        });
}

// Detail tournoi par tournoi des points comptes pour une ligne de classement
// (Live ou Race), affiche derriere le "?" a cote du total sur classements.html.
// Deux facons d'identifier la ligne : `cle` (rival:X ou joueur:X, pour les
// onglets ATP/WTA individuels) ou `userId` (pour l'onglet Coach, qui cumule le
// joueur ATP et la joueuse WTA d'un meme compte). DOIT rester declaree AVANT
// /api/classement/:userId ci-dessous : Express matche dans l'ordre de
// declaration, un ":userId" plus haut aurait intercepte "/detail" en le prenant
// pour une valeur d'userId (bug trouve en prod, la fenetre restait bloquee sur
// "Chargement..." indefiniment).
app.get('/api/classement/detail', (req, res) => {
    try {
        const { cle, userId: userIdParam, type } = req.query;
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;
        const positionSaisonBrute = ((semaineActuelle - 1) % LONGUEUR_SAISON) + 1;
        const debutSaison = semaineActuelle - positionSaisonBrute + 2;
        const semaineMin = type === 'race' ? debutSaison : semaineActuelle - FENETRE_LIVE;

        let condition, params;
        // clesParCircuit : pour chaque circuit concerne, la cle d'entite a passer a
        // resultatsRetenusEntiteCircuit (regle des N meilleurs resultats).
        const clesParCircuit = {};
        if (cle && cle.indexOf('rival:') === 0) {
            condition = 'tj.rival_id = ?';
            params = [cle.slice(6)];
            const rc = db.prepare('SELECT circuit FROM classement_joueurs WHERE id = ?').get(cle.slice(6));
            if (rc) clesParCircuit[rc.circuit] = cle;
        } else if (cle && cle.indexOf('joueur:') === 0) {
            condition = '(tj.player_id = ? AND tj.est_reel = 1)';
            params = [cle.slice(7)];
            const pc = db.prepare('SELECT type FROM players WHERE id = ?').get(cle.slice(7));
            if (pc) clesParCircuit[pc.type === 'joueur' ? 'ATP' : 'WTA'] = cle;
        } else if (userIdParam) {
            const joueurs = db.prepare("SELECT id, type FROM players WHERE user_id = ? AND statut = 'valide'").all(userIdParam);
            if (joueurs.length === 0) {
                return res.json({ success: true, detail: [], total: 0 });
            }
            const placeholders = joueurs.map(function () { return '?'; }).join(',');
            condition = '(tj.player_id IN (' + placeholders + ') AND tj.est_reel = 1)';
            params = joueurs.map(function (j) { return j.id; });
            joueurs.forEach(function (j) { clesParCircuit[j.type === 'joueur' ? 'ATP' : 'WTA'] = 'joueur:' + j.id; });
        } else {
            return res.status(400).json({ error: 'Parametre cle ou userId requis.' });
        }

        const lignes = db.prepare(`
            SELECT tournois.nom, tournois.circuit, tournois.semaine, tournois.categorie, tournois.surface,
                   tournois.calendrier_id, tj.tournoi_id, tj.tour_elimine, tj.points_gagnes
            FROM tournoi_joueurs tj
            JOIN tournois ON tournois.id = tj.tournoi_id
            WHERE ${condition} AND tournois.semaine > ? AND tournois.semaine <= ? AND tournois.statut = 'termine'
            ORDER BY tournois.semaine DESC
        `).all(...params, semaineMin, semaineActuelle);

        // Ensemble des tournoi_id dont les points comptent, par circuit (regle des
        // 18 ATP / 16 WTA meilleurs resultats). Les autres seront affiches en rouge.
        const retenusParCircuit = {};
        Object.keys(clesParCircuit).forEach(function (circ) {
            retenusParCircuit[circ] = resultatsRetenusEntiteCircuit(circ, clesParCircuit[circ], semaineMin, semaineActuelle);
        });

        lignes.forEach(function (l) {
            l.positionSemaine = positionSemaineAffichee(l.semaine);
            const entreeCal = CALENDRIER_TOURNOIS.find(function (e) { return e.id === l.calendrier_id; });
            l.indoor = !!(entreeCal && entreeCal.indoor);
            const set = retenusParCircuit[l.circuit];
            l.compte = set ? set.has(l.tournoi_id) : true;
            // Live : dans combien de semaines ce resultat sort de la fenetre glissante
            // de 52 semaines (0 = il sort au prochain changement de semaine). Non
            // pertinent pour la Race (remise a zero en fin de saison).
            l.expireDansSemaines = type === 'race' ? null : (l.semaine + FENETRE_LIVE - semaineActuelle);
        });
        const total = lignes.reduce(function (s, l) { return s + (l.compte ? (l.points_gagnes || 0) : 0); }, 0);

        res.json({ success: true, detail: lignes, total });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/classement/:userId', (req, res) => {
    try {
        const userId = req.userId;
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;
        // Debut de saison = fin de la Semaine 0 en cours (borne exclue : la Race ne
        // compte que les points marques a partir de S1). Pendant la Pre-saison/S0
        // elle-meme, cette borne tombe dans le futur -> Race a 0 partout, voulu.
        const positionSaisonBrute = ((semaineActuelle - 1) % LONGUEUR_SAISON) + 1;
        const debutSaison = semaineActuelle - positionSaisonBrute + 2;

        res.json({
            success: true,
            atp: {
                live: enrichirClassementEvolution('ATP', classementPartage('ATP', semaineActuelle - FENETRE_LIVE, semaineActuelle, userId), semaineActuelle - FENETRE_LIVE, semaineActuelle - 1 - FENETRE_LIVE, semaineActuelle, true),
                race: enrichirClassementEvolution('ATP', classementPartage('ATP', debutSaison, semaineActuelle, userId), debutSaison, debutSaison, semaineActuelle, false)
            },
            wta: {
                live: enrichirClassementEvolution('WTA', classementPartage('WTA', semaineActuelle - FENETRE_LIVE, semaineActuelle, userId), semaineActuelle - FENETRE_LIVE, semaineActuelle - 1 - FENETRE_LIVE, semaineActuelle, true),
                race: enrichirClassementEvolution('WTA', classementPartage('WTA', debutSaison, semaineActuelle, userId), debutSaison, debutSaison, semaineActuelle, false)
            },
            coach: {
                live: classementCoachSomme(['ATP', 'WTA'], semaineActuelle - FENETRE_LIVE, semaineActuelle, userId),
                race: classementCoachSomme(['ATP', 'WTA'], debutSaison, semaineActuelle, userId)
            }
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// circuit = ATP, WTA ou COMBINE (somme des deux, utilisee par l'onglet Coach).
app.get('/api/classement/nations/:circuit', (req, res) => {
    try {
        const param = req.params.circuit;
        const circuits = param === 'WTA' ? ['WTA'] : (param === 'COMBINE' ? ['ATP', 'WTA'] : ['ATP']);
        res.json({ success: true, classement: classementNationsSomme(circuits) });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Detail du classement d'une nation ("?" sur l'onglet Nation) : les (jusqu'a) 4
// meilleurs joueurs par circuit dont les points Live sont retenus dans le total de
// la nation (meme selection que classementNationsTop4). Pour COMBINE (onglet
// Coach), renvoie les 4 ATP + les 4 WTA, comme classementNationsSomme les additionne.
app.get('/api/classement/nations/detail/:nation', (req, res) => {
    try {
        const cibleNorm = normaliserPays(req.params.nation || '');
        if (!cibleNorm) return res.status(400).json({ error: 'Nation manquante.' });
        const param = req.query.circuit;
        const circuits = param === 'WTA' ? ['WTA'] : (param === 'COMBINE' ? ['ATP', 'WTA'] : ['ATP']);
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();

        const groupes = circuits.map(function (circuit) {
            const rangsLive = calculerRangsLiveGlobal(circuit);
            const quatre = calculerClassementGlobal(circuit, etat.semaine_actuelle - FENETRE_LIVE, etat.semaine_actuelle)
                .filter(function (c) { return normaliserPays(c.nationalite || '') === cibleNorm; })
                .slice(0, 4)
                .map(function (c) {
                    return {
                        nom: c.nom,
                        estReel: c.playerId !== null,
                        playerId: c.playerId,
                        rivalId: c.rivalId,
                        rangLive: rangsLive.get(c.cle) || null,
                        points: c.points
                    };
                });
            return { circuit, joueurs: quatre, sousTotal: quatre.reduce(function (s, j) { return s + j.points; }, 0) };
        });

        res.json({ success: true, plusieurs: circuits.length > 1, groupes, total: groupes.reduce(function (s, g) { return s + g.sousTotal; }, 0) });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Fiche Pays (pays.html) : pour UNE nation, agrege par circuit (ATP + WTA) son
// classement nation, ses joueurs (rang Live + Race), le palmares et l'historique
// complet des rencontres Coupe Davis / Fed Cup, et son palmares en simple (titres
// remportes par des joueurs de la nation). Nation identifiee par son libelle
// normalise (normaliserPays) pour fusionner les variantes d'accent entre circuits.
app.get('/api/pays/:nation', (req, res) => {
    try {
        const cibleNorm = normaliserPays(req.params.nation || '');
        if (!cibleNorm) return res.status(400).json({ error: 'Nation manquante.' });

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;

        // Libelle "propre" : celui d'un vrai joueur ou d'un rival de la nation.
        let libelle = req.params.nation;
        const sources = db.prepare("SELECT DISTINCT nationalite AS n FROM players WHERE statut = 'valide' AND nationalite IS NOT NULL")
            .all()
            .concat(db.prepare('SELECT DISTINCT nationalite AS n FROM classement_joueurs WHERE nationalite IS NOT NULL').all());
        const match = sources.find(function (r) { return normaliserPays(r.n) === cibleNorm; });
        if (match) libelle = match.n;

        function pourCircuit(circuit) {
            const nomCoupe = circuit === 'ATP' ? 'Coupe Davis' : 'Fed Cup';

            const ligneNation = classementNationsSomme([circuit])
                .find(function (n) { return normaliserPays(n.nation) === cibleNorm; }) || null;

            const rangsLive = calculerRangsLiveGlobal(circuit);
            const rangsRace = calculerRangsRaceGlobal(circuit);
            // Liste triee par points decroissants (= ordre Live) : les 4 premieres
            // occurrences de la nation sont celles dont les points comptent dans le
            // classement de la nation (cf. classementNationsTop4). On garde tous les
            // joueurs reels + uniquement les rivaux qui font partie de ce top 4
            // (demande explicite de l'utilisateur, 2026-08-30).
            const joueurs = calculerClassementGlobal(circuit, semaineActuelle - FENETRE_LIVE, semaineActuelle)
                .filter(function (c) { return normaliserPays(c.nationalite || '') === cibleNorm; })
                .map(function (c, i) {
                    return {
                        nom: c.nom,
                        estReel: c.playerId !== null,
                        playerId: c.playerId,
                        rivalId: c.rivalId,
                        coachNom: c.userId ? nomCoach(c.userId) : null,
                        coachUserId: c.userId || null,
                        rangLive: rangsLive.get(c.cle) || null,
                        rangRace: rangsRace.get(c.cle) || null,
                        points: c.points,
                        compteClassement: i < 4
                    };
                })
                .filter(function (j) { return j.estReel || j.compteClassement; });

            // Toutes les rencontres terminees du circuit qui impliquent la nation.
            const ties = db.prepare("SELECT * FROM coupe_equipes WHERE circuit = ? AND statut = 'termine' ORDER BY saison DESC, semaine ASC")
                .all(circuit)
                .filter(function (t) {
                    return normaliserPays(t.nation_domicile) === cibleNorm || normaliserPays(t.nation_exterieur) === cibleNorm;
                });

            const historique = ties.map(function (t) {
                const domicile = normaliserPays(t.nation_domicile) === cibleNorm;
                const adversaire = domicile ? t.nation_exterieur : t.nation_domicile;
                const gagne = normaliserPays(t.nation_vainqueur || '') === cibleNorm;
                return {
                    tieId: t.id,
                    saison: t.saison,
                    manche: t.manche,
                    mancheLabel: LABELS_MANCHE[t.manche] || t.manche,
                    positionSemaine: positionSemaineAffichee(t.semaine),
                    domicile: domicile,
                    adversaire: adversaire,
                    adversaireDrapeau: drapeau(adversaire),
                    scoreNation: domicile ? t.victoires_domicile : t.victoires_exterieur,
                    scoreAdversaire: domicile ? t.victoires_exterieur : t.victoires_domicile,
                    gagne: gagne
                };
            });

            const palmaresCoupe = historique
                .filter(function (h) { return h.manche === 'finale'; })
                .map(function (h) { return { saison: h.saison, resultat: h.gagne ? 'Vainqueur' : 'Finaliste' }; });

            const titres = db.prepare(`
                SELECT t.nom AS nom_tournoi, t.categorie, t.surface, t.semaine, tj.nom AS vainqueur, tj.nationalite
                FROM tournoi_joueurs tj
                JOIN tournois t ON t.id = tj.tournoi_id
                WHERE tj.tour_elimine = 'Vainqueur' AND t.circuit = ? AND t.statut = 'termine'
                ORDER BY t.semaine DESC
            `).all(circuit)
                // "Saison 0" affichee = la periode simulee par des bots avant le vrai
                // debut de la partie (cf. saison_offset/phaseAffichee) - un titre
                // remporte par un rival durant cette periode n'a aucun sens pour un
                // coach et ne doit jamais apparaitre dans un palmares (2026-09-14,
                // signale par l'utilisateur).
                .filter(function (r) { return normaliserPays(r.nationalite || '') === cibleNorm && phaseAffichee(r.semaine).numeroSaison >= 1; })
                .map(function (r) {
                    return {
                        saison: phaseAffichee(r.semaine).numeroSaison,
                        positionSemaine: positionSemaineAffichee(r.semaine),
                        nomTournoi: r.nom_tournoi,
                        categorie: r.categorie,
                        surface: r.surface,
                        vainqueur: r.vainqueur
                    };
                });

            return { nomCoupe, classementNation: ligneNation, joueurs, palmaresCoupe, historiqueCoupe: historique, palmaresTournois: titres };
        }

        res.json({ success: true, nom: libelle, drapeau: drapeau(libelle), atp: pourCircuit('ATP'), wta: pourCircuit('WTA') });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Annuaire : joueurs valides d'un circuit tries par nation puis par classement Live
// decroissant a l'interieur de la nation (jamais Race, qui retombe a 0 pendant
// chaque Pre-saison/Semaine 0 - peu adapte a un annuaire consultable en permanence).
app.get('/api/annuaire/joueurs/:circuit', (req, res) => {
    try {
        const circuit = req.params.circuit === 'WTA' ? 'WTA' : 'ATP';
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;

        // rang Live (position dans le classement complet, bots compris, comme classements.html)
        const classement = calculerClassementGlobal(circuit, semaineActuelle - FENETRE_LIVE, semaineActuelle)
            .map(function (c, i) { return Object.assign({ rangLive: i + 1 }, c); })
            .filter(function (c) { return c.playerId !== null; });

        // Brassard de capitaine (emoji) affiche dans l'annuaire pour les joueurs
        // designes capitaines de leur nation cette saison - demande explicite de
        // l'utilisateur, 2026-08-24. Un seul SELECT groupe plutot qu'une requete par
        // joueur.
        const saison = nombreSaisonAffichee();
        const capitainesSet = new Set(
            db.prepare('SELECT player_id FROM coupe_capitaines WHERE saison = ? AND circuit = ?').all(saison, circuit)
                .map(function (r) { return r.player_id; })
        );

        const absents = coachsAbsentsUnMois();
        // joueurs des comptes supprimes : hors annuaire, comme l'onglet Coach (2026-12-18)
        const supprimes = new Set(db.prepare('SELECT id FROM users WHERE supprime = 1').all().map(function (r) { return r.id; }));
        const joueurs = classement.filter(function (c) { return !supprimes.has(c.userId); }).map(function (c) {
            return {
                playerId: c.playerId, prenom: c.prenom, nom: c.nomFamille,
                nationalite: c.nationalite, drapeau: c.drapeau, points: c.points, rangLive: c.rangLive,
                coachNom: nomCoach(c.userId), coachUserId: c.userId,
                estCapitaine: capitainesSet.has(c.playerId), absent: absents.has(c.userId)
            };
        });

        joueurs.sort(function (a, b) {
            if (a.nationalite !== b.nationalite) return (a.nationalite || '').localeCompare(b.nationalite || '');
            return b.points - a.points;
        });

        res.json({ success: true, joueurs });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Annuaire : tous les coachs (au moins un personnage valide), tries par ordre
// alphabetique de leur pseudo (users.pseudo).
// Accueil : les derniers coachs arrives (au moins un personnage valide, compte actif).
app.get('/api/accueil/nouveaux-coachs', (req, res) => {
    try {
        const coachs = db.prepare(`SELECT u.id, u.pseudo, u.created_at FROM users u
            WHERE COALESCE(u.supprime, 0) = 0 AND u.pseudo IS NOT NULL AND TRIM(u.pseudo) != '' AND LOWER(u.email) != 'review@tenniswebmanager.com'
              AND EXISTS (SELECT 1 FROM players p WHERE p.user_id = u.id AND p.statut = 'valide')
            ORDER BY u.id DESC LIMIT 6`).all().map(function (u) {
            const joueurs = db.prepare("SELECT type, prenom, nom, nationalite FROM players WHERE user_id = ? AND statut = 'valide' ORDER BY type").all(u.id)
                .map(function (p) { return { type: p.type, nom: p.prenom + ' ' + p.nom, drapeau: drapeau(p.nationalite) }; });
            return { id: u.id, pseudo: u.pseudo.trim(), inscription: u.created_at, joueurs };
        });
        res.json({ success: true, coachs });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/annuaire/coachs', (req, res) => {
    try {
        // Comptes supprimes (anonymises) exclus de l'annuaire des coachs (2026-11-16).
        const userIds = db.prepare("SELECT DISTINCT p.user_id FROM players p JOIN users u ON u.id = p.user_id WHERE p.statut = 'valide' AND COALESCE(u.supprime, 0) = 0").all()
            .map(function (r) { return r.user_id; });

        const absents = coachsAbsentsUnMois();
        const coachs = userIds.map(function (userId) {
            const joueur = db.prepare("SELECT * FROM players WHERE user_id = ? AND type = 'joueur'").get(userId);
            const joueuse = db.prepare("SELECT * FROM players WHERE user_id = ? AND type = 'joueuse'").get(userId);
            return {
                userId: userId,
                nomTri: nomCoach(userId),
                avatar: (db.prepare('SELECT avatar_coach FROM users WHERE id = ?').get(userId) || {}).avatar_coach || null,
                absent: absents.has(userId),
                joueur: joueur ? { id: joueur.id, prenom: joueur.prenom, nom: joueur.nom, nationalite: joueur.nationalite, drapeau: drapeau(joueur.nationalite), statut: joueur.statut, photoAvatar: joueur.photo_avatar || null } : null,
                joueuse: joueuse ? { id: joueuse.id, prenom: joueuse.prenom, nom: joueuse.nom, nationalite: joueuse.nationalite, drapeau: drapeau(joueuse.nationalite), statut: joueuse.statut, photoAvatar: joueuse.photo_avatar || null } : null
            };
        });

        coachs.sort(function (a, b) { return a.nomTri.localeCompare(b.nomTri); });

        res.json({ success: true, coachs });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Cloche de notifications du site (2026-11-24, demande explicite de l'utilisateur,
// remplace l'encart rouge "XP non attribues" de l'accueil). Calculees ici pour le
// coach connecte :
//  - tirage effectue d'un tournoi ou un de ses joueurs est inscrit (tableau tire,
//    tournoi pas encore commence) -> fleche vers le tableau ;
//  - XP a placer (points_experience > XP deja programmes) : "N XP a placer avant
//    <jour> 8h", PERSISTANTE (non effacable) tant que les XP ne sont pas tous
//    programmes. Pour un joueur engage dans un tournoi, seulement une fois son
//    tournoi termine (elimination/victoire), ou a l'issue du dernier tour de la
//    1re semaine d'un tournoi en 2 semaines (bonus de qualification) ;
//  - pronostics de la semaine prochaine ouverts et pas tous faits ;
//  - points de disposition en attente (repris de l'ancien encart de l'accueil).
// `persistante` = le client ne peut pas la marquer comme lue.
// Collection TWM + calendrier de l'Avent (2026-11-26) : routes /api/avent,
// /api/collection, /api/cosmetiques dans collection-avent.js.
// Forum relie a Discord (2026-12-17), visible dans la refonte : /api/forum, /api/admin/forum.
const forumDiscord = require('./forum-discord')(app, db, { estAdmin, siteUrl: SITE_URL });
// Avatar du coach (2026-12-20) : envoi par le coach, verification automatique par Claude
// (ANTHROPIC_API_KEY), sinon validation par l'admin - routes /api/coach/avatar, /api/admin/avatar(s)-coach.
const avatarCoach = require('./avatar-coach')(app, db, { estAdmin, dossierDonnees: DOSSIER_DONNEES });
const collectionAvent = require('./collection-avent')(app, db, {
    estAdmin, meilleurClassement, drapeau, phaseAffichee, positionSemaineAffichee
});

// Sondage de la page d'accueil : un vote par compte (non modifiable), resultats visibles
// une fois vote (et pour tous une fois le sondage termine). Affiche sur accueil.html,
// /abcef/ et l'appli. 1er sondage (2026-11-26) : 'pause-noel-2026' (votes gardes en base).
// 2e sondage (2026-12-26, demande explicite de l'utilisateur) : point par point en saison 2.
const SONDAGE_ACCUEIL = {
    id: 'point-par-point-s2',
    question: 'Pour la saison 2, êtes-vous favorable à la mise en place du calcul en point par point ?',
    lien: 'https://www.tenniswebmanager.com/proposition-point-par-point',
    note: 'La réponse avec le plus de voix l\'emportera.',
    options: [
        { valeur: 'oui', libelle: 'Oui, je suis favorable au point par point' },
        { valeur: 'non', libelle: 'Non, je souhaite rester au calcul actuel jeu par jeu' }
    ],
    debut: '2026-12-26T00:00:00+01:00',
    fin: '2027-01-10T20:00:00+01:00'
};
const SONDAGE_VOIR_VOTANTS_USER_ID = 5; // Rowdy
function etatSondage(userId) {
    const s = SONDAGE_ACCUEIL;
    const maintenant = Date.now();
    const ouvert = maintenant >= Date.parse(s.debut) && maintenant <= Date.parse(s.fin);
    const termine = maintenant > Date.parse(s.fin);
    const vote = db.prepare('SELECT choix FROM sondage_votes WHERE sondage_id = ? AND user_id = ?').get(s.id, userId);
    const r = { id: s.id, question: s.question, lien: s.lien || null, note: s.note || null, options: s.options, fin: s.fin, ouvert: ouvert, termine: termine, monVote: vote ? vote.choix : null };
    if (vote || termine) {
        const comptes = {};
        s.options.forEach(function (o) { comptes[o.valeur] = 0; });
        db.prepare('SELECT choix, COUNT(*) AS n FROM sondage_votes WHERE sondage_id = ? GROUP BY choix').all(s.id).forEach(function (x) { comptes[x.choix] = x.n; });
        r.resultats = comptes;
        r.total = Object.values(comptes).reduce(function (a, b) { return a + b; }, 0);
        // Qui a vote quoi (2026-12-26, demande explicite) : UNIQUEMENT pour le compte de
        // Rowdy (id 5), pas pour les autres admins - jamais envoye a personne d'autre.
        if (Number(userId) === SONDAGE_VOIR_VOTANTS_USER_ID) {
            const votants = {};
            s.options.forEach(function (o) { votants[o.valeur] = []; });
            db.prepare('SELECT v.choix, u.pseudo FROM sondage_votes v LEFT JOIN users u ON u.id = v.user_id WHERE v.sondage_id = ? ORDER BY lower(u.pseudo)').all(s.id)
                .forEach(function (x) { if (votants[x.choix]) votants[x.choix].push(x.pseudo || 'Compte supprimé'); });
            r.votants = votants;
        }
    }
    return r;
}
app.get('/api/sondage', (req, res) => {
    try {
        res.json(Object.assign({ success: true }, etatSondage(req.userId)));
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});
app.post('/api/sondage/voter', (req, res) => {
    try {
        const s = SONDAGE_ACCUEIL;
        const choix = String((req.body && req.body.choix) || '');
        if (!s.options.some(function (o) { return o.valeur === choix; })) return res.status(400).json({ error: 'Choix invalide.' });
        const maintenant = Date.now();
        if (maintenant < Date.parse(s.debut) || maintenant > Date.parse(s.fin)) return res.status(400).json({ error: 'Ce sondage est terminé.' });
        const deja = db.prepare('SELECT 1 FROM sondage_votes WHERE sondage_id = ? AND user_id = ?').get(s.id, req.userId);
        if (deja) return res.status(400).json({ error: 'Tu as déjà voté.' });
        db.prepare('INSERT INTO sondage_votes (sondage_id, user_id, choix, date_vote) VALUES (?, ?, ?, ?)').run(s.id, req.userId, choix, new Date().toISOString());
        res.json(Object.assign({ success: true }, etatSondage(req.userId)));
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Lien de telechargement signe d'un fond d'ecran debloque (appli mobile).
app.get('/api/avent/lien-fond', (req, res) => {
    try {
        const chemin = String(req.query.fichier || '');
        const m = /^\/avent\/fonds\/((terre|nuit|indoor|givre|appli)-(telephone|ordinateur)\.png)$/.exec(chemin);
        if (!m) return res.status(400).json({ error: 'Fichier inconnu.' });
        const possede = db.prepare('SELECT 1 FROM cosmetiques WHERE user_id = ? AND code = ?').get(req.userId, 'fond:' + m[2]);
        if (!possede) return res.status(403).json({ error: "Ce fond d'écran se débloque dans le calendrier de l'Avent." });
        const expire = Date.now() + 10 * 60 * 1000;
        res.json({ success: true, url: chemin + '?u=' + req.userId + '&e=' + expire + '&s=' + signerLienFond(req.userId, m[1], expire) });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Notifications que le coach veut recevoir (2026-12-04), pour tout le compte (site, appli,
// web app) : « Tableau tire », « Pronostics ouverts », « Rappel d'XP ». Toutes par defaut.
const TYPES_NOTIF_REGLABLES = ['tableau', 'pronos', 'xp', 'styles', 'ordre', 'desinscription', 'coupe', 'masters'];
function prefsNotif(userId) {
    const prefs = { tableau: true, pronos: true, xp: true, styles: true, ordre: true, desinscription: true, coupe: true, masters: true };
    try {
        const ligne = db.prepare('SELECT notif_prefs FROM users WHERE id = ?').get(userId);
        const lu = ligne && ligne.notif_prefs ? JSON.parse(ligne.notif_prefs) : {};
        TYPES_NOTIF_REGLABLES.forEach(function (t) { if (lu[t] === false) prefs[t] = false; });
    } catch (e) { /* reglage illisible : tout reste active */ }
    return prefs;
}
app.get('/api/notifications/preferences', (req, res) => {
    res.json({ success: true, preferences: prefsNotif(req.userId) });
});
app.post('/api/notifications/preferences', (req, res) => {
    try {
        const prefs = prefsNotif(req.userId);
        TYPES_NOTIF_REGLABLES.forEach(function (t) {
            if (req.body && typeof req.body[t] === 'boolean') prefs[t] = req.body[t];
        });
        db.prepare('UPDATE users SET notif_prefs = ? WHERE id = ?').run(JSON.stringify(prefs), req.userId);
        res.json({ success: true, preferences: prefs });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Coche « lu / fait » d'une ou plusieurs notifications, pour tout le compte (2026-12-03) :
// ids du site et/ou de l'appli (les deux calculent leurs notifications avec leurs propres
// ids ; le site envoie aussi l'alias appli). On garde les 500 plus recentes par compte.
app.post('/api/notifications/retirer', (req, res) => {
    try {
        const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
        const propres = Array.from(new Set(ids.map(function (x) { return String(x || '').trim(); })
            .filter(function (x) { return x && x.length <= 160; }))).slice(0, 100);
        if (propres.length === 0) return res.status(400).json({ error: 'Aucune notification a retirer.' });
        const ins = db.prepare("INSERT OR REPLACE INTO notifications_retirees (user_id, notif_id, date_retrait) VALUES (?, ?, datetime('now'))");
        db.transaction(function () {
            propres.forEach(function (id) { ins.run(req.userId, id); });
            db.prepare(`DELETE FROM notifications_retirees WHERE user_id = ? AND notif_id NOT IN (
                SELECT notif_id FROM notifications_retirees WHERE user_id = ? ORDER BY date_retrait DESC LIMIT 500)`).run(req.userId, req.userId);
        })();
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Calcul des notifications d'un coach : cloche du site et de l'appli (GET /api/notifications)
// ET notifications push sur le telephone (envoyerNotificationsPush), meme source (2026-12-04).
function calculerNotifications(userId) {
    {
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const s = etat.semaine_actuelle;
        const echeance = prochaineEcheanceApres(new Date());
        const jour = echeance.toLocaleDateString('fr-FR', { weekday: 'long', timeZone: 'Europe/Paris' });
        const heure = Number(echeance.toLocaleTimeString('fr-FR', { hour: '2-digit', hour12: false, timeZone: 'Europe/Paris' }).slice(0, 2));
        const avant = jour + ' ' + heure + 'h';
        const nomJ = function (p) {
            const prenom = String(p.prenom || '').trim().toLowerCase().replace(/(^|[\s'-])\p{L}/gu, function (c) { return c.toUpperCase(); });
            return (prenom + ' ' + String(p.nom || '').trim().toUpperCase()).trim();
        };
        const lienTableau = function (t, p) {
            return 'tournoi-detail.html?calendrierId=' + encodeURIComponent(t.calendrier_id) + '&semaine=' + t.semaine + '&playerId=' + p.id + '&onglet=tableau';
        };
        const nbTours = function (t) { return Math.ceil(Math.log2(Math.max(2, t.taille_tableau))); };

        const notifications = [];
        const notifAvent = collectionAvent.notificationAvent(userId);
        if (notifAvent) notifications.push(notifAvent);
        const notifPacks = collectionAvent.notificationPacks(userId);
        if (notifPacks) notifications.push(notifPacks);
        try { collectionAvent.notificationsEchanges(userId).forEach(function (n) { notifications.push(n); }); } catch (e) { console.error('[echanges]', e.message); }
        const joueurs = db.prepare("SELECT * FROM players WHERE user_id = ? AND statut = 'valide' ORDER BY type").all(userId);
        joueurs.forEach(function (p) {
            const nom = nomJ(p);
            const lienFiche = 'joueur.html?type=' + p.type;

            // Tirages effectues, tournoi pas encore commence
            db.prepare(`
                SELECT t.* FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
                WHERE tj.player_id = ? AND tj.est_reel = 1 AND t.statut = 'a_venir' AND COALESCE(t.tour_actuel, 0) = 0
                ORDER BY t.semaine
            `).all(p.id).forEach(function (t) {
                notifications.push({
                    id: 'tirage-' + t.id + '-' + p.id, type: 'tirage', persistante: false,
                    // meme notification dans l'appli (« Tableau publie ») : cochee ici = cochee la-bas
                    alias: 'tableau-' + t.calendrier_id + '~' + t.semaine + '-' + p.id,
                    texte: 'Le tirage du tournoi de ' + t.nom + ' où ' + nom + ' est inscrit' + (p.type === 'joueuse' ? 'e' : '') + ' a été effectué',
                    lien: lienTableau(t, p), lienTexte: 'Voir le tirage', lienAppli: '/tournoi/' + t.calendrier_id + '~' + t.semaine + '?onglet=tableau'
                });
            });

            // XP a placer
            let programmes = 0;
            try {
                const rep = JSON.parse(p.xp_repartition_en_attente || '{}');
                Object.keys(rep).forEach(function (k) { programmes += Number(rep[k]) > 0 ? Number(rep[k]) : 0; });
            } catch (e) { programmes = 0; }
            const aPlacer = (p.points_experience || 0) - programmes;
            if (aPlacer > 0) {
                // Tournoi joue CETTE semaine (ou commence la semaine derniere s'il dure 2
                // semaines), que le joueur y soit encore en lice OU deja elimine : la
                // notification n'arrive qu'une fois le DERNIER match de la semaine de ce
                // tournoi joue (2026-11-26, demande explicite de l'utilisateur - avant, un
                // joueur elimine tot recevait la notification tout de suite) :
                //  - tournoi d'une semaine : finale jouee (statut termine) ;
                //  - 1re semaine d'un tournoi de 2 semaines : 3e tour joue ;
                //  - 2e semaine d'un tournoi de 2 semaines : finale jouee.
                const tournoisSemaine = db.prepare(`
                    SELECT t.* FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
                    WHERE tj.player_id = ? AND tj.est_reel = 1 AND t.semaine IN (?, ?)
                `).all(p.id, s, s - 1).filter(function (t) { return t.semaine === s || nbTours(t) >= 7; });
                const semaineFinie = function (t) {
                    if (t.statut === 'termine') return true;
                    return nbTours(t) >= 7 && t.semaine === s && (t.tour_actuel || 0) >= 3;
                };
                const engages = tournoisSemaine.filter(function (t) { return !semaineFinie(t); });
                const finSemaine1 = tournoisSemaine.length > 0 && tournoisSemaine.every(function (t) { return nbTours(t) >= 7 && t.semaine === s && t.statut !== 'termine'; });
                if (engages.length === 0) {
                    let texte;
                    // Apres un tournoi, pas de nombre d'XP dans la notification : il
                    // trahirait jusqu'ou le joueur est alle (2026-11-28, demande explicite).
                    let apresTournoi = finSemaine1;
                    if (finSemaine1) {
                        texte = 'La 1re semaine du tournoi de ' + tournoisSemaine[0].nom + ' vient de se terminer, pense à répartir tes XP pour ' + nom;
                    } else {
                        const fini = db.prepare(`
                            SELECT t.nom FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
                            WHERE tj.player_id = ? AND tj.est_reel = 1 AND tj.tour_elimine IS NOT NULL AND t.semaine IN (?, ?, ?)
                            ORDER BY t.semaine DESC LIMIT 1
                        `).get(p.id, s, s - 1, s - 2);
                        texte = fini
                            ? 'Le tournoi de ' + fini.nom + ' vient de se terminer, pense à répartir tes XP pour ' + nom
                            : 'Pense à répartir tes XP pour ' + nom;
                        if (fini) apresTournoi = true;
                    }
                    notifications.push({
                        id: 'xp-' + p.id, type: 'xp', persistante: true,
                        texte: texte, detail: (apresTournoi ? 'XP' : aPlacer + ' XP') + ' à placer avant ' + avant,
                        lien: lienFiche, lienTexte: 'Répartir les XP', lienAppli: '/action/' + p.id
                    });
                }
            }

            // ---- Notifications ajoutees le 2026-12-04 (demande explicite de l'utilisateur) ----
            const circuitP = p.type === 'joueur' ? 'ATP' : 'WTA';
            const lienAppliJoueur = '/joueurs?tour=' + circuitP;
            // « La veille a 20h » : la semaine suivante commence a la prochaine echeance
            // (lundi/jeudi 8h, heure de Paris) ; 20h la veille = 12 h avant.
            // (NOTIFS_MAINTENANT_TEST : heure simulee, tests en local uniquement)
            const veilleSoir = (process.env.NOTIFS_MAINTENANT_TEST ? Date.parse(process.env.NOTIFS_MAINTENANT_TEST) : Date.now()) >= echeance.getTime() - 12 * 3600 * 1000;
            const suivante = s + 1;
            const phaseSuivante = phaseDeSemaine(suivante);
            const semaineSuivanteJouable = phaseSuivante.type === 'tournoi' && phaseSuivante.positionSemaine !== LONGUEUR_SAISON - 2;

            // Styles de jeu pas choisis : tournoi de la semaine suivante, tableau tire,
            // aucun style valide, a partir de 20h la veille du premier match.
            if (veilleSoir) {
                db.prepare(`
                    SELECT t.id, t.nom, t.calendrier_id, t.semaine, tj.style_choisi FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
                    WHERE tj.player_id = ? AND tj.est_reel = 1 AND t.semaine = ? AND t.statut = 'a_venir' AND COALESCE(t.tour_actuel, 0) = 0
                `).all(p.id, suivante).forEach(function (t) {
                    let styles = [];
                    try { styles = JSON.parse(t.style_choisi || '[]'); } catch (e) { styles = []; }
                    if (Array.isArray(styles) && styles.length > 0) return;
                    notifications.push({ id: 'styles-' + t.id + '-' + p.id, type: 'styles', persistante: false,
                        texte: 'Choisis les styles de jeu de ' + nom + ' pour ' + t.nom, detail: 'Le tournoi commence demain matin',
                        lien: lienFiche, lienTexte: 'Choisir les styles', lienAppli: lienAppliJoueur });
                });
            }

            // Ordre de la semaine pas donne : rien de planifie pour la semaine suivante
            // (sinon elle est perdue), a partir de 20h la veille du changement de semaine.
            if (veilleSoir && semaineSuivanteJouable) {
                const planifie = db.prepare('SELECT 1 FROM plannings WHERE player_id = ? AND semaine = ?').get(p.id, suivante);
                const enTournoi = db.prepare(`
                    SELECT 1 FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
                    WHERE tj.player_id = ? AND tj.est_reel = 1 AND (t.semaine = ? OR (t.semaine = ? AND t.taille_tableau > 64 AND tj.tour_elimine IS NULL))
                `).get(p.id, suivante, s);
                const enCoupe = joueursEngagesCoupeDavis(p, suivante, suivante).length > 0;
                if (!planifie && !enTournoi && !enCoupe) {
                    notifications.push({ id: 'ordre-' + p.id + '-s' + suivante, type: 'ordre', persistante: false,
                        texte: 'Donne l\'ordre de la semaine prochaine pour ' + nom, detail: 'Sinon la semaine est perdue (avant ' + avant + ')',
                        lien: lienFiche, lienTexte: 'Donner l\'ordre', lienAppli: '/action/' + p.id });
                }
            }

            // Desinscription forcee (blesse sans repos planifie) : affichee 7 jours.
            db.prepare(`
                SELECT id, calendrier_id, semaine, horodatage FROM inscription_historique
                WHERE player_id = ? AND source = 'blesse_sans_repos' AND action = 'desinscription' AND resultat = 'ok' AND horodatage >= ?
                ORDER BY id DESC
            `).all(p.id, new Date(Date.now() - 7 * 86400000).toISOString()).forEach(function (h) {
                const entree = CALENDRIER_TOURNOIS.find(function (c) { return c.id === h.calendrier_id; });
                notifications.push({ id: 'desinscription-' + h.id, type: 'desinscription', persistante: false,
                    texte: nom + ' a été désinscrit' + (p.type === 'joueuse' ? 'e' : '') + ' ' + (entree ? (/^[aeiouyhàâéèêîôû]/i.test(entree.nom) ? "d'" : 'de ') + entree.nom : "d'un tournoi"),
                    detail: 'Blessé' + (p.type === 'joueuse' ? 'e' : '') + ' sans repos planifié avant le tournoi',
                    lien: lienFiche, lienTexte: 'Voir la fiche', lienAppli: lienAppliJoueur });
            });

            // Coupe Davis / BJK Cup : vote du capitaine, action du capitaine, selection et style.
            try {
                const saisonC = nombreSaisonAffichee();
                const phaseC = phaseDeSemaine(s);
                const nomCoupe = circuitP === 'ATP' ? 'Coupe Davis' : 'BJK Cup';
                const dansLeTableau = saisonC >= 2 && !!db.prepare('SELECT 1 FROM coupe_equipes WHERE saison = ? AND circuit = ? AND (nation_domicile = ? OR nation_exterieur = ?)')
                    .get(saisonC, circuitP, p.nationalite, p.nationalite);
                if (dansLeTableau) {
                    if (phaseC.type === 'tournoi' && phaseC.positionSemaine === 1) {
                        const nbCandidats = db.prepare('SELECT COUNT(*) AS n FROM coupe_candidatures WHERE saison = ? AND circuit = ? AND nation = ?').get(saisonC, circuitP, p.nationalite).n;
                        const aVote = db.prepare('SELECT 1 FROM coupe_votes WHERE saison = ? AND circuit = ? AND nation = ? AND votant_player_id = ?').get(saisonC, circuitP, p.nationalite, p.id);
                        if (nbCandidats > 0 && !aVote) {
                            notifications.push({ id: 'coupe-vote-' + saisonC + '-' + p.id, type: 'coupe', persistante: false,
                                texte: 'Vote pour le capitaine de ' + p.nationalite + ' (' + nomCoupe + ')', detail: 'Vote de ' + nom + ', ouvert cette semaine',
                                lien: 'capitanat.html', lienTexte: 'Voter', lienAppli: '/capitanat' });
                        }
                    }
                    const capitaine = capitaineDe(saisonC, circuitP, p.nationalite);
                    if (capitaine && Number(capitaine) === Number(p.id)) {
                        const etape = etapeActionCapitaineEnAttente(saisonC, circuitP, p.nationalite);
                        if (etape) notifications.push({ id: 'coupe-capitaine-' + etape + '-' + p.id + '-s' + s, type: 'coupe', persistante: false,
                            texte: (etape === 'surface' ? 'Capitaine : choisis la surface' : 'Capitaine : choisis les joueurs') + ' de la prochaine rencontre de ' + nomCoupe,
                            detail: p.nationalite + ' · à faire cette semaine', lien: 'capitanat.html', lienTexte: 'Capitanat', lienAppli: '/capitanat' });
                    }
                    db.prepare(`SELECT * FROM coupe_equipes WHERE saison = ? AND circuit = ? AND (nation_domicile = ? OR nation_exterieur = ?) AND statut != 'termine' AND semaine > ?`)
                        .all(saisonC, circuitP, p.nationalite, p.nationalite, s).forEach(function (tie) {
                            const compo = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(tie.id, p.nationalite);
                            if (!compo) return;
                            const postes = [['joueur_a_est_reel', 'joueur_a_id'], ['joueur_b_est_reel', 'joueur_b_id'], ['double_j1_est_reel', 'double_j1_id'], ['double_j2_est_reel', 'double_j2_id']];
                            if (!postes.some(function (x) { return compo[x[0]] && Number(compo[x[1]]) === Number(p.id); })) return;
                            const adversaire = tie.nation_domicile === p.nationalite ? tie.nation_exterieur : tie.nation_domicile;
                            const styleManque = styleEnAttentePourJoueur(p.id, p.nationalite, circuitP);
                            notifications.push({ id: 'coupe-selection-' + tie.id + '-' + p.id + (styleManque ? '-style' : ''), type: 'coupe', persistante: false,
                                texte: nom + ' est sélectionné' + (p.type === 'joueuse' ? 'e' : '') + ' en ' + nomCoupe + ' contre ' + adversaire,
                                detail: styleManque ? 'Choisis son style cette semaine' : null,
                                lien: 'capitanat.html', lienTexte: 'Voir la rencontre', lienAppli: '/capitanat' });
                        });
                }
            } catch (e) { /* jamais bloquant pour les autres notifications */ }

            // Qualification aux Masters (tableau des Finals cree, joueur parmi les 8).
            db.prepare(`
                SELECT t.id, t.nom, t.calendrier_id, t.semaine FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
                WHERE tj.player_id = ? AND tj.est_reel = 1 AND t.categorie = 'finals' AND t.statut = 'a_venir' AND COALESCE(t.tour_actuel, 0) = 0
            `).all(p.id).forEach(function (t) {
                notifications.push({ id: 'masters-' + t.id + '-' + p.id, type: 'masters', persistante: false,
                    texte: nom + ' est qualifié' + (p.type === 'joueuse' ? 'e' : '') + ' pour les ' + t.nom, detail: 'Top 8 de la Race',
                    lien: lienTableau(t, p), lienTexte: 'Voir le tournoi', lienAppli: '/tournoi/' + t.calendrier_id + '~' + t.semaine + '?onglet=inscrits' });
            });

            // Points de disposition en attente
            if ((p.points_dispositions_a_retirer || 0) > 0) {
                notifications.push({ id: 'dispo-retirer-' + p.id, type: 'dispositions', persistante: true,
                    texte: nom + ' doit retirer ' + p.points_dispositions_a_retirer + ' point(s) de disposition', lien: lienFiche, lienTexte: 'Retirer les points', lienAppli: '/action/' + p.id });
            } else if ((p.points_dispositions_a_gagner || 0) > 0 && !p.dispositions_gain_en_attente) {
                notifications.push({ id: 'dispo-gagner-' + p.id, type: 'dispositions', persistante: true,
                    texte: nom + ' a ' + p.points_dispositions_a_gagner + ' point(s) de disposition à placer', detail: 'À placer avant ' + avant,
                    lien: lienFiche, lienTexte: 'Placer les points', lienAppli: '/action/' + p.id });
            } else if ((p.points_dispositions_a_deplacer || 0) > 0 && !p.dispositions_deplacement_en_attente) {
                notifications.push({ id: 'dispo-deplacer-' + p.id + '-s' + s, alias: 'dispo-move-' + p.id + '-s' + s, type: 'dispositions', persistante: false,
                    texte: nom + ' peut déplacer 1 point de disposition (Coaching mental)', lien: lienFiche, lienTexte: 'Déplacer le point', lienAppli: '/action/' + p.id });
            }
        });

        // Pronostics de la semaine prochaine ouverts (tableau tire, pas commence) et
        // pas tous faits.
        const pronos = db.prepare(`
            SELECT t.id, p.id AS pronostic_id FROM tournois t
            LEFT JOIN pronostics p ON p.tournoi_id = t.id AND p.user_id = ?
            WHERE t.statut = 'a_venir' AND COALESCE(t.tour_actuel, 0) = 0 AND t.semaine = ?
        `).all(userId, s + 1);
        if (pronos.length > 0 && pronos.some(function (t) { return !t.pronostic_id; })) {
            notifications.push({ id: 'pronos-s' + (s + 1), type: 'pronos', persistante: false,
                texte: 'Les pronos de la semaine prochaine sont ouverts', lien: 'pronostics.html', lienTexte: 'Faire mes pronos', lienAppli: '/pronostics' });
        }

        // Notifications cochees « lu / fait » sur n'importe quel appareil du compte (site ou
        // appli, 2026-12-03) : chaque client masque celles dont l'id ou l'alias y figure.
        const retirees = db.prepare('SELECT notif_id FROM notifications_retirees WHERE user_id = ? ORDER BY date_retrait DESC LIMIT 500')
            .all(userId).map(function (r) { return r.notif_id; });
        // Notifications desactivees par le coach (Plus > Notifications / reglages de la cloche)
        const preferences = prefsNotif(userId);
        const typeReglage = { tirage: 'tableau', pronos: 'pronos', xp: 'xp', styles: 'styles', ordre: 'ordre', desinscription: 'desinscription', coupe: 'coupe', masters: 'masters' };
        const gardees = notifications.filter(function (n) { return !typeReglage[n.type] || preferences[typeReglage[n.type]]; });
        return { notifications: gardees, retirees: retirees, preferences: preferences, semaine: s };
    }
}

app.get('/api/notifications', (req, res) => {
    try {
        const r = calculerNotifications(req.userId);
        res.json({ success: true, notifications: r.notifications, retirees: r.retirees, preferences: r.preferences });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// ---------------------------------------------------------------------------
// Notifications PUSH (web app installee : iPhone depuis iOS 16.4, Android, ordinateur),
// 2026-12-04. Le site envoie lui-meme les notifications (protocole Web Push) : les cles
// d'envoi (VAPID) sont generees une fois et gardees en base, rien a regler sur Railway.
// Chaque notification de la cloche (deja filtree par les reglages du coach, sans celles
// cochees « lu ») est envoyee UNE fois ; a l'abonnement, celles deja presentes sont
// marquees envoyees (pas de rafale).
// ---------------------------------------------------------------------------
const webpush = require('web-push');
let clesPush = db.prepare('SELECT cle_publique, cle_privee FROM push_config WHERE id = 1').get();
if (!clesPush) {
    const k = webpush.generateVAPIDKeys();
    db.prepare('INSERT INTO push_config (id, cle_publique, cle_privee) VALUES (1, ?, ?)').run(k.publicKey, k.privateKey);
    clesPush = { cle_publique: k.publicKey, cle_privee: k.privateKey };
}
webpush.setVapidDetails('mailto:contact@tenniswebmanager.com', clesPush.cle_publique, clesPush.cle_privee);

// cle d'envoi : une notification « persistante » (XP a placer...) revient chaque semaine
function clePush(n, semaine) { return n.persistante ? n.id + '-s' + semaine : n.id; }
function notificationsAPousser(userId) {
    const r = calculerNotifications(userId);
    const retirees = new Set(r.retirees);
    return {
        semaine: r.semaine,
        liste: r.notifications.filter(function (n) { return !retirees.has(n.id) && !(n.alias && retirees.has(n.alias)); })
    };
}
function marquerPushEnvoyes(userId, cles) {
    const ins = db.prepare("INSERT OR IGNORE INTO push_envoyes (user_id, cle, date_envoi) VALUES (?, ?, datetime('now'))");
    cles.forEach(function (c) { ins.run(userId, c); });
}

app.get('/api/push/cle-publique', (req, res) => {
    res.json({ success: true, cle: clesPush.cle_publique });
});
app.post('/api/push/abonner', (req, res) => {
    try {
        const a = req.body && req.body.abonnement;
        const endpoint = a && String(a.endpoint || '');
        const p256dh = a && a.keys && String(a.keys.p256dh || '');
        const auth = a && a.keys && String(a.keys.auth || '');
        if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth || p256dh.length > 200 || auth.length > 100) {
            return res.status(400).json({ error: 'Abonnement invalide.' });
        }
        const existant = db.prepare('SELECT user_id FROM push_abonnements WHERE endpoint = ?').get(endpoint);
        db.prepare(`INSERT INTO push_abonnements (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
            ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`).run(req.userId, endpoint, p256dh, auth);
        // pas de rafale : ce qui est deja dans la cloche n'est pas envoye. Seulement pour un
        // NOUVEL abonnement : l'appli renvoie le sien a chaque ouverture (2026-12-10), ca ne
        // doit pas avaler les notifications en attente d'envoi
        if (!existant || existant.user_id !== req.userId) {
            const r = notificationsAPousser(req.userId);
            marquerPushEnvoyes(req.userId, r.liste.map(function (n) { return clePush(n, r.semaine); }));
        }
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});
app.post('/api/push/desabonner', (req, res) => {
    try {
        const endpoint = String((req.body && req.body.endpoint) || '');
        db.prepare('DELETE FROM push_abonnements WHERE endpoint = ? AND user_id = ?').run(endpoint, req.userId);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

async function envoyerPush(abonnement, contenu) {
    try {
        await webpush.sendNotification({ endpoint: abonnement.endpoint, keys: { p256dh: abonnement.p256dh, auth: abonnement.auth } }, JSON.stringify(contenu), { TTL: 12 * 3600 });
    } catch (e) {
        // telephone desabonne (appli supprimee, autorisation retiree) : on l'oublie
        if (e && (e.statusCode === 404 || e.statusCode === 410)) {
            console.log('[push] abonnement expire oublie (user ' + abonnement.user_id + ', ' + String(abonnement.endpoint).slice(8, 30) + ')');
            db.prepare('DELETE FROM push_abonnements WHERE id = ?').run(abonnement.id);
        }
        else console.error('[push] echec d\'envoi :', e && (e.statusCode || e.message));
    }
}

// Test : « Envoyer une notification d'essai » depuis Plus > Notifications
app.post('/api/push/essai', async (req, res) => {
    try {
        const abos = db.prepare('SELECT * FROM push_abonnements WHERE user_id = ?').all(req.userId);
        if (!abos.length) return res.status(400).json({ error: 'Aucun téléphone abonné.' });
        await Promise.all(abos.map(function (a) { return envoyerPush(a, { titre: 'Tennis Web Manager', texte: 'Les notifications fonctionnent sur ce téléphone.', url: '/appli/' }); }));
        res.json({ success: true, nb: abos.length });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

let pushEnCours = false;
async function envoyerNotificationsPush() {
    if (pushEnCours) return;
    pushEnCours = true;
    try {
        const users = db.prepare('SELECT DISTINCT user_id FROM push_abonnements').all().map(function (r) { return r.user_id; });
        for (const userId of users) {
            let r;
            try { r = notificationsAPousser(userId); } catch (e) { console.error('[push] calcul', userId, e.message); continue; }
            const deja = new Set(db.prepare('SELECT cle FROM push_envoyes WHERE user_id = ?').all(userId).map(function (x) { return x.cle; }));
            const nouvelles = r.liste.filter(function (n) { return !deja.has(clePush(n, r.semaine)); });
            if (!nouvelles.length) continue;
            marquerPushEnvoyes(userId, nouvelles.map(function (n) { return clePush(n, r.semaine); }));
            const abos = db.prepare('SELECT * FROM push_abonnements WHERE user_id = ?').all(userId);
            for (const n of nouvelles) {
                const contenu = { titre: 'Tennis Web Manager', texte: n.texte + (n.detail ? ' · ' + n.detail : ''), url: '/appli' + (n.lienAppli || '/accueil'), tag: n.id };
                for (const a of abos) await envoyerPush(a, contenu);
            }
        }
        // menage : envois de plus de 60 jours
        db.prepare("DELETE FROM push_envoyes WHERE date_envoi < datetime('now', '-60 days')").run();
    } catch (e) {
        console.error('[push] erreur :', e.message);
    } finally {
        pushEnCours = false;
    }
}
setInterval(envoyerNotificationsPush, 5 * 60 * 1000);
setTimeout(envoyerNotificationsPush, 30 * 1000);

app.get('/api/pronostics/disponibles/:userId', (req, res) => {
    try {
        const userId = req.userId;
        const tournois = db.prepare(`
            SELECT tournois.id, tournois.calendrier_id, tournois.nom, tournois.circuit, tournois.categorie, tournois.semaine, tournois.surface,
                   pronostics.id AS pronostic_id
            FROM tournois
            LEFT JOIN pronostics ON pronostics.tournoi_id = tournois.id AND pronostics.user_id = ?
            WHERE tournois.statut = 'a_venir'
            ORDER BY tournois.semaine, tournois.nom
        `).all(userId);
        tournois.forEach(function (t) {
            t.dejaPronostique = !!t.pronostic_id;
            t.type = typePronostic(t);
            // surface (+ salle) pour colorer l'onglet du tournoi (2026-12-28)
            const entreeCal = CALENDRIER_TOURNOIS.find(function (e) { return e.id === t.calendrier_id; }) || {};
            t.surface = t.surface || entreeCal.surface || null;
            t.indoor = !!entreeCal.indoor;
            delete t.pronostic_id;
        });
        res.json({ success: true, tournois });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Favoris d'un tournoi (2026-12-15, demande utilisateur) : des que le 1er match est
// joue (pronostics figes), nombre de coachs ayant place chaque joueur vainqueur, du
// plus au moins choisi ; puis les joueurs que leur PROPRE coach a places vainqueurs.
// null avant (sinon on verrait les choix des autres pendant la saisie). Affiche dans
// l'onglet « Favoris » de la fiche tournoi (site + appli).
function favorisTournoi(tournoi) {
    if (!tournoi) return null;
    const tournoiId = tournoi.id;
    const unMatchJoue = tournoi.tour_actuel > 0 || tournoi.statut === 'termine'
        || !!db.prepare('SELECT 1 FROM tournoi_matchs WHERE tournoi_id = ? LIMIT 1').get(tournoiId);
    if (!unMatchJoue) return null;
    const parId = {};
    db.prepare('SELECT * FROM tournoi_joueurs WHERE tournoi_id = ?').all(tournoiId).forEach(function (e) { parId[e.id] = e; });
    const coachDe = {};
    const userDuJoueur = function (e) {
        if (!e.est_reel || !e.player_id) return null;
        if (!(e.player_id in coachDe)) {
            const pl = db.prepare('SELECT user_id FROM players WHERE id = ?').get(e.player_id);
            coachDe[e.player_id] = pl ? pl.user_id : null;
        }
        return coachDe[e.player_id];
    };
    const decompte = {};
    const coachLaChoisi = [];
    db.prepare('SELECT user_id, predictions FROM pronostics WHERE tournoi_id = ?').all(tournoiId).forEach(function (p) {
        let pred = null;
        try { pred = JSON.parse(p.predictions); } catch (e) { pred = null; }
        const v = pred && pred.vainqueur;
        const e = v != null ? parId[v] : null;
        if (!e || e.nom === 'BYE') return;
        decompte[e.id] = (decompte[e.id] || 0) + 1;
        if (userDuJoueur(e) === p.user_id) coachLaChoisi.push(e);
    });
    const fiche = function (e) {
        const u = userDuJoueur(e);
        return { id: e.id, nom: e.nom, drapeau: drapeau(e.nationalite), coachPseudo: u ? nomCoach(u) : null,
            playerId: e.est_reel ? e.player_id : null, rivalId: e.est_reel ? null : (e.rival_id || null) };
    };
    return {
        classement: Object.keys(decompte).map(function (id) { return Object.assign(fiche(parId[id]), { nb: decompte[id] }); })
            .sort(function (a, b) { return b.nb - a.nb || String(a.nom).localeCompare(String(b.nom)); }),
        parSonCoach: coachLaChoisi.map(fiche).sort(function (a, b) { return String(a.nom).localeCompare(String(b.nom)); }),
        points: pronosEnCoursTournoi(tournoi)
    };
}

app.get('/api/pronostics/tournoi/:tournoiId', (req, res) => {
    try {
        const { tournoiId } = req.params;
        const userId = req.userId;

        const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
        if (!tournoi) {
            return res.status(404).json({ error: 'Tournoi introuvable.' });
        }

        const entrants = db.prepare('SELECT * FROM tournoi_joueurs WHERE tournoi_id = ? ORDER BY position_tableau').all(tournoiId);
        entrants.forEach(function (e) {
            e.drapeau = drapeau(e.nationalite);
            // Pseudo du coach (2026-09-12, demande explicite) : uniquement pour un
            // vrai joueur - un rival/lambda n'a pas de coach, reste sans parenthese.
            if (e.est_reel && e.player_id) {
                const player = db.prepare('SELECT user_id FROM players WHERE id = ?').get(e.player_id);
                if (player) e.coachPseudo = nomCoach(player.user_id);
            }
        });

        masquerConfidentielTableau(entrants, userId);

        let taillePuissance2 = 1;
        while (taillePuissance2 < tournoi.taille_tableau) taillePuissance2 *= 2;

        const type = typePronostic(tournoi);

        let pronosticActuel = null;
        if (userId) {
            const ligne = db.prepare('SELECT predictions, points_gagnes FROM pronostics WHERE tournoi_id = ? AND user_id = ?').get(tournoiId, userId);
            if (ligne) {
                let predictions = null;
                try { predictions = JSON.parse(ligne.predictions); } catch (e) { predictions = null; }
                pronosticActuel = { predictions, pointsGagnes: ligne.points_gagnes };
            }
        }

        // Meme regle que /api/pronostics (POST) : verrouille des que la semaine du
        // tournoi a commence, pas seulement une fois entierement termine.
        const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
        const verrouille = tournoi.statut !== 'a_venir' || semaineActuelle >= tournoi.semaine;

        const favoris = favorisTournoi(tournoi);

        res.json({
            favoris,
            success: true,
            tournoi: { id: tournoi.id, nom: tournoi.nom, circuit: tournoi.circuit, categorie: tournoi.categorie, statut: tournoi.statut, semaine: tournoi.semaine },
            verrouille,
            type,
            entrants: type === 'simple' ? reelsOuTousSiVide(entrants.filter(function (e) { return e.nom !== 'BYE'; })) : null,
            tranchesHuitiemes: type === 'cascade' ? trancheHuitiemes(entrants, taillePuissance2) : null,
            pronosticActuel
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/pronostics', (req, res) => {
    try {
        const userId = req.userId;
        const { tournoiId, predictions } = req.body;

        const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
        if (!tournoi) {
            return res.status(404).json({ error: 'Tournoi introuvable.' });
        }
        // tournois.statut ne repasse a 'termine' qu'une fois TOUS les tours joues -
        // il reste 'a_venir' pendant toute la duree du tournoi (tour_actuel avance
        // de 0 a la fin sans jamais changer le statut), donc se fier uniquement au
        // statut laissait les pronostics modifiables jusqu'a la toute fin du
        // tournoi au lieu de son debut (bug signale par l'utilisateur, 2026-08-20).
        // Bloque desormais des que la semaine du tournoi a commence, meme regle que
        // les styles de jeu.
        const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
        if (tournoi.statut !== 'a_venir' || semaineActuelle >= tournoi.semaine) {
            return res.status(400).json({ error: 'Les pronostics ne sont plus modifiables pour ce tournoi (tableau pas encore tire, ou tournoi deja commence).' });
        }

        const type = typePronostic(tournoi);
        const entrants = db.prepare('SELECT id, nom, position_tableau FROM tournoi_joueurs WHERE tournoi_id = ? ORDER BY position_tableau').all(tournoiId);

        if (type === 'simple') {
            if (!predictions || typeof predictions.vainqueur !== 'number') {
                return res.status(400).json({ error: 'Pronostic invalide.' });
            }
            const cible = entrants.find(function (e) { return e.id === predictions.vainqueur; });
            if (!cible || cible.nom === 'BYE') {
                return res.status(400).json({ error: 'Joueur pronostique introuvable dans ce tableau.' });
            }
        } else {
            let taillePuissance2 = 1;
            while (taillePuissance2 < tournoi.taille_tableau) taillePuissance2 *= 2;
            const tranches = trancheHuitiemes(entrants, taillePuissance2);
            if (!predictions || !validerCascade(predictions, tranches)) {
                return res.status(400).json({ error: 'Pronostic incoherent - verifie que chaque tour ne reprend que tes propres choix du tour precedent.' });
            }
        }

        db.prepare(`
            INSERT INTO pronostics (user_id, tournoi_id, predictions) VALUES (?, ?, ?)
            ON CONFLICT(user_id, tournoi_id) DO UPDATE SET predictions = excluded.predictions
        `).run(userId, tournoiId, JSON.stringify(predictions));

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Classement des coachs par points de pronostics cumules (pas un classement de
// joueurs de tennis) - le nom affiche pour chaque coach reprend celui de son
// personnage reel sur le circuit concerne, jamais son email (coherent avec le
// reste du jeu, ou personne n'expose son adresse aux autres coachs).
function classementPronosParCircuit(circuit) {
    return db.prepare(`
        SELECT p.user_id, SUM(p.points_gagnes) AS points
        FROM pronostics p
        JOIN tournois t ON t.id = p.tournoi_id
        WHERE p.points_gagnes IS NOT NULL AND t.circuit = ?
        GROUP BY p.user_id
        ORDER BY points DESC
    `).all(circuit);
}

function classementPronosCombine() {
    return db.prepare(`
        SELECT p.user_id, SUM(p.points_gagnes) AS points
        FROM pronostics p
        WHERE p.points_gagnes IS NOT NULL
        GROUP BY p.user_id
        ORDER BY points DESC
    `).all();
}

// Normalise une casse "Prenom" (premiere lettre de chaque mot en majuscule, le
// reste en minuscule) - meme regle que formaterNom() cote frontend (dupliquee la-
// bas faute de fichier JS partage), appliquee ici aux pseudos de coach.
function capitaliserPrenom(texte) {
    return (texte || '').toLowerCase().replace(/(^|[\s'-])\p{L}/gu, function (c) { return c.toUpperCase(); });
}

// Identite d'un coach = son pseudo (users.pseudo, obligatoire a l'inscription) -
// jamais le nom de l'un de ses personnages, qui n'a rien a voir avec le coach lui-
// meme. Independant du circuit desormais (un seul pseudo par compte), le fallback
// "Coach #id" ne sert que pour les comptes crees avant l'ajout de ce champ.
function nomCoach(userId) {
    const user = db.prepare('SELECT pseudo FROM users WHERE id = ?').get(userId);
    return user && user.pseudo ? capitaliserPrenom(user.pseudo) : ('Coach #' + userId);
}

// Historique complet des pronostics du coach connecte, tous tournois confondus,
// resolus ou non (2026-09-14, demande explicite : "Mes anciens pronos" sur
// pronostics.html). Un pronostic n'existe jamais pour une semaine "Saison 0" (la
// periode simulee par des bots avant le vrai debut de la partie) puisque seuls de
// vrais coachs en posent, qui n'existaient pas encore a ce moment-la - aucun
// filtre de saison necessaire ici, contrairement aux palmares qui incluent aussi
// des victoires de rivaux.
app.get('/api/pronostics/historique/:userId', (req, res) => {
    try {
        const userId = req.userId;
        const lignes = db.prepare(`
            SELECT p.tournoi_id, p.predictions, p.points_gagnes,
                   t.nom AS tournoi_nom, t.circuit, t.categorie, t.semaine, t.statut
            FROM pronostics p
            JOIN tournois t ON t.id = p.tournoi_id
            WHERE p.user_id = ?
            ORDER BY t.semaine DESC, p.tournoi_id DESC
        `).all(userId);

        const historique = lignes.map(function (l) {
            let predictions = null;
            try { predictions = JSON.parse(l.predictions); } catch (e) { predictions = null; }
            const vainqueurId = predictions ? predictions.vainqueur : null;
            const entrant = vainqueurId ? db.prepare('SELECT nom, nationalite FROM tournoi_joueurs WHERE id = ?').get(vainqueurId) : null;

            return {
                tournoiId: l.tournoi_id,
                tournoiNom: l.tournoi_nom,
                circuit: l.circuit,
                categorie: l.categorie,
                positionSemaine: positionSemaineAffichee(l.semaine),
                numeroSaison: phaseAffichee(l.semaine).numeroSaison,
                type: typePronostic({ categorie: l.categorie }),
                statutTournoi: l.statut,
                vainqueurPronostique: entrant ? entrant.nom : null,
                drapeauVainqueur: entrant ? drapeau(entrant.nationalite) : null,
                pointsGagnes: l.points_gagnes
            };
        });

        res.json({ success: true, historique });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Detail public (n'importe quel coach, pas seulement l'appelant - meme logique que
// /api/classement/detail) utilise par le bouton "?" du classement Pronos sur
// classements.html : liste tournoi par tournoi les points marques par ce coach,
// contrairement a /api/pronostics/historique/:userId qui ne renvoie jamais que
// l'historique de l'appelant (req.userId), pas d'un coach arbitraire.
app.get('/api/pronostics/detail/:userId', (req, res) => {
    try {
        const userId = req.params.userId;
        const lignes = db.prepare(`
            SELECT p.points_gagnes, p.tournoi_id, t.nom AS tournoi_nom, t.circuit, t.categorie, t.semaine, t.statut
            FROM pronostics p
            JOIN tournois t ON t.id = p.tournoi_id
            WHERE p.user_id = ?
            ORDER BY t.semaine DESC, p.tournoi_id DESC
        `).all(userId);
        const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;

        // Filtre optionnel par circuit (?circuit=ATP|WTA) : le classement Pronos ATP n'a pas
        // a montrer les tournois WTA (et inversement) ; absent = tous (classement combine).
        const circuitDemande = (req.query || {}).circuit === 'ATP' || (req.query || {}).circuit === 'WTA' ? req.query.circuit : null;

        const detail = lignes.filter(function (l) { return !circuitDemande || l.circuit === circuitDemande; }).map(function (l) {
            return {
                tournoiId: l.tournoi_id,
                // Le pronostic d'un autre coach n'est consultable qu'une fois verrouille
                // (tournoi commence) - avant, cela permettrait de copier ses choix.
                consultable: l.statut !== 'a_venir' || semaineActuelle >= l.semaine,
                tournoiNom: l.tournoi_nom,
                circuit: l.circuit,
                positionSemaine: positionSemaineAffichee(l.semaine),
                numeroSaison: phaseAffichee(l.semaine).numeroSaison,
                pointsGagnes: l.points_gagnes
            };
        });
        const total = detail.reduce(function (acc, d) { return acc + (d.pointsGagnes || 0); }, 0);

        res.json({ success: true, detail, total });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Pronostic d'un coach precis pour un tournoi precis (clic sur les points dans le detail
// du classement Pronos, classements.html) - lecture publique, comme /api/pronostics/detail,
// MAIS uniquement une fois le pronostic verrouille (tournoi commence), pour qu'on ne puisse
// pas copier les choix d'un autre coach avant le coup d'envoi. Chaque choix est accompagne
// de son etat reel ('juste' / 'faux' / 'en_cours') d'apres tournoi_joueurs.tour_elimine.
app.get('/api/pronostics/vue/:userId/:tournoiId', (req, res) => {
    try {
        const { userId, tournoiId } = req.params;
        const tournoi = db.prepare('SELECT * FROM tournois WHERE id = ?').get(tournoiId);
        if (!tournoi) return res.status(404).json({ error: 'Tournoi introuvable.' });

        const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
        if (tournoi.statut === 'a_venir' && semaineActuelle < tournoi.semaine) {
            return res.status(403).json({ error: 'Ce pronostic sera visible une fois le tournoi commencé.' });
        }

        const ligne = db.prepare('SELECT predictions, points_gagnes FROM pronostics WHERE user_id = ? AND tournoi_id = ?').get(userId, tournoiId);
        if (!ligne) return res.status(404).json({ error: 'Aucun pronostic pour ce tournoi.' });
        let predictions = null;
        try { predictions = JSON.parse(ligne.predictions); } catch (e) { predictions = null; }
        if (!predictions) return res.status(404).json({ error: 'Pronostic illisible.' });

        const entrants = db.prepare('SELECT id, nom, nationalite, tour_elimine FROM tournoi_joueurs WHERE tournoi_id = ?').all(tournoiId);
        const parId = new Map(entrants.map(function (e) { return [e.id, e]; }));
        const type = typePronostic(tournoi);
        const labelsTours = type === 'cascade' ? calculerLabelsTours(tournoi.taille_tableau, tournoi.format) : null;

        // etat reel d'un choix pour un tour donne (tourCible = null : le vainqueur)
        function etat(id, tourCible) {
            const e = parId.get(id);
            if (!e) return 'en_cours';
            const reel = e.tour_elimine;
            if (tourCible === null) return reel === 'Vainqueur' ? 'juste' : (reel ? 'faux' : 'en_cours');
            if (!reel) return 'en_cours'; // toujours en lice
            return aAtteintTour(reel, tourCible, labelsTours) ? 'juste' : 'faux';
        }
        function choix(id, tourCible) {
            const e = parId.get(id);
            return { nom: e ? e.nom : '?', drapeau: e ? drapeau(e.nationalite) : null, etat: etat(id, tourCible) };
        }

        const resultat = {
            success: true,
            coach: nomCoach(userId),
            tournoi: { nom: tournoi.nom, circuit: tournoi.circuit, categorie: tournoi.categorie },
            type,
            pointsGagnes: ligne.points_gagnes
        };
        if (type === 'simple') {
            resultat.vainqueur = choix(predictions.vainqueur, null);
        } else {
            resultat.tours = BAREME_CASCADE.map(function (etape) {
                return { cle: etape.cle, libelle: etape.tour, choix: (predictions[etape.cle] || []).map(function (id) { return choix(id, etape.tour); }) };
            });
            resultat.vainqueur = choix(predictions.vainqueur, null);
        }
        res.json(resultat);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// "Pronos des autres coachs" (2026-12-24, demande explicite de l'utilisateur) :
// liste des tournois dont les pronostics sont DEJA VISIBLES (meme regle que
// /api/pronostics/vue : tournoi commence ou termine) et, pour le tournoi choisi,
// la liste des coachs qui l'ont pronostique. Le contenu d'un prono se lit
// ensuite via /api/pronostics/vue/:userId/:tournoiId.
app.get('/api/pronostics/autres', (req, res) => {
    try {
        const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
        const tournois = db.prepare(`
            SELECT t.id, t.nom, t.circuit, t.categorie, t.semaine, t.statut, t.taille_tableau, t.format, COUNT(p.id) AS nb
            FROM tournois t JOIN pronostics p ON p.tournoi_id = t.id
            WHERE NOT (t.statut = 'a_venir' AND ? < t.semaine)
            GROUP BY t.id
            ORDER BY t.semaine DESC, CASE WHEN t.categorie IN ('slam', '1000') THEN 0 ELSE 1 END, t.circuit, t.nom
            LIMIT 80
        `).all(semaineActuelle).map(function (t) {
            const phase = phaseAffichee(t.semaine);
            return {
                id: t.id, nom: t.nom, circuit: t.circuit, categorie: t.categorie,
                enCours: t.statut === 'a_venir', type: typePronostic(t), nbPronos: t.nb,
                numeroSaison: phase.numeroSaison, positionSemaine: positionSemaineAffichee(t.semaine)
            };
        });

        let tournoiId = Number(req.query.tournoiId) || null;
        if (!tournoiId || !tournois.some(function (t) { return t.id === tournoiId; })) {
            tournoiId = tournois.length ? tournois[0].id : null;
        }
        const coachs = tournoiId ? db.prepare('SELECT user_id, points_gagnes FROM pronostics WHERE tournoi_id = ?').all(tournoiId).map(function (r) {
            return { userId: r.user_id, nom: nomCoach(r.user_id), points: r.points_gagnes, estMoi: Number(r.user_id) === Number(req.userId) };
        }).sort(function (a, b) {
            return (b.points || 0) - (a.points || 0) || String(a.nom).localeCompare(String(b.nom), 'fr');
        }) : [];

        res.json({ success: true, tournois, tournoiId, coachs });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/pronostics/classement/:userId', (req, res) => {
    try {
        const userId = req.userId;
        const atp = classementPronosParCircuit('ATP').map(function (r) {
            return { userId: r.user_id, nom: nomCoach(r.user_id), points: r.points, estMoi: Number(r.user_id) === Number(userId) };
        });
        const wta = classementPronosParCircuit('WTA').map(function (r) {
            return { userId: r.user_id, nom: nomCoach(r.user_id), points: r.points, estMoi: Number(r.user_id) === Number(userId) };
        });
        const combine = classementPronosCombine().map(function (r) {
            return { userId: r.user_id, nom: nomCoach(r.user_id), points: r.points, estMoi: Number(r.user_id) === Number(userId) };
        });
        res.json({ success: true, atp, wta, combine });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Classement Pronos decoupe par SAISON AFFICHEE (contrairement a
// classementPronosParCircuit/classementPronosCombine, qui cumulent tout depuis
// toujours) : { [numeroSaison]: { [user_id]: points } }. circuit = null pour le
// classement Combine.
function classementPronosParSaison(circuit) {
    const rows = circuit
        ? db.prepare(`SELECT p.user_id, p.points_gagnes, t.semaine FROM pronostics p JOIN tournois t ON t.id = p.tournoi_id WHERE p.points_gagnes IS NOT NULL AND t.circuit = ?`).all(circuit)
        : db.prepare(`SELECT p.user_id, p.points_gagnes, t.semaine FROM pronostics p JOIN tournois t ON t.id = p.tournoi_id WHERE p.points_gagnes IS NOT NULL`).all();

    const parSaison = {};
    rows.forEach(function (r) {
        const saison = phaseAffichee(r.semaine).numeroSaison;
        if (!parSaison[saison]) parSaison[saison] = {};
        parSaison[saison][r.user_id] = (parSaison[saison][r.user_id] || 0) + r.points_gagnes;
    });
    return parSaison;
}

// Historique du classement Pronos d'UN coach, saison par saison : rang + points
// pour chaque saison ou il a au moins un point marque (la saison en cours est
// marquee `enCours`, son rang/points ne sont pas encore definitifs).
function historiquePronosCoach(userId, circuit) {
    const parSaison = classementPronosParSaison(circuit);
    const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    const saisonActuelle = phaseAffichee(etat.semaine_actuelle).numeroSaison;

    return Object.keys(parSaison)
        .map(function (s) { return Number(s); })
        .sort(function (a, b) { return a - b; })
        .map(function (saison) {
            const points = parSaison[saison];
            const classement = Object.keys(points)
                .map(function (uid) { return { userId: Number(uid), points: points[uid] }; })
                .sort(function (a, b) { return b.points - a.points; });
            const rang = classement.findIndex(function (c) { return c.userId === Number(userId); }) + 1;
            if (rang === 0) return null;
            return { saison, rang, points: points[userId], enCours: saison === saisonActuelle };
        })
        .filter(function (r) { return r !== null; });
}

// ---------- Fiche coach ----------

// Palmares COMBINE des 2 personnages d'un coach (contrairement au palmares d'un
// seul joueur sur adversaire.html) - chaque ligne precise quel personnage a
// remporte le titre (`joueurType`), tries par semaine desc comme le palmares joueur.
function palmaresCoach(joueurId, joueuseId) {
    const ids = [joueurId, joueuseId].filter(function (id) { return id; });
    if (ids.length === 0) return [];
    const placeholders = ids.map(function () { return '?'; }).join(',');
    const rows = db.prepare(`
        SELECT tournois.nom, tournois.semaine, tournois.categorie, tournois.surface,
               players.type AS joueurType, players.prenom AS joueurPrenom, players.nom AS joueurNom
        FROM tournoi_joueurs tj
        JOIN tournois ON tournois.id = tj.tournoi_id
        JOIN players ON players.id = tj.player_id
        WHERE tj.player_id IN (${placeholders}) AND tj.est_reel = 1 AND tj.tour_elimine = 'Vainqueur'
        ORDER BY tournois.semaine DESC
    `).all(...ids);
    rows.forEach(function (r) { r.positionSemaine = positionSemaineAffichee(r.semaine); });
    return rows;
}

app.get('/api/coach/:userId', (req, res) => {
    try {
        const { userId } = req.params;
        const user = db.prepare('SELECT id, pseudo, discord, avatar_coach FROM users WHERE id = ?').get(userId);
        if (!user) {
            return res.status(404).json({ error: 'Coach introuvable.' });
        }

        const joueur = db.prepare("SELECT id, prenom, nom, nationalite, statut, photo_avatar FROM players WHERE user_id = ? AND type = 'joueur'").get(userId);
        const joueuse = db.prepare("SELECT id, prenom, nom, nationalite, statut, photo_avatar FROM players WHERE user_id = ? AND type = 'joueuse'").get(userId);

        res.json({
            success: true,
            userId: user.id,
            pseudo: nomCoach(user.id),
            discord: user.discord || null,
            avatar: user.avatar_coach || null,
            joueur: joueur ? { id: joueur.id, prenom: joueur.prenom, nom: joueur.nom, nationalite: joueur.nationalite, drapeau: drapeau(joueur.nationalite), statut: joueur.statut, photoAvatar: joueur.photo_avatar || null } : null,
            joueuse: joueuse ? { id: joueuse.id, prenom: joueuse.prenom, nom: joueuse.nom, nationalite: joueuse.nationalite, drapeau: drapeau(joueuse.nationalite), statut: joueuse.statut, photoAvatar: joueuse.photo_avatar || null } : null,
            palmares: palmaresCoach(joueur ? joueur.id : null, joueuse ? joueuse.id : null),
            pronosHistorique: {
                atp: historiquePronosCoach(userId, 'ATP'),
                wta: historiquePronosCoach(userId, 'WTA'),
                combine: historiquePronosCoach(userId, null)
            },
            badges: calculerBadgesCoach(userId)
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Edition du profil coach (pseudo + lien Discord) - identite prise depuis la
// session (req.userId), jamais depuis une valeur envoyee par le client.
app.post('/api/coach/profil', (req, res) => {
    try {
        const { pseudo, discord } = req.body;
        const pseudoNettoye = (pseudo || '').trim();
        if (!pseudoNettoye) {
            return res.status(400).json({ error: 'Le pseudo de coach est obligatoire.' });
        }
        if (pseudoDejaPris(pseudoNettoye, req.userId)) {
            return res.status(409).json({ error: 'Ce pseudo de coach est deja pris par un autre coach.' });
        }
        const discordNettoye = (discord || '').trim() || null;
        db.prepare('UPDATE users SET pseudo = ?, discord = ? WHERE id = ?').run(pseudoNettoye, discordNettoye, req.userId);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Resolution de la popup bloquante "pseudo en double" (accueil.html) - distincte
// de /api/coach/profil ci-dessus : ne touche QUE le pseudo, jamais discord (sinon
// un coach qui ne fait que resoudre son conflit de pseudo effacerait son lien
// Discord au passage). Demande explicite de l'utilisateur, 2026-09-04.
app.post('/api/coach/resoudre-pseudo', (req, res) => {
    try {
        const { pseudo } = req.body;
        const pseudoNettoye = (pseudo || '').trim();
        if (!pseudoNettoye) {
            return res.status(400).json({ error: 'Le pseudo est obligatoire.' });
        }
        if (pseudoDejaPris(pseudoNettoye, req.userId)) {
            return res.status(409).json({ error: 'Ce pseudo de coach est deja pris, choisis-en un autre.' });
        }
        db.prepare('UPDATE users SET pseudo = ? WHERE id = ?').run(pseudoNettoye, req.userId);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// V/D global, par surface et par "saison" (meme decoupage 52 semaines que le Race
// des classements, pas de vrai calendrier dans ce jeu) a partir d'une liste uniforme
// de { surface, semaine, victoire (bool) } - alimentee differemment selon que
// l'adversaire est un vrai joueur (table matchs) ou un rival (tournoi_matchs).
function calculerStatsVD(rows) {
    const global = { victoires: 0, defaites: 0 };
    const parSurface = {};
    const parSaison = {};
    rows.forEach(function (r) {
        global[r.victoire ? 'victoires' : 'defaites']++;
        if (!parSurface[r.surface]) parSurface[r.surface] = { victoires: 0, defaites: 0 };
        parSurface[r.surface][r.victoire ? 'victoires' : 'defaites']++;
        const saison = phaseAffichee(r.semaine).numeroSaison;
        if (!parSaison[saison]) parSaison[saison] = { victoires: 0, defaites: 0 };
        parSaison[saison][r.victoire ? 'victoires' : 'defaites']++;
    });
    return { global, parSurface, parSaison };
}

// Face-a-face : lignes tournoi_matchs (seule table qui connait l'identite des DEUX
// cotes d'un match, contrairement a `matchs`) ou l'un des cotes est mon joueur
// (player_id = monPlayerId, est_reel = 1) - fonctionne pareil que l'autre cote soit
// un vrai joueur ou un rival, la condition specifique a chaque cas est dans la
// requete SQL appelante, pas ici.
function calculerFaceAFace(rows, monPlayerId) {
    const parSurface = {};
    const parSaison = {};
    let victoires = 0, defaites = 0;
    rows.forEach(function (r) {
        const monCoteId = (r.j1_player_id === Number(monPlayerId) && r.j1_est_reel) ? r.j1_id : r.j2_id;
        const jaiGagne = r.vainqueur_id === monCoteId;
        if (jaiGagne) victoires++; else defaites++;
        if (!parSurface[r.surface]) parSurface[r.surface] = { victoires: 0, defaites: 0 };
        parSurface[r.surface][jaiGagne ? 'victoires' : 'defaites']++;
        const saison = phaseAffichee(r.semaine).numeroSaison;
        if (!parSaison[saison]) parSaison[saison] = { victoires: 0, defaites: 0 };
        parSaison[saison][jaiGagne ? 'victoires' : 'defaites']++;
    });
    return { nbConfrontations: rows.length, victoires, defaites, parSurface, parSaison };
}

app.get('/api/adversaire/reel/:playerId', (req, res) => {
    try {
        const { playerId } = req.params;
        const { monUserId } = req.query;

        const adversaire = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
        if (!adversaire) {
            return res.status(404).json({ error: 'Joueur introuvable.' });
        }

        const circuitAdversaire = adversaire.type === 'joueur' ? 'ATP' : 'WTA';
        const cleAdversaire = 'joueur:' + adversaire.id;
        const infos = {
            prenom: adversaire.prenom, nom: adversaire.nom, age: adversaire.age, taille: adversaire.taille,
            nationalite: adversaire.nationalite, drapeau: drapeau(adversaire.nationalite),
            main_forte: adversaire.main_forte, type: adversaire.type,
            circuit: circuitAdversaire,
            classement: calculerRangsLiveGlobal(circuitAdversaire).get(cleAdversaire) || null,
            classementRace: calculerRangsRaceGlobal(circuitAdversaire).get(cleAdversaire) || null,
            meilleurClassement: meilleurClassement(circuitAdversaire, cleAdversaire),
            coachUserId: adversaire.user_id, coachNom: nomCoach(adversaire.user_id),
            photoAvatar: adversaire.photo_avatar,
            bio: adversaire.bio || '',
            arrivee: arriveeJoueur(adversaire)
        };

        const palmares = db.prepare(`
            SELECT tournois.nom, tournois.semaine, tournois.categorie, tournois.surface, tournois.calendrier_id
            FROM tournoi_joueurs tj
            JOIN tournois ON tournois.id = tj.tournoi_id
            WHERE tj.player_id = ? AND tj.est_reel = 1 AND tj.tour_elimine = 'Vainqueur'
            ORDER BY tournois.semaine DESC
        `).all(playerId);
        palmares.forEach(function (p) { p.positionSemaine = positionSemaineAffichee(p.semaine); });

        const matchsBruts = db.prepare(`
            SELECT matchs.id, matchs.surface, matchs.semaine, matchs.vainqueur, matchs.score, matchs.tournoi_id, matchs.numero_tour, matchs.kine_intervenu,
                   tournois.nom AS tournoi_nom, tournois.calendrier_id AS tournoi_calendrier_id, tournois.categorie AS tournoi_categorie,
                   tj1.player_id AS tj1_player_id, tj1.rival_id AS tj1_rival_id, tj1.nom AS tj1_nom, tj1.nationalite AS tj1_nationalite,
                   tj2.player_id AS tj2_player_id, tj2.rival_id AS tj2_rival_id, tj2.nom AS tj2_nom, tj2.nationalite AS tj2_nationalite
            FROM matchs
            LEFT JOIN tournois ON tournois.id = matchs.tournoi_id
            LEFT JOIN tournoi_matchs AS tm ON tm.match_id = matchs.id OR tm.match_id_j2 = matchs.id
            LEFT JOIN tournoi_joueurs AS tj1 ON tj1.id = tm.joueur1_id
            LEFT JOIN tournoi_joueurs AS tj2 ON tj2.id = tm.joueur2_id
            WHERE matchs.player_id = ?
            ORDER BY matchs.id DESC
        `).all(playerId);
        matchsBruts.forEach(function (m) {
            if (!m.tournoi_id) return;
            const jeSuisTj1 = m.tj1_player_id === Number(playerId);
            m.adversaire_nom = jeSuisTj1 ? m.tj2_nom : m.tj1_nom;
            m.adversaire_nationalite = jeSuisTj1 ? m.tj2_nationalite : m.tj1_nationalite;
            const adversairePlayerId = jeSuisTj1 ? m.tj2_player_id : m.tj1_player_id;
            const adversaireRivalId = jeSuisTj1 ? m.tj2_rival_id : m.tj1_rival_id;
            const adversaireCle = adversairePlayerId ? ('joueur:' + adversairePlayerId) : (adversaireRivalId ? ('rival:' + adversaireRivalId) : null);
            m.adversaire_classement = classementALaSemaine(circuitAdversaire, adversaireCle, m.semaine);
            m.adversaire_player_id = adversairePlayerId;
            m.adversaire_rival_id = adversaireRivalId;
        });

        // "Derniers matchs" n'est plus plafonne a 20 : tous les matchs de la SAISON
        // demandee (`?saison=N`, saison affichee courante par defaut) sont renvoyes.
        // `saisonsDisponibles` liste les saisons ou ce joueur a au moins un match, pour
        // alimenter le selecteur cote client.
        const etatSemaine = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const saisonCourante = phaseAffichee(etatSemaine.semaine_actuelle).numeroSaison;
        const saisonsDisponibles = Array.from(new Set(matchsBruts.map(function (m) { return phaseAffichee(m.semaine).numeroSaison; })))
            .sort(function (a, b) { return b - a; });
        const saisonAffichee = req.query.saison ? Number(req.query.saison) : saisonCourante;

        // Pseudo du coach de l'adversaire (2026-09-19, demande explicite de l'utilisateur :
        // affiche entre parentheses a cote du classement) - uniquement pour un VRAI
        // joueur (un rival/lambda n'a pas de coach). Un meme adversaire revient souvent
        // dans l'historique, d'ou le petit cache par joueur.
        const coachParJoueur = new Map();
        function coachDeLAdversaire(adversairePlayerId) {
            if (!adversairePlayerId) return null;
            if (!coachParJoueur.has(adversairePlayerId)) {
                const p = db.prepare('SELECT user_id FROM players WHERE id = ?').get(adversairePlayerId);
                coachParJoueur.set(adversairePlayerId, p ? nomCoach(p.user_id) : null);
            }
            return coachParJoueur.get(adversairePlayerId);
        }

        // Style de jeu utilise a chaque match (2026-12-26, demande explicite de l'utilisateur :
        // historique de « Mes joueurs ») - renvoye UNIQUEMENT au coach du joueur, jamais aux
        // autres (regle absolue : aucun style d'un joueur d'un autre coach). Tournoi : style
        // du tour (style_choisi[index du tour], meme index que styleDuTourCourant ; repli sur
        // l'ordre des matchs pour les poules des Masters). Coupe Davis/BJK Cup : style de la
        // rencontre (coupe_rubbers), aucun en double. null = aucun style choisi.
        const estMonJoueur = Number(adversaire.user_id) === Number(req.userId);
        const stylesTournoiCache = new Map();
        function styleUtilise(m) {
            if (m.tournoi_id) {
                if (!stylesTournoiCache.has(m.tournoi_id)) {
                    const t = db.prepare('SELECT taille_tableau, format FROM tournois WHERE id = ?').get(m.tournoi_id) || {};
                    const l = db.prepare('SELECT style_choisi FROM tournoi_joueurs WHERE tournoi_id = ? AND player_id = ? AND est_reel = 1').get(m.tournoi_id, adversaire.id);
                    let styles = [];
                    try { styles = l && l.style_choisi ? JSON.parse(l.style_choisi) : []; } catch (e) { styles = []; }
                    stylesTournoiCache.set(m.tournoi_id, { styles, labels: calculerLabelsTours(t.taille_tableau, t.format) });
                }
                const c = stylesTournoiCache.get(m.tournoi_id);
                let index = c.labels.indexOf(m.numero_tour);
                if (index < 0 || /poule/i.test(m.numero_tour || '')) index = db.prepare('SELECT COUNT(*) AS n FROM matchs WHERE tournoi_id = ? AND player_id = ? AND id < ?').get(m.tournoi_id, adversaire.id, m.id).n;
                const s = c.styles[index];
                return s && s !== 'aucun' ? s : null;
            }
            const r = db.prepare('SELECT type, domicile_id, domicile_style, exterieur_style FROM coupe_rubbers WHERE match_id = ? OR match_id_j2 = ?').get(m.id, m.id);
            if (!r || r.type === 'double') return null;
            const s = Number(r.domicile_id) === Number(adversaire.id) ? r.domicile_style : r.exterieur_style;
            return s && s !== 'aucun' ? s : null;
        }

        const derniersMatchs = matchsBruts
            .filter(function (m) { return phaseAffichee(m.semaine).numeroSaison === saisonAffichee; })
            .map(function (m) {
                return {
                    style: estMonJoueur ? styleUtilise(m) : undefined,
                    matchId: m.id, surface: m.surface, semaine: m.semaine, positionSemaine: positionSemaineAffichee(m.semaine),
                    victoire: m.vainqueur === 'joueur', score: m.score, tournoi: !!m.tournoi_id, numeroTour: m.numero_tour,
                    kineIntervenu: !!m.kine_intervenu,
                    // Nombre d'alertes dans CE match (une icone Kine par alerte, 2026-11-13) -
                    // deroule relu seulement pour les rares matchs concernes.
                    kineAlertes: m.kine_intervenu ? nbAlertesKineDansMatch((db.prepare('SELECT evenements FROM matchs WHERE id = ?').get(m.id) || {}).evenements) : 0,
                    tournoiId: m.tournoi_id, tournoiNom: m.tournoi_nom, tournoiCalendrierId: m.tournoi_calendrier_id, categorie: m.tournoi_categorie,
                    adversaireNom: m.adversaire_nom || null, adversaireDrapeau: drapeau(m.adversaire_nationalite),
                    adversaireClassement: m.adversaire_classement || null,
                    adversairePlayerId: m.adversaire_player_id || null, adversaireRivalId: m.adversaire_rival_id || null,
                    adversaireCoach: coachDeLAdversaire(m.adversaire_player_id)
                };
            });

        const stats = calculerStatsVD(matchsBruts.map(function (m) { return { surface: m.surface, semaine: m.semaine, victoire: m.vainqueur === 'joueur' }; }));

        let faceAFace = { nbConfrontations: 0, victoires: 0, defaites: 0, parSurface: {}, parSaison: {} };
        if (monUserId) {
            const monJoueur = db.prepare('SELECT id FROM players WHERE user_id = ? AND type = ?').get(monUserId, adversaire.type);
            if (monJoueur) {
                const confrontations = db.prepare(`
                    SELECT tm.vainqueur_id, t.surface, t.semaine,
                           j1.id AS j1_id, j1.player_id AS j1_player_id, j1.est_reel AS j1_est_reel,
                           j2.id AS j2_id, j2.player_id AS j2_player_id, j2.est_reel AS j2_est_reel
                    FROM tournoi_matchs tm
                    JOIN tournoi_joueurs j1 ON j1.id = tm.joueur1_id
                    JOIN tournoi_joueurs j2 ON j2.id = tm.joueur2_id
                    JOIN tournois t ON t.id = tm.tournoi_id
                    WHERE (j1.player_id = ? AND j1.est_reel = 1 AND j2.player_id = ? AND j2.est_reel = 1)
                       OR (j2.player_id = ? AND j2.est_reel = 1 AND j1.player_id = ? AND j1.est_reel = 1)
                `).all(monJoueur.id, playerId, monJoueur.id, playerId);
                faceAFace = calculerFaceAFace(confrontations, monJoueur.id);
            }
        }

        const badges = calculerBadges(circuitAdversaire, cleAdversaire, 'player_id', playerId);

        // Prochains tournois (2026-09-11, demande explicite) : les 5 semaines a venir,
        // meme fenetre que /api/tournois/calendrier - uniquement les inscriptions
        // VALIDEES (tournoi_joueurs.est_reel = 1, un slot reellement occupe), pas les
        // simples voeux en liste d'attente.
        const debutFenetreTournois = etatSemaine.semaine_actuelle + 1;
        const finFenetreTournois = debutFenetreTournois + 4;
        const prochainsTournois = db.prepare(`
            SELECT t.nom, t.calendrier_id, t.semaine, t.categorie, t.surface
            FROM tournoi_joueurs tj
            JOIN tournois t ON t.id = tj.tournoi_id
            WHERE tj.est_reel = 1 AND tj.player_id = ? AND t.semaine BETWEEN ? AND ?
            ORDER BY t.semaine
        `).all(playerId, debutFenetreTournois, finFenetreTournois);
        prochainsTournois.forEach(function (t) {
            t.positionSemaine = positionSemaineAffichee(t.semaine);
            const entreeCalendrier = CALENDRIER_TOURNOIS.find(function (c) { return c.id === t.calendrier_id; });
            t.indoor = !!(entreeCalendrier && entreeCalendrier.indoor);
        });

        // Stats de jeu (balles de break, service/retour, points importants,
        // tie-breaks) : carriere + saison affichee, globales et par surface.
        const statsJeuToutes = statsJeuJoueur(adversaire.id);
        const statsJeu = { carriere: statsJeuToutes.carriere, saison: statsJeuToutes.parSaison[saisonAffichee] || null };
        res.json({ success: true, infos, palmares, derniersMatchs, stats, faceAFace, badges, saisonAffichee, saisonsDisponibles, prochainsTournois, statsJeu });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/adversaire/rival/:rivalId', (req, res) => {
    try {
        const { rivalId } = req.params;
        const { monUserId } = req.query;

        const rival = db.prepare('SELECT * FROM classement_joueurs WHERE id = ?').get(rivalId);
        if (!rival) {
            return res.status(404).json({ error: 'Rival introuvable.' });
        }

        const cleRival = 'rival:' + rival.id;
        const infos = {
            nom: rival.nom, nationalite: rival.nationalite, drapeau: drapeau(rival.nationalite), circuit: rival.circuit,
            classement: calculerRangsLiveGlobal(rival.circuit).get(cleRival) || null,
            classementRace: calculerRangsRaceGlobal(rival.circuit).get(cleRival) || null,
            meilleurClassement: meilleurClassement(rival.circuit, cleRival)
        };

        const palmares = db.prepare(`
            SELECT tournois.nom, tournois.semaine, tournois.categorie, tournois.surface, tournois.calendrier_id
            FROM tournoi_joueurs tj
            JOIN tournois ON tournois.id = tj.tournoi_id
            WHERE tj.rival_id = ? AND tj.tour_elimine = 'Vainqueur'
            ORDER BY tournois.semaine DESC
        `).all(rivalId);
        palmares.forEach(function (p) { p.positionSemaine = positionSemaineAffichee(p.semaine); });

        // UNION de 2 requetes indexees plutot qu'un WHERE j1... OR j2... (2026-09-11,
        // perf - meme raisonnement que matchsOrientes) : evite un scan complet de
        // tournoi_matchs, qui ne fait que grossir semaine apres semaine.
        const matchsBruts = db.prepare(`
            SELECT t.id AS tournoi_id, t.nom AS tournoi_nom, t.calendrier_id AS tournoi_calendrier_id, t.semaine, t.surface, tm.numero_tour, tm.score, tm.vainqueur_id, tm.id AS match_id,
                   j1.id AS j1_id, j1.rival_id AS j1_rival_id, j1.player_id AS j1_player_id, j1.nom AS j1_nom,
                   j2.id AS j2_id, j2.rival_id AS j2_rival_id, j2.player_id AS j2_player_id, j2.nom AS j2_nom
            FROM tournoi_joueurs j1
            JOIN tournoi_matchs tm ON tm.joueur1_id = j1.id
            JOIN tournoi_joueurs j2 ON j2.id = tm.joueur2_id
            JOIN tournois t ON t.id = tm.tournoi_id
            WHERE j1.rival_id = ?
            UNION
            SELECT t.id AS tournoi_id, t.nom AS tournoi_nom, t.calendrier_id AS tournoi_calendrier_id, t.semaine, t.surface, tm.numero_tour, tm.score, tm.vainqueur_id, tm.id AS match_id,
                   j1.id AS j1_id, j1.rival_id AS j1_rival_id, j1.player_id AS j1_player_id, j1.nom AS j1_nom,
                   j2.id AS j2_id, j2.rival_id AS j2_rival_id, j2.player_id AS j2_player_id, j2.nom AS j2_nom
            FROM tournoi_joueurs j2
            JOIN tournoi_matchs tm ON tm.joueur2_id = j2.id
            JOIN tournoi_joueurs j1 ON j1.id = tm.joueur1_id
            JOIN tournois t ON t.id = tm.tournoi_id
            WHERE j2.rival_id = ?
            ORDER BY semaine DESC, match_id DESC
        `).all(rivalId, rivalId);

        const matchsForme = matchsBruts.filter(function (m) { return m.score; }).map(function (m) {
            const rivalEstJ1 = m.j1_rival_id === Number(rivalId);
            const monId = rivalEstJ1 ? m.j1_id : m.j2_id;
            const victoire = m.vainqueur_id === monId;
            const adversaireNom = rivalEstJ1 ? m.j2_nom : m.j1_nom;
            const adversairePlayerId = rivalEstJ1 ? m.j2_player_id : m.j1_player_id;
            const adversaireRivalId = rivalEstJ1 ? m.j2_rival_id : m.j1_rival_id;
            // Score du point de vue du joueur1 d'abord (cf. scoreVuDeJ1), puis retourne si
            // le rival est en position joueur2 - avant, m.score etait suppose deja vu du
            // joueur1, ce qui inversait a tort un bot joueur1 face a un vrai joueur joueur2.
            const scoreJ1 = scoreVuDeJ1(m.score, !!m.j1_player_id, !!m.j2_player_id);
            const score = rivalEstJ1 ? scoreJ1 : miroirScoreSur(scoreJ1);
            return {
                tournoiId: m.tournoi_id, tournoiCalendrierId: m.tournoi_calendrier_id,
                tournoiNom: m.tournoi_nom, semaine: m.semaine, positionSemaine: positionSemaineAffichee(m.semaine),
                surface: m.surface, numeroTour: m.numero_tour, adversaireNom, victoire, score,
                adversairePlayerId: adversairePlayerId || null, adversaireRivalId: adversaireRivalId || null
            };
        });

        // "Derniers matchs" n'est plus plafonne a 20 : tous les matchs de la SAISON
        // demandee (`?saison=N`, saison affichee courante par defaut) sont renvoyes.
        const etatSemaine = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const saisonCourante = phaseAffichee(etatSemaine.semaine_actuelle).numeroSaison;
        const saisonsDisponibles = Array.from(new Set(matchsForme.map(function (m) { return phaseAffichee(m.semaine).numeroSaison; })))
            .sort(function (a, b) { return b - a; });
        const saisonAffichee = req.query.saison ? Number(req.query.saison) : saisonCourante;

        const derniersMatchs = matchsForme.filter(function (m) { return phaseAffichee(m.semaine).numeroSaison === saisonAffichee; });
        const stats = calculerStatsVD(matchsForme.map(function (m) { return { surface: m.surface, semaine: m.semaine, victoire: m.victoire }; }));

        let faceAFace = { nbConfrontations: 0, victoires: 0, defaites: 0, parSurface: {}, parSaison: {} };
        if (monUserId) {
            const monJoueur = db.prepare('SELECT id FROM players WHERE user_id = ? AND type = ?').get(monUserId, rival.circuit === 'ATP' ? 'joueur' : 'joueuse');
            if (monJoueur) {
                const confrontations = db.prepare(`
                    SELECT tm.vainqueur_id, t.surface, t.semaine,
                           j1.id AS j1_id, j1.player_id AS j1_player_id, j1.est_reel AS j1_est_reel,
                           j2.id AS j2_id, j2.player_id AS j2_player_id, j2.est_reel AS j2_est_reel
                    FROM tournoi_matchs tm
                    JOIN tournoi_joueurs j1 ON j1.id = tm.joueur1_id
                    JOIN tournoi_joueurs j2 ON j2.id = tm.joueur2_id
                    JOIN tournois t ON t.id = tm.tournoi_id
                    WHERE (j1.player_id = ? AND j1.est_reel = 1 AND j2.rival_id = ?)
                       OR (j2.player_id = ? AND j2.est_reel = 1 AND j1.rival_id = ?)
                `).all(monJoueur.id, rivalId, monJoueur.id, rivalId);
                faceAFace = calculerFaceAFace(confrontations, monJoueur.id);
            }
        }

        const badges = calculerBadges(rival.circuit, cleRival, 'rival_id', rivalId);

        res.json({ success: true, infos, palmares, derniersMatchs, stats, faceAFace, badges, saisonAffichee, saisonsDisponibles });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// ---------- Badges ----------

// 6 paliers (index 0 = sombre/non atteint) : "seuils" contient les 5 valeurs
// minimales pour bronze/argent/or/platine/legende. Un badge par statistique
// deja suivie en base (titres, victoires, classement) - pas de nouvelle
// mecanique de jeu, juste une lecture/mise en forme de compteurs existants.
// Affiches directement sur la fiche adversaire (Infos/Palmares/... + Badges),
// aussi bien pour un vrai joueur que pour un rival persistant. Le palier
// "Legende" n'est jamais obtenu QUE par le seuil numerique le plus haut : il
// l'est aussi des qu'un badge egale le record absolu du circuit pour cette
// statistique, quel que soit le nombre - voir estRecord dans construireBadges
// et calculerBadges plus bas (demande explicite de l'utilisateur, 2026-08-22).
const NOMS_PALIERS = ['sombre', 'bronze', 'argent', 'or', 'platine', 'legende'];

function palierBadge(valeur, seuils) {
    let palier = 0;
    for (let i = 0; i < seuils.length; i++) {
        if (valeur >= seuils[i]) palier = i + 1;
    }
    return palier;
}

// b.nomsPaliers (optionnel) remplace NOMS_PALIERS pour CE badge uniquement (les
// autres badges partageant NOMS_PALIERS restent inchanges). b.estRecord force le
// palier le plus prestigieux meme sous le seuil numerique normal - utilise pour
// le palier "Legende" des badges par surface : peu importe le nombre, le joueur/
// la joueuse ayant le plus de victoires sur cette surface (parmi son circuit)
// obtient ce palier (demande explicite de l'utilisateur, 2026-08-22).
function construireBadges(liste) {
    return liste.map(function (b) {
        const noms = b.nomsPaliers || NOMS_PALIERS;
        let palier = palierBadge(b.valeur, b.seuils);
        if (b.estRecord && b.valeur > 0) palier = noms.length - 1;
        return {
            id: b.id, nom: b.nom, description: b.description, valeur: b.valeur, seuils: b.seuils,
            palier: palier, palierNom: noms[palier],
            prochainSeuil: b.seuils[palier] || null
        };
    });
}

// Meilleure serie de victoires consecutives (tournoi) d'UN joueur/rival donne -
// factorisee pour etre reutilisable a la fois pour l'entite courante (calculerBadges)
// et pour balayer tout un circuit (maxMeilleureSerieCircuit ci-dessous).
function meilleureSerieDe(filtreColonne, id) {
    const matchs = matchsOrientes(filtreColonne, id);
    let meilleureSerie = 0, serieActuelle = 0;
    matchs.forEach(function (m) {
        if (m.victoire) { serieActuelle++; meilleureSerie = Math.max(meilleureSerie, serieActuelle); }
        else { serieActuelle = 0; }
    });
    return meilleureSerie;
}

function intouchableDe(filtreColonne, id) {
    return matchsOrientes(filtreColonne, id).filter(function (m) { return m.victoire && estIntouchable(m.score); }).length;
}

// Record absolu d'un circuit pour "Intouchable" et "Serie de victoires" a la
// fois (un seul parcours du roster, matchsOrientes recupere une seule fois par
// entite au lieu de deux boucles separees) - ni l'un ni l'autre n'est exprimable
// en simple agregat SQL (score a parser / chronologie a suivre par entite).
function maxStatsSequentiellesCircuit(circuit) {
    const type = circuit === 'ATP' ? 'joueur' : 'joueuse';
    const idsReels = db.prepare("SELECT id FROM players WHERE type = ? AND statut = 'valide'").all(type).map(function (r) { return r.id; });
    const idsRivaux = db.prepare('SELECT id FROM classement_joueurs WHERE circuit = ?').all(circuit).map(function (r) { return r.id; });
    let maxIntouchable = 0, maxSerie = 0;
    function balayer(filtreColonne, id) {
        const matchs = matchsOrientes(filtreColonne, id);
        let serieActuelle = 0, meilleureSerie = 0, intouchable = 0;
        matchs.forEach(function (m) {
            if (m.victoire) {
                serieActuelle++;
                meilleureSerie = Math.max(meilleureSerie, serieActuelle);
                if (estIntouchable(m.score)) intouchable++;
            } else {
                serieActuelle = 0;
            }
        });
        maxIntouchable = Math.max(maxIntouchable, intouchable);
        maxSerie = Math.max(maxSerie, meilleureSerie);
    }
    idsReels.forEach(function (id) { balayer('player_id', id); });
    idsRivaux.forEach(function (id) { balayer('rival_id', id); });
    return { maxIntouchable, maxSerie };
}

// Record absolu d'un circuit pour une statistique exprimable en agregat SQL simple
// (COUNT/COUNT DISTINCT groupe par entite) - factorise le motif commun a la
// plupart des badges "Legende" : peu importe le nombre, le record du moment
// obtient ce palier, quel que soit le badge concerne (demande explicite de
// l'utilisateur, 2026-08-22). `depuis` = FROM+JOIN a partir de `tournoi_joueurs tj`
// (avec ou sans `tournois t`) ; `conditionExtra` = filtre SQL supplementaire
// (categorie/nom de tournoi/surface...), avec ses `?` dans `paramsExtra`.
function maxAgregatTournoiCircuit(circuit, selectN, depuis, conditionExtra, paramsExtra) {
    const type = circuit === 'ATP' ? 'joueur' : 'joueuse';
    const maxReel = db.prepare(`
        SELECT MAX(n) AS m FROM (
            SELECT ${selectN} AS n FROM ${depuis}
            WHERE tj.est_reel = 1 AND tj.player_id IN (SELECT id FROM players WHERE type = ?)${conditionExtra}
            GROUP BY tj.player_id
        )
    `).get(type, ...paramsExtra).m || 0;
    const maxRival = db.prepare(`
        SELECT MAX(n) AS m FROM (
            SELECT ${selectN} AS n FROM ${depuis}
            WHERE tj.rival_id IN (SELECT id FROM classement_joueurs WHERE circuit = ?)${conditionExtra}
            GROUP BY tj.rival_id
        )
    `).get(circuit, ...paramsExtra).m || 0;
    return Math.max(maxReel, maxRival);
}

// Record absolu d'un circuit sur une surface donnee (max de victoires de tournoi
// sur cette surface parmi TOUS les vrais joueurs ET rivaux persistants de ce
// circuit).
function maxVictoiresParSurfaceCircuit(circuit, surface) {
    return maxAgregatTournoiCircuit(circuit, 'COUNT(*)',
        'tournoi_matchs tm JOIN tournoi_joueurs tj ON tj.id = tm.vainqueur_id JOIN tournois t ON t.id = tj.tournoi_id',
        ' AND t.surface = ?', [surface]);
}

function maxVictoiresCircuit(circuit) {
    return maxAgregatTournoiCircuit(circuit, 'COUNT(*)',
        'tournoi_matchs tm JOIN tournoi_joueurs tj ON tj.id = tm.vainqueur_id', '', []);
}

function maxTitresCircuit(circuit) {
    return maxAgregatTournoiCircuit(circuit, 'COUNT(*)', 'tournoi_joueurs tj', " AND tj.tour_elimine = 'Vainqueur'", []);
}

function maxTitresParCategorieCircuit(circuit, categorie) {
    return maxAgregatTournoiCircuit(circuit, 'COUNT(*)',
        'tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id',
        " AND tj.tour_elimine = 'Vainqueur' AND t.categorie = ?", [categorie]);
}

function maxTitresParNomCircuit(circuit, nom) {
    return maxAgregatTournoiCircuit(circuit, 'COUNT(*)',
        'tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id',
        " AND tj.tour_elimine = 'Vainqueur' AND t.nom = ?", [nom]);
}

function maxGcDifferentsCircuit(circuit) {
    return maxAgregatTournoiCircuit(circuit, 'COUNT(DISTINCT t.nom)',
        'tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id',
        " AND tj.tour_elimine = 'Vainqueur' AND t.categorie = 'slam'", []);
}

function maxQualifMastersCircuit(circuit) {
    return maxAgregatTournoiCircuit(circuit, 'COUNT(*)',
        'tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id',
        " AND t.categorie = 'finals'", []);
}

// classement_historique.cle unifie deja "joueur:ID"/"rival:ID" - un seul agregat
// suffit, pas besoin du split reel/rival des fonctions ci-dessus.
function maxSemainesRangCircuit(circuit, conditionRang) {
    return db.prepare(`
        SELECT MAX(n) AS m FROM (
            SELECT COUNT(*) AS n FROM classement_historique WHERE circuit = ? AND ${conditionRang} GROUP BY cle
        )
    `).get(circuit).m || 0;
}

// Balles de break sauvees : jamais trackees pour un rival (cf. ballesBreakSauvees
// plus bas), le record ne peut donc venir que d'un vrai joueur.
function maxSangFroidCircuit(circuit) {
    const type = circuit === 'ATP' ? 'joueur' : 'joueuse';
    return db.prepare(`
        SELECT MAX(n) AS m FROM (
            SELECT SUM(balles_break_sauvees) AS n FROM matchs WHERE player_id IN (SELECT id FROM players WHERE type = ?)
            GROUP BY player_id
        )
    `).get(type).m || 0;
}

// Score au format "6-3, 7-5" toujours oriente du point de vue de CE joueur/rival
// (mirroirScore deja applique si besoin par l'appelant) - utilise pour detecter
// un match "sans perdre le moindre jeu" (chaque set gagne 6-0/7-0).
function estIntouchable(score) {
    if (!score) return false;
    return score.split(', ').every(function (set) {
        const parts = set.split('-').map(Number);
        return parts.length === 2 && !isNaN(parts[1]) && parts[1] === 0;
    });
}

// Historique chronologique (ordre tm.id, seul proxy disponible - pas de vraie
// date par match) des matchs de tournoi d'un joueur/rival, TOUJOURS oriente de
// son propre point de vue (mirroirScore applique si ce joueur/rival etait cote
// j2) - sert de base commune aux badges "Intouchable" et "Serie de victoires",
// qui ont besoin du score/de l'issue de CHAQUE match, pas juste d'un total.
function matchsOrientes(filtreColonne, id) {
    const filtreJ1 = filtreColonne === 'player_id' ? 'j1.player_id = ? AND j1.est_reel = 1' : 'j1.rival_id = ?';
    const filtreJ2 = filtreColonne === 'player_id' ? 'j2.player_id = ? AND j2.est_reel = 1' : 'j2.rival_id = ?';
    // Reecrit en UNION de 2 requetes indexees plutot qu'un WHERE (...) OR (...) a
    // travers j1 ET j2 (2026-09-11, perf) : un OR qui porte sur deux ALIAS DIFFERENTS
    // d'une meme table jointe empeche SQLite d'utiliser les index de tournoi_matchs
    // (idx_tm_j1/idx_tm_j2) - confirme par EXPLAIN QUERY PLAN, qui montrait un SCAN
    // complet de tournoi_matchs. Chaque branche du UNION, elle, part de
    // tournoi_joueurs (filtre indexe par player_id/rival_id) puis rejoint
    // tournoi_matchs par son propre index - plus aucun scan, une simple recherche.
    // Cette fonction tourne a CHAQUE ouverture de fiche joueur/rival (calculerBadges),
    // et tournoi_matchs ne fait que grossir avec le temps - d'ou le ralentissement
    // progressif observe par l'utilisateur sur les fiches adversaire.
    const rows = db.prepare(`
        SELECT tm.id AS match_id, tm.score, tm.vainqueur_id,
               j1.id AS j1_id, j1.player_id AS j1_player_id, j1.rival_id AS j1_rival_id,
               j2.id AS j2_id, j2.player_id AS j2_player_id, j2.rival_id AS j2_rival_id
        FROM tournoi_joueurs j1
        JOIN tournoi_matchs tm ON tm.joueur1_id = j1.id
        JOIN tournoi_joueurs j2 ON j2.id = tm.joueur2_id
        WHERE ${filtreJ1}
        UNION
        SELECT tm.id AS match_id, tm.score, tm.vainqueur_id,
               j1.id AS j1_id, j1.player_id AS j1_player_id, j1.rival_id AS j1_rival_id,
               j2.id AS j2_id, j2.player_id AS j2_player_id, j2.rival_id AS j2_rival_id
        FROM tournoi_joueurs j2
        JOIN tournoi_matchs tm ON tm.joueur2_id = j2.id
        JOIN tournoi_joueurs j1 ON j1.id = tm.joueur1_id
        WHERE ${filtreJ2}
        ORDER BY match_id ASC
    `).all(id, id);

    return rows.filter(function (r) { return r.score; }).map(function (r) {
        const estJ1 = filtreColonne === 'player_id' ? r.j1_player_id === Number(id) : r.j1_rival_id === Number(id);
        const monId = estJ1 ? r.j1_id : r.j2_id;
        return { victoire: r.vainqueur_id === monId, score: estJ1 ? r.score : miroirScore(r.score) };
    });
}

// filtreColonne = 'player_id' (vrai joueur, avec est_reel = 1) ou 'rival_id'
// (rival persistant du roster) - les deux colonnes sont mutuellement exclusives
// dans tournoi_joueurs, donc pas besoin d'un est_reel explicite pour rival_id.
// Jeux Olympiques delibirement absents (n'existent pas dans le jeu, cf. CLAUDE.md
// "Pas encore fait") : "Grand chelem differents" plafonne donc a 4/5 realistement
// tant que les JO ne sont pas implementes (choix explicite de l'utilisateur).
// Tous les records absolus d'un circuit, en un seul objet memoise (TTL 60 s +
// invalidation a l'avancee tour/semaine) : sans ca, chaque ouverture de fiche
// joueur relancait ~15 agregats + un balayage des ~200 rivaux
// (maxStatsSequentiellesCircuit) juste pour poser le drapeau "Legende" des badges.
function recordsCircuit(circuit) {
    return memoLourd('records:' + circuit, 60000, function () {
        return {
            victoires: maxVictoiresCircuit(circuit),
            victoiresSurface: { dur: maxVictoiresParSurfaceCircuit(circuit, 'dur'), terre: maxVictoiresParSurfaceCircuit(circuit, 'terre'), herbe: maxVictoiresParSurfaceCircuit(circuit, 'herbe') },
            titres: maxTitresCircuit(circuit),
            titresCategorie: { slam: maxTitresParCategorieCircuit(circuit, 'slam'), '1000': maxTitresParCategorieCircuit(circuit, '1000'), finals: maxTitresParCategorieCircuit(circuit, 'finals') },
            gcDifferents: maxGcDifferentsCircuit(circuit),
            semainesTop10: maxSemainesRangCircuit(circuit, 'rang <= 10'),
            semainesNum1: maxSemainesRangCircuit(circuit, 'rang = 1'),
            qualifMasters: maxQualifMastersCircuit(circuit),
            titresNom: {
                "Open d'Australie": maxTitresParNomCircuit(circuit, "Open d'Australie"),
                'Roland-Garros': maxTitresParNomCircuit(circuit, 'Roland-Garros'),
                'Wimbledon': maxTitresParNomCircuit(circuit, 'Wimbledon'),
                'US Open': maxTitresParNomCircuit(circuit, 'US Open')
            },
            sequentiels: maxStatsSequentiellesCircuit(circuit),
            sangFroid: maxSangFroidCircuit(circuit)
        };
    });
}

// Badge "Victime" (d'abord nomme "Bot d'or") (2026-10-16, demande explicite de l'utilisateur) : defaites d'un
// VRAI joueur contre un bot (rival persistant ou lambda), en simple - tournois ET
// Coupe Davis/BJK Cup. Tournoi : un match reel-vs-reel a 2 lignes matchs (match_id +
// match_id_j2), contre un bot match_id_j2 est NULL. Coupe : match_id = cote domicile,
// match_id_j2 = cote exterieur, l'autre cote est un bot si son *_est_reel vaut 0. Forfaits (blessure avant le
// match) exclus : rien n'a ete joue ; un abandon en cours de match compte. Paliers
// standard Bronze/Argent/Or/Platine/Legende (d'abord ...Diamant/Platine, aligne le
// meme jour sur les autres badges a la demande de l'utilisateur) - pas de Legende
// par record du circuit.
const SEUILS_VICTIME = [1, 5, 10, 20, 30];
function defaitesContreBot(playerId) {
    return db.prepare(`
        SELECT COUNT(*) AS n FROM matchs m
        WHERE m.player_id = ? AND m.vainqueur = 'adversaire' AND m.score NOT LIKE 'Forfait%'
          AND (EXISTS (SELECT 1 FROM tournoi_matchs tm WHERE tm.match_id = m.id AND tm.match_id_j2 IS NULL)
               OR EXISTS (SELECT 1 FROM coupe_rubbers cr WHERE cr.type = 'simple'
                          AND ((cr.match_id = m.id AND cr.exterieur_est_reel = 0) OR (cr.match_id_j2 = m.id AND cr.domicile_est_reel = 0))))
    `).get(playerId).n;
}

function calculerBadges(circuit, cle, filtreColonne, id) {
    const R = recordsCircuit(circuit);
    const filtreDirect = filtreColonne === 'player_id' ? 'player_id = ? AND est_reel = 1' : 'rival_id = ?';
    const filtreJoint = filtreColonne === 'player_id' ? 'tj.player_id = ? AND tj.est_reel = 1' : 'tj.rival_id = ?';

    function titresParCategorie(categorie) {
        return db.prepare(`
            SELECT COUNT(*) AS n FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
            WHERE ${filtreJoint} AND tj.tour_elimine = 'Vainqueur' AND t.categorie = ?
        `).get(id, categorie).n;
    }

    function titresParNom(nom) {
        return db.prepare(`
            SELECT COUNT(*) AS n FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
            WHERE ${filtreJoint} AND tj.tour_elimine = 'Vainqueur' AND t.nom = ?
        `).get(id, nom).n;
    }

    function victoiresParSurface(surface) {
        return db.prepare(`
            SELECT COUNT(*) AS n FROM tournoi_matchs tm JOIN tournoi_joueurs tj ON tj.id = tm.vainqueur_id
            JOIN tournois t ON t.id = tj.tournoi_id
            WHERE ${filtreJoint} AND t.surface = ?
        `).get(id, surface).n;
    }

    const titres = db.prepare(`SELECT COUNT(*) AS n FROM tournoi_joueurs WHERE ${filtreDirect} AND tour_elimine = 'Vainqueur'`).get(id).n;
    const titresGC = titresParCategorie('slam');
    const titresM1000 = titresParCategorie('1000');
    const titresMasters = titresParCategorie('finals');

    const gcDifferents = db.prepare(`
        SELECT COUNT(DISTINCT t.nom) AS n FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
        WHERE ${filtreJoint} AND tj.tour_elimine = 'Vainqueur' AND t.categorie = 'slam'
    `).get(id).n;

    const victoires = db.prepare(`
        SELECT COUNT(*) AS n FROM tournoi_matchs tm JOIN tournoi_joueurs tj ON tj.id = tm.vainqueur_id
        WHERE ${filtreJoint}
    `).get(id).n;

    const semainesTop10 = db.prepare(`SELECT COUNT(*) AS n FROM classement_historique WHERE cle = ? AND circuit = ? AND rang <= 10`).get(cle, circuit).n;
    const semainesNum1 = db.prepare(`SELECT COUNT(*) AS n FROM classement_historique WHERE cle = ? AND circuit = ? AND rang = 1`).get(cle, circuit).n;

    const qualifMasters = db.prepare(`
        SELECT COUNT(*) AS n FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
        WHERE ${filtreJoint} AND t.categorie = 'finals'
    `).get(id).n;

    const victoiresDur = victoiresParSurface('dur');
    const victoiresTerre = victoiresParSurface('terre');
    const victoiresHerbe = victoiresParSurface('herbe');

    // Intouchable + Serie de victoires partagent le meme parcours matchsOrientes,
    // calcules ensemble ici (valeur de CETTE entite) et via maxStatsSequentiellesCircuit
    // (record du circuit, un seul balayage du roster pour les deux).
    const matchs = matchsOrientes(filtreColonne, id);
    const intouchable = matchs.filter(function (m) { return m.victoire && estIntouchable(m.score); }).length;
    let meilleureSerie = 0, serieActuelle = 0;
    matchs.forEach(function (m) {
        if (m.victoire) { serieActuelle++; meilleureSerie = Math.max(meilleureSerie, serieActuelle); }
        else { serieActuelle = 0; }
    });
    const maxSequentiels = R.sequentiels;
    const titreAO = titresParNom('Open d\'Australie');
    const titreRG = titresParNom('Roland-Garros');
    const titreW = titresParNom('Wimbledon');
    const titreUS = titresParNom('US Open');

    // Balles de break sauvees : uniquement trackees sur la table `matchs`, qui
    // n'existe que pour un VRAI joueur (jamais de ligne `matchs` pour un rival,
    // meme quand il affronte un reel) - toujours 0 pour un rival, faute de donnee.
    const ballesBreakSauvees = filtreColonne === 'player_id'
        ? db.prepare('SELECT COALESCE(SUM(balles_break_sauvees), 0) AS n FROM matchs WHERE player_id = ?').get(id).n
        : 0;

    // Tous les badges obtiennent le palier "Legende" (peu importe le nombre) des
    // que leur valeur egale le record absolu du circuit pour cette statistique -
    // demande explicite de l'utilisateur, 2026-08-22. Un badge deja au sommet
    // numerique (ex: 4/4 Grand Chelem differents) obtient logiquement aussi
    // "Legende" des lors qu'il est le record (souvent le cas pour ce badge precis).
    return construireBadges([
        { id: 'victoires', nom: 'Victoires en tournoi', description: 'Matchs de tournoi remportés, toute la carrière', valeur: victoires, seuils: [50, 100, 150, 250, 500],
            estRecord: victoires === R.victoires },
        { id: 'victoires_dur', nom: 'Matchs gagnés sur dur', description: 'Matchs remportés sur surface dure', valeur: victoiresDur,
            seuils: [1, 25, 50, 75, 150], estRecord: victoiresDur === R.victoiresSurface.dur },
        { id: 'victoires_terre', nom: 'Matchs gagnés sur terre', description: 'Matchs remportés sur terre battue', valeur: victoiresTerre,
            seuils: [1, 25, 50, 75, 150], estRecord: victoiresTerre === R.victoiresSurface.terre },
        { id: 'victoires_herbe', nom: 'Matchs gagnés sur herbe', description: 'Matchs remportés sur herbe', valeur: victoiresHerbe,
            seuils: [1, 25, 50, 75, 150], estRecord: victoiresHerbe === R.victoiresSurface.herbe },
        { id: 'titres', nom: 'Titres remportés', description: 'Tournois remportés, toutes catégories confondues', valeur: titres, seuils: [5, 10, 15, 25, 50],
            estRecord: titres === R.titres },
        { id: 'titres_gc', nom: 'Titres du Grand Chelem', description: 'Open d\'Australie, Roland-Garros, Wimbledon, US Open remportés', valeur: titresGC, seuils: [5, 10, 15, 25, 50],
            estRecord: titresGC === R.titresCategorie.slam },
        { id: 'gc_differents', nom: 'Grand Chelem différents gagnés', description: 'Nombre de Grand Chelem distincts remportés au moins une fois', valeur: gcDifferents, seuils: [1, 2, 3, 4, 5],
            estRecord: gcDifferents === R.gcDifferents },
        { id: 'titres_m1000', nom: 'Titres Masters 1000', description: 'Tournois Masters 1000 remportés', valeur: titresM1000, seuils: [5, 10, 15, 25, 50],
            estRecord: titresM1000 === R.titresCategorie['1000'] },
        { id: 'top10', nom: 'Semaines dans le Top 10', description: 'Semaines passées dans le top 10 du classement Live', valeur: semainesTop10, seuils: [1, 10, 25, 50, 100],
            estRecord: semainesTop10 === R.semainesTop10 },
        { id: 'numero1', nom: 'Semaines N°1', description: 'Semaines passées n°1 du classement Live', valeur: semainesNum1, seuils: [1, 4, 12, 26, 52],
            estRecord: semainesNum1 === R.semainesNum1 },
        { id: 'masters_qualif', nom: 'Qualifications aux Masters', description: 'Qualifications au tournoi des Masters de fin de saison', valeur: qualifMasters, seuils: [1, 10, 25, 50, 100],
            estRecord: qualifMasters === R.qualifMasters },
        { id: 'victoire_ao', nom: 'Victoire Open d\'Australie', description: 'Titres remportés à l\'Open d\'Australie', valeur: titreAO, seuils: [1, 2, 3, 5, 8],
            estRecord: titreAO === R.titresNom['Open d\'Australie'] },
        { id: 'victoire_rg', nom: 'Victoire Roland-Garros', description: 'Titres remportés à Roland-Garros', valeur: titreRG, seuils: [1, 2, 3, 5, 8],
            estRecord: titreRG === R.titresNom['Roland-Garros'] },
        { id: 'victoire_wimbledon', nom: 'Victoire Wimbledon', description: 'Titres remportés à Wimbledon', valeur: titreW, seuils: [1, 2, 3, 5, 8],
            estRecord: titreW === R.titresNom['Wimbledon'] },
        { id: 'victoire_usopen', nom: 'Victoire US Open', description: 'Titres remportés à l\'US Open', valeur: titreUS, seuils: [1, 2, 3, 5, 8],
            estRecord: titreUS === R.titresNom['US Open'] },
        { id: 'victoire_masters', nom: 'Victoire Masters', description: 'Titres remportés au tournoi des Masters de fin de saison', valeur: titresMasters, seuils: [1, 2, 3, 5, 8],
            estRecord: titresMasters === R.titresCategorie.finals },
        { id: 'intouchable', nom: 'Intouchable', description: 'Matchs remportés sans perdre le moindre jeu', valeur: intouchable, seuils: [1, 5, 15, 25, 50],
            estRecord: intouchable === maxSequentiels.maxIntouchable },
        { id: 'serie_victoires', nom: 'Série de victoires', description: 'Meilleure série de matchs gagnés à la suite', valeur: meilleureSerie, seuils: [5, 10, 15, 25, 50],
            estRecord: meilleureSerie === maxSequentiels.maxSerie },
        { id: 'sang_froid', nom: 'Sang-froid', description: 'Balles de break sauvées, cumulées sur la carrière', valeur: ballesBreakSauvees, seuils: [40, 100, 200, 400, 800],
            estRecord: filtreColonne === 'player_id' && ballesBreakSauvees === R.sangFroid }
    ].concat(filtreColonne === 'player_id' ? [
        // Pas pour un rival : c'est lui-meme un bot.
        { id: 'victime', nom: 'Victime', description: 'Défaites contre un bot (tournois et Coupe Davis/BJK Cup en simple, hors forfaits)', valeur: defaitesContreBot(id),
            seuils: SEUILS_VICTIME }
    ] : []));
}

// Badges du COACH (distincts des badges par joueur ci-dessus) : cumules sur les
// 2 personnages + statistiques propres au coach (pronostics, saisons jouees).
// Jeux Olympiques delibirement absents (cf. calculerBadges ci-dessus).
function calculerBadgesCoach(userId) {
    const joueurs = db.prepare("SELECT id, type FROM players WHERE user_id = ? AND statut = 'valide'").all(userId);
    const idsJoueurs = joueurs.map(function (j) { return j.id; });
    const joueurRow = joueurs.find(function (j) { return j.type === 'joueur'; });
    const joueuseRow = joueurs.find(function (j) { return j.type === 'joueuse'; });

    let titres = 0, gcCumules = 0, mastersCumules = 0, appelKine = 0;
    if (idsJoueurs.length > 0) {
        const placeholders = idsJoueurs.map(function () { return '?'; }).join(',');
        titres = db.prepare(`
            SELECT COUNT(*) AS n FROM tournoi_joueurs WHERE player_id IN (${placeholders}) AND est_reel = 1 AND tour_elimine = 'Vainqueur'
        `).get(...idsJoueurs).n;

        gcCumules = db.prepare(`
            SELECT COUNT(*) AS n FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
            WHERE tj.player_id IN (${placeholders}) AND tj.est_reel = 1 AND tj.tour_elimine = 'Vainqueur' AND t.categorie = 'slam'
        `).get(...idsJoueurs).n;

        mastersCumules = db.prepare(`
            SELECT COUNT(*) AS n FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
            WHERE tj.player_id IN (${placeholders}) AND tj.est_reel = 1 AND tj.tour_elimine = 'Vainqueur' AND t.categorie = 'finals'
        `).get(...idsJoueurs).n;

        // Nombre d'INTERVENTIONS (alertes), pas de matchs - cf. nbAlertesKineDansMatch.
        appelKine = db.prepare(`SELECT evenements FROM matchs WHERE player_id IN (${placeholders}) AND kine_intervenu = 1`).all(...idsJoueurs)
            .reduce(function (total, r) { return total + nbAlertesKineDansMatch(r.evenements); }, 0);
    }

    // Nombre de saisons ou LES DEUX personnages ont chacun remporte au moins un
    // Grand Chelem (JO non compris, cf. Why plus haut).
    let gcMemeSaison = 0;
    if (joueurRow && joueuseRow) {
        function saisonsGC(playerId) {
            return new Set(db.prepare(`
                SELECT t.semaine FROM tournoi_joueurs tj JOIN tournois t ON t.id = tj.tournoi_id
                WHERE tj.player_id = ? AND tj.est_reel = 1 AND tj.tour_elimine = 'Vainqueur' AND t.categorie = 'slam'
            `).all(playerId).map(function (r) { return phaseAffichee(r.semaine).numeroSaison; }));
        }
        const saisonsJoueur = saisonsGC(joueurRow.id);
        const saisonsJoueuse = saisonsGC(joueuseRow.id);
        saisonsJoueur.forEach(function (s) { if (saisonsJoueuse.has(s)) gcMemeSaison++; });
    }

    // Semaines Top 10 ou les 2 personnages y sont EN MEME TEMPS (pas la somme des
    // semaines de chacun separement).
    let top10Simultanees = 0;
    if (joueurRow && joueuseRow) {
        top10Simultanees = db.prepare(`
            SELECT COUNT(*) AS n FROM classement_historique a JOIN classement_historique b ON a.semaine = b.semaine
            WHERE a.cle = ? AND a.circuit = 'ATP' AND a.rang <= 10 AND b.cle = ? AND b.circuit = 'WTA' AND b.rang <= 10
        `).get('joueur:' + joueurRow.id, 'joueur:' + joueuseRow.id).n;
    }

    const pointsPronos = db.prepare(`SELECT COALESCE(SUM(points_gagnes), 0) AS n FROM pronostics WHERE user_id = ? AND points_gagnes IS NOT NULL`).get(userId).n;

    const saisonsRows = db.prepare(`
        SELECT DISTINCT t.semaine FROM pronostics p JOIN tournois t ON t.id = p.tournoi_id WHERE p.user_id = ?
    `).all(userId);
    const saisonsJouees = new Set(saisonsRows.map(function (r) { return phaseAffichee(r.semaine).numeroSaison; })).size;

    // Badge special, designation manuelle (pas un calcul de statistique) : accorde
    // une fois pour toutes aux coachs ayant teste le jeu avant le vrai lancement.
    // Reutilise le mecanisme estRecord (voir construireBadges) pour un badge
    // binaire "on l'a ou pas" plutot qu'une progression a 5 paliers - directement
    // au palier maximal des qu'il est accorde, jamais de palier intermediaire.
    const estBetaTesteur = !!db.prepare('SELECT est_beta_testeur FROM users WHERE id = ?').get(userId).est_beta_testeur;

    return construireBadges([
        { id: 'beta_testeur', nom: 'Beta testeur', description: 'A permis de tester et résoudre les bugs avant la sortie du jeu. Merci à lui !', valeur: estBetaTesteur ? 1 : 0, seuils: [1, 1, 1, 1, 1], estRecord: estBetaTesteur },
        { id: 'titres_coach', nom: 'Titres cumulés', description: 'Titres remportés, cumulés sur les 2 personnages', valeur: titres, seuils: [1, 25, 50, 100, 250] },
        { id: 'gc_cumules', nom: 'Grand Chelems cumulés', description: 'Titres du Grand Chelem, cumulés sur les 2 personnages', valeur: gcCumules, seuils: [2, 5, 10, 20, 30] },
        { id: 'gc_meme_saison', nom: 'Grand Chelem la même saison', description: 'Saisons où les 2 personnages ont chacun remporté un Grand Chelem', valeur: gcMemeSaison, seuils: [1, 2, 3, 4, 5] },
        { id: 'masters_cumules', nom: 'Masters de fin d\'année cumulés', description: 'Titres du tournoi des Masters, cumulés sur les 2 personnages', valeur: mastersCumules, seuils: [1, 2, 3, 5, 8] },
        { id: 'points_pronos', nom: 'Points de pronostics', description: 'Points de pronostics cumulés, toute la carrière', valeur: pointsPronos, seuils: [200, 750, 1500, 2500, 5000] },
        { id: 'top10_simultane', nom: 'Semaines dans le Top 10 ensemble', description: 'Semaines où les 2 personnages sont dans le top 10 du classement Live en même temps', valeur: top10Simultanees, seuils: [1, 2, 3, 5, 10] },
        { id: 'saisons_jouees', nom: 'Saisons jouées', description: 'Saisons avec au moins un pronostic soumis', valeur: saisonsJouees, seuils: [1, 3, 5, 10, 20] },
        { id: 'appel_kine', nom: 'Appel au kiné', description: 'Interventions du kiné, cumulées sur les 2 personnages', valeur: appelKine, seuils: [5, 10, 15, 25, 50] },
        // Coach : le plus PETIT des 2 totaux (ex. ATP 5 / WTA 0 -> 0), demande explicite.
        { id: 'victime_coach', nom: 'Victime', description: 'Défaites contre un bot : le plus petit total entre le joueur et la joueuse', valeur: (joueurRow && joueuseRow) ? Math.min(defaitesContreBot(joueurRow.id), defaitesContreBot(joueuseRow.id)) : 0,
            seuils: SEUILS_VICTIME }
    ]);
}

// Tournois de 2 semaines : tournois.semaine (et donc matchs.semaine) porte la semaine de
// DEBUT. Un tel tournoi termine pendant sa 2e semaine (semaine_actuelle = debut + 1) doit
// donc rester visible cette semaine-la sur la page Matchs - sinon il disparaissait des
// qu'il se terminait, en pleine semaine, alors que ses matchs venaient d'etre joues (bug
// signale par l'utilisateur, 2026-09-26 : Open d'Australie, page Matchs vide en S4).
// Retour : { sql: fragment AND-ready ou 'FALSE', params: [...] } pour la semaine donnee.
const IDS_TOURNOIS_2_SEMAINES = CALENDRIER_TOURNOIS.filter(function (t) { return t.duree > 1; }).map(function (t) { return t.id; });
function conditionDeuxiemeSemaine(semaineActuelle) {
    return {
        sql: '(tournois.calendrier_id IN (' + IDS_TOURNOIS_2_SEMAINES.map(function () { return '?'; }).join(',') + ') AND tournois.semaine = ?)',
        params: IDS_TOURNOIS_2_SEMAINES.concat([semaineActuelle - 1])
    };
}

app.get('/api/matchs/semaine/:userId', (req, res) => {
    try {
        const userId = req.userId;
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const semaineActuelle = etat.semaine_actuelle;

        const joueurs = db.prepare("SELECT id, type FROM players WHERE user_id = ? AND statut = 'valide'").all(userId);
        if (joueurs.length === 0) {
            return res.json({ success: true, tournois: [] });
        }

        // Un joueur par circuit (ATP pour 'joueur', WTA pour 'joueuse') pour batir le
        // lien vers la fiche tournoi cote frontend - la fiche n'exige pas d'y etre
        // inscrit pour etre consultee.
        const joueurParCircuit = {};
        joueurs.forEach(function (p) { joueurParCircuit[p.type === 'joueur' ? 'ATP' : 'WTA'] = p.id; });

        // TOUS les tournois de la semaine sur les circuits du coach, inscrit ou non
        // (demande explicite : "je veux voir tous les matchs de la semaine, que mon
        // joueur y participe ou non") - plus seulement ceux ou l'un de mes joueurs a
        // une inscription reelle. Visible tant que 'a_venir' (quelle que soit
        // l'anciennete de tournois.semaine - un tournoi lent peut chevaucher un
        // changement de semaine sans etre termine), OU si le tournoi a demarre CETTE
        // semaine precisement. Remplace l'ancienne tolerance fixe d'un ecart de 1
        // semaine (qui gardait un tournoi deja termine visible une semaine de trop) -
        // demande explicite de l'utilisateur, 2026-09-17.
        const circuits = Object.keys(joueurParCircuit);
        if (circuits.length === 0) {
            return res.json({ success: true, tournois: [] });
        }
        const placeholders = circuits.map(function () { return '?'; }).join(',');
        const deuxiemeSemaine = conditionDeuxiemeSemaine(semaineActuelle);
        const tournois = db.prepare(`
            SELECT tournois.id, tournois.nom, tournois.circuit, tournois.surface,
                   tournois.calendrier_id, tournois.semaine, tournois.tour_actuel
            FROM tournois
            WHERE (tournois.statut = 'a_venir' OR tournois.semaine = ? OR ${deuxiemeSemaine.sql})
              AND tournois.circuit IN (${placeholders})
        `).all(semaineActuelle, ...deuxiemeSemaine.params, ...circuits);

        const resultat = tournois.map(function (t) {
            t.player_id = joueurParCircuit[t.circuit];
            // "Autres matchs" = tout ce qui n'est pas deja affiche dans "mes matchs"
            // (donc pas MES matchs a moi), PAS "tout match sans aucun vrai joueur" -
            // exclure purement match_id IS NOT NULL faisait disparaitre les tours
            // (souvent la demi-finale/la finale) ou un AUTRE coach avait un vrai
            // joueur engage : ce tour n'appartenait ni a "mes matchs" (pas mon joueur)
            // ni a "autres matchs" (exclu a tort), donc invisible pour moi (bug
            // signale par l'utilisateur, 2026-08-20). N'exclut desormais que les
            // matchs qui m'appartiennent VRAIMENT (matchs.user_id = moi, cote j1 ou j2).
            const matchs = db.prepare(`
                SELECT tournoi_matchs.id, tournoi_matchs.numero_tour, tournoi_matchs.ordre, tournoi_matchs.score,
                       tournoi_matchs.evenements, tournoi_matchs.match_id, tournoi_matchs.match_id_j2,
                       j1.nom AS joueur1_nom, j1.nationalite AS joueur1_nationalite, j1.player_id AS joueur1_player_id, j1.rival_id AS joueur1_rival_id,
                       j2.nom AS joueur2_nom, j2.nationalite AS joueur2_nationalite, j2.player_id AS joueur2_player_id, j2.rival_id AS joueur2_rival_id,
                       u1.pseudo AS joueur1_coach, u2.pseudo AS joueur2_coach
                FROM tournoi_matchs
                JOIN tournoi_joueurs AS j1 ON j1.id = tournoi_matchs.joueur1_id
                LEFT JOIN tournoi_joueurs AS j2 ON j2.id = tournoi_matchs.joueur2_id
                LEFT JOIN players AS p1 ON p1.id = j1.player_id
                LEFT JOIN users AS u1 ON u1.id = p1.user_id
                LEFT JOIN players AS p2 ON p2.id = j2.player_id
                LEFT JOIN users AS u2 ON u2.id = p2.user_id
                LEFT JOIN matchs AS m1 ON m1.id = tournoi_matchs.match_id
                LEFT JOIN matchs AS m2 ON m2.id = tournoi_matchs.match_id_j2
                WHERE tournoi_matchs.tournoi_id = ?
                  AND j1.nom != 'BYE' AND (j2.nom IS NULL OR j2.nom != 'BYE')
                  AND (m1.id IS NULL OR m1.user_id != ?)
                  AND (m2.id IS NULL OR m2.user_id != ?)
                ORDER BY tournoi_matchs.ordre
            `).all(t.id, userId, userId);
            // Classement Live courant (nul pour un lambda, jamais classe) - meme
            // convention que adversaireClassement sur la fiche adversaire, demande par
            // l'utilisateur pour le Multiplex (2026-09-05).
            const rangsCircuit = calculerRangsLiveGlobal(t.circuit);
            matchs.forEach(function (m) {
                m.score = scoreVuDeJ1(m.score, !!m.joueur1_player_id, !!m.joueur2_player_id);
                m.joueur1_drapeau = drapeau(m.joueur1_nationalite);
                m.joueur2_drapeau = drapeau(m.joueur2_nationalite);
                m.joueur1_classement = rangsCircuit.get(m.joueur1_player_id ? 'joueur:' + m.joueur1_player_id : 'rival:' + m.joueur1_rival_id) || null;
                m.joueur2_classement = m.joueur2_nom ? (rangsCircuit.get(m.joueur2_player_id ? 'joueur:' + m.joueur2_player_id : 'rival:' + m.joueur2_rival_id) || null) : null;
                // Deroule complet jamais envoye ici (spoilerait le score des l'ouverture
                // de la page) - juste un indicateur, le vrai contenu se recupere via
                // /api/tournois/match-bot/:id au clic sur un mode de visionnage. La ligne
                // a deja ete exclue plus haut si elle m'appartenait, donc match_id/
                // match_id_j2 non nuls ici signifient toujours "un AUTRE coach".
                m.aReplayBot = !!m.evenements || !!m.match_id || !!m.match_id_j2;
                delete m.evenements;
            });
            // Appli (?prochains=1, 2026-12-20) : tournoi tire au sort mais pas encore commence
            // -> affiches du 1er tour reconstituees depuis le tableau (aucune ligne
            // tournoi_matchs n'existe avant que le match soit joue), pour que « Tous les
            // matchs de la semaine » montre les matchs a suivre de la semaine suivante.
            if (req.query.prochains === '1' && matchs.length === 0 && !t.tour_actuel) {
                const places = db.prepare(`
                    SELECT tj.nom, tj.nationalite, tj.player_id, tj.rival_id, tj.tete_de_serie, tj.position_tableau, u.pseudo AS coach
                    FROM tournoi_joueurs tj
                    LEFT JOIN players p ON p.id = tj.player_id
                    LEFT JOIN users u ON u.id = p.user_id
                    WHERE tj.tournoi_id = ? AND tj.position_tableau >= 0
                    ORDER BY tj.position_tableau
                `).all(t.id);
                for (let k = 0; k + 1 < places.length; k += 2) {
                    const a = places[k], b = places[k + 1];
                    if (a.nom === 'BYE' || b.nom === 'BYE') continue;
                    matchs.push({
                        id: 'p' + t.id + '-' + k, numero_tour: ROUND_LABELS[places.length] || '1er tour', ordre: k / 2 + 1, score: null, aJouer: true,
                        match_id: null, match_id_j2: null, aReplayBot: false,
                        joueur1_nom: a.nom, joueur1_nationalite: a.nationalite, joueur1_player_id: a.player_id, joueur1_rival_id: a.rival_id, joueur1_coach: a.coach,
                        joueur2_nom: b.nom, joueur2_nationalite: b.nationalite, joueur2_player_id: b.player_id, joueur2_rival_id: b.rival_id, joueur2_coach: b.coach,
                        joueur1_drapeau: drapeau(a.nationalite), joueur2_drapeau: drapeau(b.nationalite),
                        joueur1_seed: a.tete_de_serie, joueur2_seed: b.tete_de_serie,
                        joueur1_classement: rangsCircuit.get(a.player_id ? 'joueur:' + a.player_id : 'rival:' + a.rival_id) || null,
                        joueur2_classement: rangsCircuit.get(b.player_id ? 'joueur:' + b.player_id : 'rival:' + b.rival_id) || null
                    });
                }
            }
            return {
                tournoiId: t.id, nom: t.nom, circuit: t.circuit, surface: t.surface,
                calendrierId: t.calendrier_id, playerId: t.player_id, semaine: t.semaine,
                positionSemaine: positionSemaineAffichee(t.semaine), matchs: matchs,
                // pays du tournoi (drapeau du bandeau, appli a la DA abcef, 2026-12-20)
                pays: (CALENDRIER_TOURNOIS.find(function (e) { return e.id === t.calendrier_id; }) || {}).pays || null
            };
        }).filter(function (t) { return t.matchs.length > 0; });

        res.json({ success: true, tournois: resultat });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/matchs/:userId', (req, res) => {
    try {
        const userId = req.userId;
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();

        // Visible tant que le tournoi/la rencontre de Coupe d'origine est encore
        // 'a_venir' (quelle que soit l'anciennete de matchs.semaine - un tournoi lent
        // peut chevaucher un changement de semaine sans etre termine), OU si le match a
        // eu lieu CETTE semaine precisement. Remplace l'ancienne tolerance fixe
        // "semaine_actuelle-1 a semaine_actuelle" (2026-08-21) qui gardait aussi bien
        // trop longtemps un tournoi deja termine la semaine precedente que pas assez
        // longtemps un tournoi encore en cours a cheval sur 2 semaines - demande
        // explicite de l'utilisateur, 2026-09-17 : un tournoi termine doit disparaitre
        // de "Mes matchs" des que la semaine change, pas rester visible une semaine de
        // plus. "Historique de mes matchs" sur la fiche joueur (adversaire.html) reste
        // la vraie page d'archive complete.
        const deuxiemeSemaine = conditionDeuxiemeSemaine(etat.semaine_actuelle);
        const matchs = db.prepare(`
            SELECT matchs.id, matchs.player_id, matchs.surface, matchs.difficulte, matchs.semaine,
                   matchs.vainqueur, matchs.score, matchs.niveau_joueur, matchs.niveau_adversaire, matchs.date_creation,
                   matchs.tournoi_id, matchs.numero_tour, matchs.coupe_equipe_id, tournois.nom AS tournoi_nom, tournois.calendrier_id AS tournoi_calendrier_id,
                   tournois.statut AS tournoi_statut, coupe_equipes.statut AS coupe_statut,
                   players.prenom, players.nom, players.type, players.nationalite,
                   tj1.player_id AS tj1_player_id, tj1.rival_id AS tj1_rival_id, tj1.nom AS tj1_nom, tj1.nationalite AS tj1_nationalite,
                   tj2.player_id AS tj2_player_id, tj2.rival_id AS tj2_rival_id, tj2.nom AS tj2_nom, tj2.nationalite AS tj2_nationalite
            FROM matchs
            JOIN players ON players.id = matchs.player_id
            LEFT JOIN tournois ON tournois.id = matchs.tournoi_id
            LEFT JOIN coupe_equipes ON coupe_equipes.id = matchs.coupe_equipe_id
            LEFT JOIN tournoi_matchs AS tm ON tm.match_id = matchs.id OR tm.match_id_j2 = matchs.id
            LEFT JOIN tournoi_joueurs AS tj1 ON tj1.id = tm.joueur1_id
            LEFT JOIN tournoi_joueurs AS tj2 ON tj2.id = tm.joueur2_id
            WHERE matchs.user_id = ?
              AND (tournois.statut = 'a_venir' OR coupe_equipes.statut = 'a_venir' OR matchs.semaine = ? OR ${deuxiemeSemaine.sql})
            ORDER BY matchs.id DESC
        `).all(userId, etat.semaine_actuelle, ...deuxiemeSemaine.params);

        const nbDivisionsCoupeCache = {};
        matchs.forEach(function (m) {
            // Niveau de l'adversaire confidentiel, meme regle que partout ailleurs
            // (fiche de tournoi, fiche adversaire, /api/matchs/detail) - niveau_joueur
            // reste envoye tel quel, toujours le mien ici (WHERE matchs.user_id = userId
            // ci-dessus), mais niveau_adversaire fuitait en clair pour chaque match de
            // cette liste (bug signale par l'utilisateur, 2026-09-27).
            delete m.niveau_adversaire;
            // Meme critere que le WHERE ci-dessus (coherent avec ce qui est visible du
            // tout) : Live reste accessible tant que le tournoi/la rencontre est encore
            // en cours, ou si le match a eu lieu cette semaine precisement.
            m.estSemaineActuelle = m.tournoi_statut === 'a_venir' || m.coupe_statut === 'a_venir' || m.semaine === etat.semaine_actuelle
                || (IDS_TOURNOIS_2_SEMAINES.indexOf(m.tournoi_calendrier_id) !== -1 && m.semaine === etat.semaine_actuelle - 1);
            m.positionSemaine = positionSemaineAffichee(m.semaine);
            // Les matchs amicaux (pas de tournoi_id) peuvent avoir lieu meme en
            // Pre-saison/Semaine 0, ou positionSemaine est null - libelle de repli
            // complet pour ce cas precis (jamais utilise pour un match de tournoi,
            // toujours en semaine de type 'tournoi' donc positionSemaine deja valide).
            const phaseM = phaseDeSemaine(m.semaine);
            m.semaineLabel = phaseM.type === 'tournoi' ? ('Semaine ' + phaseM.positionSemaine)
                : (phaseM.type === 'presaison' ? 'Pré-saison' : 'Semaine 0');
            m.joueur_drapeau = drapeau(m.nationalite);
            // Classement Live courant du coach (toujours classe, c'est un joueur reel
            // valide) - demande par l'utilisateur pour le Multiplex (2026-09-05).
            const circuitM = m.type === 'joueur' ? 'ATP' : 'WTA';
            m.classement = calculerRangsLiveGlobal(circuitM).get('joueur:' + m.player_id) || null;
            if (m.tournoi_id) {
                // Un match reel-vs-reel a 2 lignes matchs distinctes (une par coach),
                // reliees respectivement par match_id ET match_id_j2 - se fier a
                // est_reel pour deviner qui est l'adversaire (comme avant) rate ce cas
                // (tj1 ET tj2 tous les deux reels). Determiner "qui je suis" via QUELLE
                // COLONNE a matche (match_id vs match_id_j2, tente brievement le
                // 2026-08-20) est FAUX pour un simple reel-vs-lambda : la ligne
                // tournoi_matchs.match_id pointe TOUJOURS vers l'unique vrai joueur,
                // meme quand il est tire en position joueur2_id du tableau - la seule
                // comparaison fiable est le player_id (le lambda a toujours
                // tj_player_id = NULL, jamais egal au mien).
                const jeSuisTj1 = m.tj1_player_id === m.player_id;
                m.adversaire_nom = jeSuisTj1 ? m.tj2_nom : m.tj1_nom;
                m.adversaire_nationalite = jeSuisTj1 ? m.tj2_nationalite : m.tj1_nationalite;
                m.adversaire_drapeau = drapeau(m.adversaire_nationalite);
                m.adversaire_player_id = jeSuisTj1 ? m.tj2_player_id : m.tj1_player_id;
                m.adversaire_rival_id = jeSuisTj1 ? m.tj2_rival_id : m.tj1_rival_id;
            } else if (m.difficulte === 'coupe' && m.coupe_equipe_id) {
                const tieCoupe = db.prepare('SELECT * FROM coupe_equipes WHERE id = ?').get(m.coupe_equipe_id);
                const rubber = db.prepare(`
                    SELECT * FROM coupe_rubbers WHERE coupe_equipe_id = ?
                    AND ((domicile_est_reel = 1 AND (domicile_id = ? OR domicile_id2 = ?))
                      OR (exterieur_est_reel = 1 AND (exterieur_id = ? OR exterieur_id2 = ?)))
                `).all(m.coupe_equipe_id, m.player_id, m.player_id, m.player_id, m.player_id)
                    .find(function (r) { return libelleRubber(r.numero) === m.numero_tour; });

                if (rubber) {
                    const jeSuisDomicile = rubber.domicile_est_reel === 1 && (rubber.domicile_id === m.player_id || rubber.domicile_id2 === m.player_id);
                    const advEstReel = jeSuisDomicile ? !!rubber.exterieur_est_reel : !!rubber.domicile_est_reel;
                    const adv1Id = jeSuisDomicile ? rubber.exterieur_id : rubber.domicile_id;
                    const adv1 = identiteJoueurOuRival(advEstReel, adv1Id);
                    const adv2Id = jeSuisDomicile ? rubber.exterieur_id2 : rubber.domicile_id2;
                    const adv2 = adv2Id ? identiteJoueurOuRival(advEstReel, adv2Id) : null;
                    m.adversaire_nom = adv2 ? (adv1.nom + ' / ' + adv2.nom) : (adv1 ? adv1.nom : null);
                    m.adversaire_nationalite = adv1 ? adv1.nationalite : null;
                    m.adversaire_drapeau = drapeau(m.adversaire_nationalite);
                    // Lien cliquable uniquement en simple (un double n'a pas de fiche
                    // adversaire unique vers laquelle pointer).
                    if (adv1 && !adv2) {
                        m.adversaire_player_id = advEstReel ? adv1Id : null;
                        m.adversaire_rival_id = advEstReel ? null : adv1Id;
                    }
                }
                if (tieCoupe) {
                    m.coupe_manche = LABELS_MANCHE[tieCoupe.manche] || tieCoupe.manche;
                    m.coupe_nation_domicile = tieCoupe.nation_domicile;
                    m.coupe_nation_exterieur = tieCoupe.nation_exterieur;
                    const cleDivisions = tieCoupe.saison + '_' + tieCoupe.circuit;
                    if (!(cleDivisions in nbDivisionsCoupeCache)) {
                        nbDivisionsCoupeCache[cleDivisions] = db.prepare('SELECT MAX(division) AS n FROM coupe_equipes WHERE saison = ? AND circuit = ?').get(tieCoupe.saison, tieCoupe.circuit).n || 1;
                    }
                    m.coupe_division = nbDivisionsCoupeCache[cleDivisions] > 1 ? tieCoupe.division : null;
                }
            }
            // Nul pour un adversaire lambda (jamais classe) ou un double (pas d'identite
            // unique liee ci-dessus) - meme convention que classementALaSemaine ailleurs.
            if (m.adversaire_player_id || m.adversaire_rival_id) {
                const circuitAdv = circuitM; // face-a-face toujours sur le meme circuit
                m.adversaire_classement = calculerRangsLiveGlobal(circuitAdv)
                    .get(m.adversaire_player_id ? 'joueur:' + m.adversaire_player_id : 'rival:' + m.adversaire_rival_id) || null;
            } else {
                m.adversaire_classement = null;
            }
        });

        res.json({ success: true, matchs, semaineActuelle: etat.semaine_actuelle });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/matchs/detail/:matchId', (req, res) => {
    try {
        const { matchId } = req.params;
        const userId = req.userId;

        // Un match de tournoi est public (le tableau lui-meme l'est deja, cf. fiche
        // adversaire) - seuls les matchs amicaux (tournoi_id NULL) restent prives au
        // coach qui les a joues.
        const match = db.prepare(`
            SELECT matchs.*, tournois.nom AS tournoi_nom, players.prenom, players.nom, players.type,
                   tj1.player_id AS tj1_player_id, tj1.nom AS tj1_nom,
                   tj2.player_id AS tj2_player_id, tj2.nom AS tj2_nom
            FROM matchs
            JOIN players ON players.id = matchs.player_id
            LEFT JOIN tournois ON tournois.id = matchs.tournoi_id
            LEFT JOIN tournoi_matchs AS tm ON tm.match_id = matchs.id OR tm.match_id_j2 = matchs.id
            LEFT JOIN tournoi_joueurs AS tj1 ON tj1.id = tm.joueur1_id
            LEFT JOIN tournoi_joueurs AS tj2 ON tj2.id = tm.joueur2_id
            WHERE matchs.id = ? AND (matchs.user_id = ? OR matchs.tournoi_id IS NOT NULL)
        `).get(matchId, userId);

        if (!match) {
            return res.status(404).json({ error: 'Match introuvable.' });
        }

        // Nom de l'adversaire, pour que le Live/Teletexte puisse afficher les vrais
        // noms au lieu de "Toi"/"Adversaire" (demande utilisateur, 2026-08-20) - un
        // match reel-vs-reel a 2 lignes matchs (une par coach), reliees par match_id
        // ET match_id_j2 respectivement, d'ou l'extension du JOIN ci-dessus. Determiner
        // "qui je suis" via QUELLE COLONNE a matche (tente brievement le 2026-08-20)
        // est FAUX pour un simple reel-vs-lambda : tournoi_matchs.match_id pointe
        // TOUJOURS vers l'unique vrai joueur, meme tire en position joueur2_id du
        // tableau - seule la comparaison par player_id est fiable (le lambda a
        // toujours tj_player_id = NULL, jamais egal au mien).
        if (match.tournoi_id) {
            const jeSuisTj1 = match.tj1_player_id === match.player_id;
            match.adversaire_nom = jeSuisTj1 ? match.tj2_nom : match.tj1_nom;
        } else if (match.difficulte === 'coupe' && match.coupe_equipe_id) {
            const rubber = db.prepare(`
                SELECT * FROM coupe_rubbers WHERE coupe_equipe_id = ?
                AND ((domicile_est_reel = 1 AND (domicile_id = ? OR domicile_id2 = ?))
                  OR (exterieur_est_reel = 1 AND (exterieur_id = ? OR exterieur_id2 = ?)))
            `).all(match.coupe_equipe_id, match.player_id, match.player_id, match.player_id, match.player_id)
                .find(function (r) { return libelleRubber(r.numero) === match.numero_tour; });
            if (rubber) {
                const jeSuisDomicile = rubber.domicile_est_reel === 1 && (rubber.domicile_id === match.player_id || rubber.domicile_id2 === match.player_id);
                const advEstReel = jeSuisDomicile ? !!rubber.exterieur_est_reel : !!rubber.domicile_est_reel;
                const adv1 = identiteJoueurOuRival(advEstReel, jeSuisDomicile ? rubber.exterieur_id : rubber.domicile_id);
                const adv2Id = jeSuisDomicile ? rubber.exterieur_id2 : rubber.domicile_id2;
                const adv2 = adv2Id ? identiteJoueurOuRival(advEstReel, adv2Id) : null;
                match.adversaire_nom = adv2 ? (adv1.nom + ' / ' + adv2.nom) : (adv1 ? adv1.nom : null);
            }
        }
        delete match.tj1_player_id; delete match.tj1_nom; delete match.tj2_player_id; delete match.tj2_nom;

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        match.evenements = JSON.parse(match.evenements);
        match.estSemaineActuelle = etat.semaine_actuelle - match.semaine <= 1;

        // Niveau confidentiel (meme principe que le tableau de tournoi, cf. fiche
        // adversaire) : le niveau adverse n'est jamais envoye, quel que soit le
        // spectateur - et le niveau du joueur lui-meme seulement au coach proprietaire
        // de ce match (un tiers qui consulte un match public d'un autre coach ne doit
        // voir le niveau d'aucun des deux).
        delete match.niveau_adversaire;
        // Niveaux « points importants » (colonnes ajoutees le 2026-10-01) : meme regle,
        // oubliees jusqu'ici car lues par le SELECT matchs.* (fuite trouvee le 2026-12-23).
        delete match.niveau_mental_adversaire;
        if (Number(match.user_id) !== Number(userId)) {
            delete match.niveau_joueur;
            delete match.niveau_mental_joueur;
        }

        res.json({ success: true, match });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Deroule complet d'un match "public" (pas le mien) affiche derriere un mode de
// visionnage sur un match ou je ne suis pas implique : soit 100% bots (evenements
// stockes directement sur tournoi_matchs), soit un vrai joueur d'un AUTRE coach
// (le deroule vit alors dans sa propre ligne `matchs`, ecrit de SON point de vue -
// "Toi"/"Adversaire" remplaces ici par les vrais noms des 2 entrants pour un
// spectateur neutre). Public comme le reste d'un tableau de tournoi deja tire,
// pas de verification de proprietaire.
app.get('/api/tournois/match-bot/:tournoiMatchId', (req, res) => {
    try {
        const { tournoiMatchId } = req.params;

        const match = db.prepare(`
            SELECT tournoi_matchs.score, tournoi_matchs.evenements, tournoi_matchs.match_id, tournoi_matchs.match_id_j2, tournois.semaine,
                   j1.nom AS joueur1_nom, j1.nationalite AS joueur1_nationalite, j1.player_id AS joueur1_player_id,
                   j2.nom AS joueur2_nom, j2.nationalite AS joueur2_nationalite, j2.player_id AS joueur2_player_id,
                   vj.nom AS vainqueur_nom
            FROM tournoi_matchs
            JOIN tournois ON tournois.id = tournoi_matchs.tournoi_id
            JOIN tournoi_joueurs AS j1 ON j1.id = tournoi_matchs.joueur1_id
            LEFT JOIN tournoi_joueurs AS j2 ON j2.id = tournoi_matchs.joueur2_id
            LEFT JOIN tournoi_joueurs AS vj ON vj.id = tournoi_matchs.vainqueur_id
            WHERE tournoi_matchs.id = ?
        `).get(tournoiMatchId);

        if (!match) {
            return res.status(404).json({ error: 'Match introuvable.' });
        }

        // cote1EstA : quel physique (joueur1 ou joueur2) correspond au cote "A" des
        // evenements (jeuxA/setsA) - le moteur de simulation etiquette toujours un cote
        // "A" en interne, sans lien fixe avec la position dans le tableau. Necessaire
        // pour le tableau de score en direct du Multiplex (server ligne 4089 : "le
        // joueur reel est toujours simule cote A", et resoudreMatchAdversaire ligne 4250
        // : cote 100% lambda, j1 est toujours passe en A) - jamais utilise avant
        // l'ajout du Multiplex, qui a besoin d'attribuer chaque score au bon joueur.
        let evenements, cote1EstA;
        if (match.evenements) {
            evenements = JSON.parse(match.evenements);
            cote1EstA = true;
        } else if (match.match_id || match.match_id_j2) {
            const ligne = db.prepare('SELECT player_id, evenements FROM matchs WHERE id = ?').get(match.match_id || match.match_id_j2);
            if (!ligne) {
                return res.status(404).json({ error: 'Match introuvable.' });
            }
            // match_id (cote "j1") n'appartient PAS toujours au joueur1 : pour un match
            // reel-vs-lambda, match_id pointe simplement vers l'unique vrai joueur,
            // quelle que soit sa position dans le tableau (contrairement au reel-vs-reel
            // ou match_id/match_id_j2 correspondent bien a j1/j2). Comparer matchs.player_id
            // aux 2 cotes plutot que de deviner via quelle colonne est renseignee.
            const proprietaireEstJ1 = ligne.player_id === match.joueur1_player_id;
            const nomProprietaire = proprietaireEstJ1 ? match.joueur1_nom : match.joueur2_nom;
            const nomAdversaire = proprietaireEstJ1 ? match.joueur2_nom : match.joueur1_nom;
            evenements = JSON.parse(ligne.evenements).map(function (evt) {
                return evt.texte ? Object.assign({}, evt, { texte: evt.texte.replace(/\bToi\b/g, nomProprietaire).replace(/\bAdversaire\b/g, nomAdversaire) }) : evt;
            });
            // Le proprietaire (quel qu'il soit) est toujours simule cote A (voir
            // jouerMatchTournoi) - cote1EstA vaut donc vrai seulement s'il est aussi j1.
            cote1EstA = proprietaireEstJ1;
        } else {
            return res.status(404).json({ error: 'Match introuvable.' });
        }

        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        match.joueur1_drapeau = drapeau(match.joueur1_nationalite);
        match.joueur2_drapeau = drapeau(match.joueur2_nationalite);
        match.evenements = evenements;
        match.cote1EstA = cote1EstA;
        match.estSemaineActuelle = etat.semaine_actuelle - match.semaine <= 1;

        res.json({ success: true, match });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// ---------- Statistiques ----------

// Confrontations entre VRAIS joueurs uniquement (les lambdas jetables des tournois
// n'ont pas d'identite stable d'un tournoi a l'autre, et les 200 rivaux persistants
// par circuit rendraient une matrice complete enorme et peu lisible pour peu de
// confrontations repetees). tournoi_matchs est la seule table qui connait les DEUX
// cotes d'un match (contrairement a `matchs`, cote unique).
app.get('/api/statistiques/confrontations', (req, res) => {
    try {
        const rows = db.prepare(`
            SELECT j1.player_id AS p1, j2.player_id AS p2, j1.id AS j1_id, j2.id AS j2_id, tm.vainqueur_id
            FROM tournoi_matchs tm
            JOIN tournoi_joueurs j1 ON j1.id = tm.joueur1_id
            JOIN tournoi_joueurs j2 ON j2.id = tm.joueur2_id
            WHERE j1.est_reel = 1 AND j2.est_reel = 1 AND tm.vainqueur_id IS NOT NULL
        `).all();

        const parPaire = new Map();
        rows.forEach(function (r) {
            const vainqueurPlayerId = r.vainqueur_id === r.j1_id ? r.p1 : r.p2;
            const a = Math.min(r.p1, r.p2), b = Math.max(r.p1, r.p2);
            const cle = a + '-' + b;
            if (!parPaire.has(cle)) parPaire.set(cle, { a, b, victoiresA: 0, victoiresB: 0 });
            const entree = parPaire.get(cle);
            if (vainqueurPlayerId === a) entree.victoiresA++; else entree.victoiresB++;
        });

        const joueursParId = new Map(
            db.prepare("SELECT id, prenom, nom, nationalite, type FROM players WHERE statut = 'valide'").all()
                .map(function (p) { return [p.id, p]; })
        );

        const confrontations = Array.from(parPaire.values())
            .filter(function (c) { return joueursParId.has(c.a) && joueursParId.has(c.b); })
            .map(function (c) {
                const ja = joueursParId.get(c.a);
                const jb = joueursParId.get(c.b);
                return {
                    joueur1: { id: ja.id, prenom: ja.prenom, nom: ja.nom, drapeau: drapeau(ja.nationalite), type: ja.type },
                    joueur2: { id: jb.id, prenom: jb.prenom, nom: jb.nom, drapeau: drapeau(jb.nationalite), type: jb.type },
                    victoires1: c.victoiresA, victoires2: c.victoiresB,
                    nbMatchs: c.victoiresA + c.victoiresB
                };
            })
            .sort(function (x, y) { return y.nbMatchs - x.nbMatchs; });

        res.json({ success: true, confrontations });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Almanach : palmares + top 10 par saison COMPLETE (la saison en cours n'est pas
// archivee tant qu'elle n'est pas terminee). Le classement de fin de saison est
// recalcule a la volee sur la fenetre exacte de cette saison (calculerClassementGlobal),
// pas relu depuis classement_historique qui ne stocke que des photos Live (fenetre
// glissante de 52 semaines) - le "classement de fin de saison" traditionnel, lui,
// correspond a la Race (points marques dans la saison), recalculable a tout moment
// puisque tournois/tournoi_joueurs ne sont jamais purges.
app.get('/api/statistiques/almanach', (req, res) => {
    try {
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const saisonCouranteAffichee = phaseAffichee(etat.semaine_actuelle).numeroSaison;
        const offset = decalageSaison();

        function top10(circuit, semaineDebut, semaineFin) {
            return calculerClassementGlobal(circuit, semaineDebut, semaineFin).slice(0, 10).map(function (c, i) {
                return { rang: i + 1, nom: c.nom, drapeau: c.drapeau, points: c.points };
            });
        }

        const saisons = [];
        for (let n = 1; n < saisonCouranteAffichee; n++) {
            const absN = n + offset;
            const semaineDebut = (absN - 1) * LONGUEUR_SAISON + 1;
            const semaineFin = absN * LONGUEUR_SAISON;

            const tournois = db.prepare(`
                SELECT t.nom, t.circuit, t.categorie,
                       tj.nom AS vainqueur_nom, tj.nationalite AS vainqueur_nationalite,
                       tj.player_id AS vainqueur_player_id, tj.rival_id AS vainqueur_rival_id, tj.est_reel AS vainqueur_est_reel
                FROM tournois t
                LEFT JOIN tournoi_joueurs tj ON tj.tournoi_id = t.id AND tj.tour_elimine = 'Vainqueur'
                WHERE t.categorie IN ('slam', 'finals') AND t.statut = 'termine' AND t.semaine BETWEEN ? AND ?
                ORDER BY t.semaine ASC, t.circuit ASC
            `).all(semaineDebut, semaineFin).map(function (t) {
                return {
                    nom: t.nom, circuit: t.circuit, categorie: t.categorie,
                    vainqueur: t.vainqueur_nom ? {
                        nom: t.vainqueur_nom, drapeau: drapeau(t.vainqueur_nationalite),
                        type: t.vainqueur_est_reel ? 'reel' : 'rival',
                        id: t.vainqueur_est_reel ? t.vainqueur_player_id : t.vainqueur_rival_id
                    } : null
                };
            });

            if (tournois.length === 0) continue;

            saisons.push({
                numeroSaison: n, tournois,
                topAtp: top10('ATP', semaineDebut, semaineFin),
                topWta: top10('WTA', semaineDebut, semaineFin)
            });
        }

        saisons.sort(function (a, b) { return b.numeroSaison - a.numeroSaison; });

        res.json({ success: true, saisons });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// ---------- Statistiques : Pantheon ----------
// Classement de carriere des VRAIS joueurs uniquement (rivaux exclus, comme
// Confrontations/Records - choix explicite de l'utilisateur, 2026-09-07). Points
// cumules sur toutes les saisons : semaines passees en tete du classement Live +
// resultats en tournoi ponderes par categorie. Bareme fourni par l'utilisateur.
//   - Semaine n°1 : 3 pts ; semaine aux rangs 2 a 10 : 0,75 pt. EXCLUSIF : une
//     semaine n°1 ne compte pas aussi comme une semaine top 10.
//   - classement_historique n'a pas d'historique retroactif (alimente depuis le
//     2026-07-24 seulement), meme limite que les badges "Semaines N°1".
const PANTHEON_BAREME = {
    slam:   { 'Vainqueur': 100, 'Finale': 60, '1/2 finale': 30, '1/4 finale': 10, '8e de finale': 4 },
    finals: { 'Vainqueur': 65, 'Finale': 35, 'Demi-finale': 20, '1/2 finale': 20 },
    '1000': { 'Vainqueur': 40, 'Finale': 25, '1/2 finale': 14, '1/4 finale': 5 },
    '500':  { 'Vainqueur': 20, 'Finale': 6 },
    '250':  { 'Vainqueur': 12, 'Finale': 3 }
};
// Masters de fin de saison : y etre qualifie (present dans le tableau, quelle que
// soit la sortie) vaut deja 10 pts - plancher sous le bareme ci-dessus.
const PANTHEON_FINALS_PARTICIPATION = 10;

function pointsPantheonResultat(categorie, tourElimine) {
    const table = PANTHEON_BAREME[categorie];
    const brut = table ? (table[tourElimine] || 0) : 0;
    return categorie === 'finals' ? Math.max(PANTHEON_FINALS_PARTICIPATION, brut) : brut;
}

function pantheonCircuit(circuit) {
    const type = circuit === 'ATP' ? 'joueur' : 'joueuse';
    const joueurs = db.prepare("SELECT id, prenom, nom, nationalite FROM players WHERE type = ? AND statut = 'valide'").all(type);

    // Semaines n°1 / top 10 par cle 'joueur:ID' (classement_historique = photo Live
    // hebdomadaire de tout le circuit, rivaux compris, mais on ne garde que les reels).
    const rangs = new Map();
    db.prepare(`
        SELECT cle,
               SUM(CASE WHEN rang = 1 THEN 1 ELSE 0 END) AS sem1,
               SUM(CASE WHEN rang BETWEEN 2 AND 10 THEN 1 ELSE 0 END) AS semTop10
        FROM classement_historique
        WHERE circuit = ? AND cle LIKE 'joueur:%'
        GROUP BY cle
    `).all(circuit).forEach(function (r) {
        rangs.set(Number(r.cle.split(':')[1]), { sem1: r.sem1, semTop10: r.semTop10 });
    });

    // Points de tournoi (tournois termines uniquement).
    const tournoiPts = new Map();
    db.prepare(`
        SELECT tj.player_id AS playerId, t.categorie AS categorie, tj.tour_elimine AS tourElimine
        FROM tournoi_joueurs tj
        JOIN tournois t ON t.id = tj.tournoi_id
        JOIN players p ON p.id = tj.player_id
        WHERE tj.est_reel = 1 AND p.type = ? AND p.statut = 'valide' AND t.statut = 'termine'
    `).all(type).forEach(function (r) {
        tournoiPts.set(r.playerId, (tournoiPts.get(r.playerId) || 0) + pointsPantheonResultat(r.categorie, r.tourElimine));
    });

    const liste = joueurs.map(function (p) {
        const rg = rangs.get(p.id) || { sem1: 0, semTop10: 0 };
        const ptsClassement = rg.sem1 * 3 + rg.semTop10 * 0.75;
        const ptsTournois = tournoiPts.get(p.id) || 0;
        return {
            id: p.id, prenom: p.prenom, nom: p.nom, drapeau: drapeau(p.nationalite),
            points: Math.round((ptsClassement + ptsTournois) * 100) / 100,
            detail: {
                semainesNum1: rg.sem1,
                semainesTop10: rg.semTop10,
                pointsClassement: Math.round(ptsClassement * 100) / 100,
                pointsTournois: ptsTournois
            }
        };
    });

    liste.sort(function (a, b) { return b.points - a.points || a.nom.localeCompare(b.nom); });
    liste.forEach(function (p, i) { p.rang = i + 1; });
    return liste;
}

app.get('/api/statistiques/pantheon', (req, res) => {
    try {
        res.json({ success: true, atp: pantheonCircuit('ATP'), wta: pantheonCircuit('WTA') });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// ---------- Statistiques : Records ----------
// Uniquement des VRAIS joueurs partout ici (comme Confrontations) - les requetes
// de base ci-dessous ne filtrent jamais par type/circuit, elles renvoient une
// valeur par player_id ; c'est seulement au moment d'agreger (par joueur ATP, par
// joueuse WTA, ou par coach en sommant ses 2 personnages) qu'on filtre par type.
// Un forfait (blessure) n'est jamais un match "joue" pour ces records.

function joueursReelsParId() {
    return new Map(
        db.prepare("SELECT id, user_id, prenom, nom, nationalite, type FROM players WHERE statut = 'valide'").all()
            .map(function (p) { return [p.id, p]; })
    );
}

// Stats d'un match recalculees a partir de son deroule enregistre (evenements) -
// valables pour tous les matchs deja joues. Code IDENTIQUE dans server.js (stats de
// carriere/saison de la fiche joueur, records) et dans matchs.html,
// tournoi-detail.html et adversaire.html (bouton "Stats") : a modifier partout a la
// fois. Cotes A/B = cotes du moteur (jeuxA/jeuxB/serveur), noms lus dans le texte
// ("Service : NOM", "Set N remporte par NOM (a-b)"). Balles de break/set/match :
// annonce "<Libelle> pour NOM" suivie de son issue ("... sauve par ..." = sauvee,
// sinon convertie) ; un point decisif de tie-break compte comme balle de match s'il
// pouvait conclure le match, sinon comme balle de set. Serveur de chaque jeu : evt
// jeu_debut quand il existe (matchs depuis le 2026-09-21), sinon alternance depuis
// le serveur annonce en debut de set. Demande utilisateur 2026-10-03.
function calculerStatsMatch(evenements) {
    const noms = { A: null, B: null };
    const vide = function () {
        return { bb: 0, bbOk: 0, bs: 0, bsOk: 0, bm: 0, bmOk: 0, pi: 0, piOk: 0, svc: 0, svcOk: 0, ret: 0, retOk: 0, tb: 0, tbOk: 0, tbPts: 0, serie: 0, jeux: 0, sets60: 0, kine: 0 };
    };
    const stats = { A: vide(), B: vide() };
    let setsRequis = 2;

    evenements.forEach(function (e) {
        const t = e.texte || '';
        if (e.type === 'set_debut') {
            const m = /Service : (.+)\) ---/.exec(t);
            if (m && (e.serveur === 'A' || e.serveur === 'B') && !noms[e.serveur]) noms[e.serveur] = m[1];
        } else if (e.type === 'set_fin') {
            const m = /remporte par (.+) \(/.exec(t);
            if (m && e.jeuxA !== e.jeuxB) {
                const cote = e.jeuxA > e.jeuxB ? 'A' : 'B';
                if (!noms[cote]) noms[cote] = m[1];
            }
        } else if (e.type === 'match_fin' && typeof e.setsA === 'number') {
            setsRequis = Math.max(2, e.setsA, e.setsB);
        }
    });
    // Cote encore inconnu (meme serveur au debut de chaque set et victoire en sets
    // secs) : n'importe quel autre nom cite dans le deroule.
    if ((noms.A && !noms.B) || (noms.B && !noms.A)) {
        const connu = noms.A || noms.B;
        evenements.forEach(function (e) {
            if (e.type === 'abandon' || e.type === 'kine') return;
            const m = /(?: pour | remporte par )(.+?)(?: \(|$)/.exec(e.texte || '');
            if (m && m[1] !== connu && !(noms.A && noms.B)) {
                if (!noms.A) noms.A = m[1]; else noms.B = m[1];
            }
        });
    }
    if (!noms.A || !noms.B) return null;
    const coteDe = function (nom) { return nom === noms.A ? 'A' : (nom === noms.B ? 'B' : null); };
    const autre = function (c) { return c === 'A' ? 'B' : 'A'; };

    let serveur = null, prec = { A: 0, B: 0 }, setsAvantTB = null, dansTB = false, dernierTB = null;
    let serieCote = null, serieLongueur = 0;
    const gagnerJeu = function (cote) {
        if (cote === serieCote) serieLongueur++; else { serieCote = cote; serieLongueur = 1; }
        if (serieLongueur > stats[cote].serie) stats[cote].serie = serieLongueur;
    };

    for (let i = 0; i < evenements.length; i++) {
        const e = evenements[i];
        const t = e.texte || '';
        if (e.type === 'set_debut') {
            serveur = e.serveur === 'A' || e.serveur === 'B' ? e.serveur : null;
            prec = { A: 0, B: 0 }; dansTB = false;
        } else if (e.type === 'jeu_debut') {
            if (e.serveur === 'A' || e.serveur === 'B') serveur = e.serveur;
        } else if (e.type === 'jeu' && typeof e.jeuxA === 'number') {
            const gagnant = e.jeuxA > prec.A ? 'A' : (e.jeuxB > prec.B ? 'B' : null);
            prec = { A: e.jeuxA, B: e.jeuxB };
            if (gagnant && serveur) {
                stats[serveur].svc++; stats[autre(serveur)].ret++;
                if (gagnant === serveur) stats[serveur].svcOk++; else stats[gagnant].retOk++;
            }
            if (gagnant) gagnerJeu(gagnant);
            if (serveur) serveur = autre(serveur);
        } else if (e.type === 'tie_break_debut') {
            setsAvantTB = { A: e.setsA, B: e.setsB }; dansTB = true; dernierTB = null;
        } else if (e.type === 'tie_break_point') {
            if (typeof e.ptsA === 'number') dernierTB = { A: e.ptsA, B: e.ptsB };
            else { const m = /score : (\d+)-(\d+)/.exec(t); if (m) dernierTB = { A: +m[1], B: +m[2] }; }
        } else if (e.type === 'set_fin') {
            if (dansTB && e.jeuxA !== e.jeuxB) {
                const g = e.jeuxA > e.jeuxB ? 'A' : 'B';
                stats.A.tb++; stats.B.tb++; stats[g].tbOk++;
                if (dernierTB) { stats.A.tbPts += dernierTB.A; stats.B.tbPts += dernierTB.B; }
                gagnerJeu(g);
            }
            if (typeof e.jeuxA === 'number') {
                stats.A.jeux += e.jeuxA; stats.B.jeux += e.jeuxB;
                if (e.jeuxA === 6 && e.jeuxB === 0) stats.A.sets60++;
                if (e.jeuxB === 6 && e.jeuxA === 0) stats.B.sets60++;
            }
            prec = { A: 0, B: 0 }; dansTB = false;
        } else if (e.type === 'kine' || e.type === 'abandon') {
            // Intervention du kine : appel simple, ou blessure qui force l'abandon.
            const mk = /^\S+ (.+) fait appel à John le kiné/.exec(t) || /rien pu faire pour (.+?), (?:il|elle) est oblig/.exec(t);
            const ck = mk && coteDe(mk[1]);
            if (ck) stats[ck].kine++;
        } else if (e.type === 'point_important') {
            const pos = t.lastIndexOf(' pour ');
            if (pos === -1) continue; // ligne d'issue, traitee avec son annonce
            const libelle = t.slice(0, pos);
            const cote = coteDe(t.slice(pos + 6));
            if (!cote) continue;
            const issue = evenements[i + 1] && evenements[i + 1].type === 'point_important' ? (evenements[i + 1].texte || '') : '';
            if (issue === '') continue;
            const convertie = issue.indexOf(' sauve par ') === -1;
            const s = stats[cote];
            stats.A.pi++; stats.B.pi++;
            stats[convertie ? cote : autre(cote)].piOk++;
            if (libelle.indexOf('Balle de break') === 0) { s.bb++; if (convertie) s.bbOk++; }
            if (libelle.indexOf('Balle de set') !== -1) { s.bs++; if (convertie) s.bsOk++; }
            if (libelle.indexOf('Balle de match') !== -1) { s.bm++; if (convertie) s.bmOk++; }
            if (libelle === 'Point decisif') {
                const estBalleMatch = setsAvantTB && setsAvantTB[cote] + 1 >= setsRequis;
                if (estBalleMatch) { s.bm++; if (convertie) s.bmOk++; } else { s.bs++; if (convertie) s.bsOk++; }
            }
        }
    }

    // Set interrompu (abandon) : ses jeux comptent aussi.
    if (prec.A || prec.B) { stats.A.jeux += prec.A; stats.B.jeux += prec.B; }
    return { noms: noms, stats: stats };
}

// Stats de jeu cumulees d'un joueur REEL a partir de ses lignes matchs (deroule
// stocke de SON point de vue : il y est toujours "Toi", l'adversaire "Adversaire").
// Retourne { carriere: {global, dur, terre, herbe}, parSaison: {n: {...}} }.
// Forfaits exclus (aucun point joue). Memoise jusqu'a la prochaine avancee.
function cumulStatsJeuVide() {
    return { matchs: 0, bb: 0, bbOk: 0, bbAdv: 0, bbSauvees: 0, svc: 0, svcOk: 0, ret: 0, retOk: 0, pi: 0, piOk: 0, tb: 0, tbOk: 0, tbPts: 0, tbPtsTotal: 0, sets60: 0 };
}
function ajouterStatsJeu(cumul, moi, adv) {
    cumul.matchs++;
    cumul.bb += moi.bb; cumul.bbOk += moi.bbOk;
    cumul.bbAdv += adv.bb; cumul.bbSauvees += adv.bb - adv.bbOk;
    cumul.svc += moi.svc; cumul.svcOk += moi.svcOk;
    cumul.ret += moi.ret; cumul.retOk += moi.retOk;
    cumul.pi += moi.pi; cumul.piOk += moi.piOk;
    cumul.tb += moi.tb; cumul.tbOk += moi.tbOk;
    cumul.tbPts += moi.tbPts; cumul.tbPtsTotal += moi.tbPts + adv.tbPts;
    cumul.sets60 += moi.sets60;
}
// Une ligne matchs -> stats du joueur (moi) et de son adversaire (adv), ou null.
function statsJeuDepuisLigneMatch(ligne) {
    let evenements;
    try { evenements = JSON.parse(ligne.evenements); } catch (e) { return null; }
    if (!Array.isArray(evenements)) return null;
    const r = calculerStatsMatch(evenements);
    if (!r) return null;
    const cote = r.noms.A === 'Toi' ? 'A' : (r.noms.B === 'Toi' ? 'B' : null);
    if (!cote) return null;
    return { moi: r.stats[cote], adv: r.stats[cote === 'A' ? 'B' : 'A'] };
}
function statsJeuJoueur(playerId) {
    return memoLourd('statsJeu:' + playerId, 600000, function () {
        const carriere = { global: cumulStatsJeuVide(), dur: cumulStatsJeuVide(), terre: cumulStatsJeuVide(), herbe: cumulStatsJeuVide() };
        const parSaison = {};
        db.prepare(`
            SELECT surface, semaine, evenements FROM matchs
            WHERE player_id = ? AND evenements IS NOT NULL AND score NOT LIKE 'Forfait%'
        `).all(playerId).forEach(function (ligne) {
            const r = statsJeuDepuisLigneMatch(ligne);
            if (!r) return;
            const saison = phaseAffichee(ligne.semaine).numeroSaison;
            if (!parSaison[saison]) parSaison[saison] = { global: cumulStatsJeuVide(), dur: cumulStatsJeuVide(), terre: cumulStatsJeuVide(), herbe: cumulStatsJeuVide() };
            [carriere, parSaison[saison]].forEach(function (bloc) {
                ajouterStatsJeu(bloc.global, r.moi, r.adv);
                if (bloc[ligne.surface]) ajouterStatsJeu(bloc[ligne.surface], r.moi, r.adv);
            });
        });
        return { carriere: carriere, parSaison: parSaison };
    });
}

// Records tires du deroule des matchs (onglet Records de statistiques.html, 2026-10-03) :
// taux de conversion des balles de break (minimum MIN_BALLES_BREAK_RATIO balles),
// tie-breaks gagnes, plus long match (en jeux), sets gagnes 6-0. Tous les vrais
// joueurs (une ligne matchs par joueur et par match), memoise par surface.
const MIN_BALLES_BREAK_RATIO = 20;
function donneesRecordsJeu(surfaceValide) {
    return memoLourd('recordsJeu:' + (surfaceValide || 'global'), 600000, function () {
        const { clause, params } = clauseEtParamSurface('m.surface', surfaceValide, []);
        const parJoueur = new Map();
        db.prepare(`
            SELECT m.id, m.player_id, m.evenements, t.nom AS tournoi_nom FROM matchs m
            LEFT JOIN tournois t ON t.id = m.tournoi_id
            WHERE m.evenements IS NOT NULL AND m.score NOT LIKE 'Forfait%'${clause}
        `).all(...params).forEach(function (ligne) {
            const r = statsJeuDepuisLigneMatch(ligne);
            if (!r) return;
            if (!parJoueur.has(ligne.player_id)) parJoueur.set(ligne.player_id, { bb: 0, bbOk: 0, tbOk: 0, sets60: 0, maxJeux: 0, maxJeuxTournoi: null, maxJeuxMatchId: null });
            const c = parJoueur.get(ligne.player_id);
            c.bb += r.moi.bb; c.bbOk += r.moi.bbOk; c.tbOk += r.moi.tbOk; c.sets60 += r.moi.sets60;
            const jeux = r.moi.jeux + r.adv.jeux;
            if (jeux > c.maxJeux) { c.maxJeux = jeux; c.maxJeuxTournoi = ligne.tournoi_nom || 'Coupe Davis / BJK Cup'; c.maxJeuxMatchId = ligne.id; }
        });
        const conversion = [], tiebreaks = [], plusLongMatch = [], sets60 = [];
        // adversaire du plus long match (tableau du tournoi ; aucun pour la Coupe Davis) - 2026-12-20
        const adversaireDuMatch = db.prepare(`
            SELECT CASE WHEN tj1.player_id = ? THEN tj2.nom ELSE tj1.nom END AS nom,
                   CASE WHEN tj1.player_id = ? THEN tj2.nationalite ELSE tj1.nationalite END AS nationalite
            FROM tournoi_matchs tm
            LEFT JOIN tournoi_joueurs tj1 ON tj1.id = tm.joueur1_id
            LEFT JOIN tournoi_joueurs tj2 ON tj2.id = tm.joueur2_id
            WHERE tm.match_id = ? OR tm.match_id_j2 = ?
            LIMIT 1
        `);
        parJoueur.forEach(function (c, playerId) {
            if (c.bb >= MIN_BALLES_BREAK_RATIO) conversion.push({ playerId: playerId, valeur: c.bbOk / c.bb, victoires: c.bbOk, total: c.bb });
            tiebreaks.push({ playerId: playerId, valeur: c.tbOk });
            const adv = c.maxJeuxMatchId ? adversaireDuMatch.get(playerId, playerId, c.maxJeuxMatchId, c.maxJeuxMatchId) : null;
            plusLongMatch.push({ playerId: playerId, valeur: c.maxJeux, tournoiNom: c.maxJeuxTournoi,
                adversaireNom: adv && adv.nom ? adv.nom : null, adversaireDrapeau: adv && adv.nationalite ? drapeau(adv.nationalite) : null });
            sets60.push({ playerId: playerId, valeur: c.sets60 });
        });
        return { conversion: conversion, tiebreaks: tiebreaks, plusLongMatch: plusLongMatch, sets60: sets60 };
    });
}

function clauseEtParamSurface(colonne, surfaceValide, paramsBase) {
    if (!surfaceValide) return { clause: '', params: paramsBase };
    return { clause: ' AND ' + colonne + ' = ?', params: paramsBase.concat([surfaceValide]) };
}

function donneesTrophees(surfaceValide) {
    const { clause, params } = clauseEtParamSurface('t.surface', surfaceValide, []);
    return db.prepare(`
        SELECT tj.player_id AS playerId, COUNT(*) AS valeur
        FROM tournoi_joueurs tj
        JOIN tournois t ON t.id = tj.tournoi_id
        WHERE tj.est_reel = 1 AND tj.tour_elimine = 'Vainqueur'${clause}
        GROUP BY tj.player_id
    `).all(...params);
}

function donneesVictoires(surfaceValide) {
    const { clause, params } = clauseEtParamSurface('surface', surfaceValide, []);
    return db.prepare(`
        SELECT player_id AS playerId, COUNT(*) AS valeur
        FROM matchs
        WHERE vainqueur = 'joueur' AND score NOT LIKE 'Forfait%'${clause}
        GROUP BY player_id
    `).all(...params);
}

function donneesTotalMatchs(surfaceValide) {
    const { clause, params } = clauseEtParamSurface('surface', surfaceValide, []);
    return db.prepare(`
        SELECT player_id AS playerId, COUNT(*) AS valeur
        FROM matchs
        WHERE score NOT LIKE 'Forfait%'${clause}
        GROUP BY player_id
    `).all(...params);
}

const MIN_MATCHS_RATIO = 5;

function donneesRatioVictoire(surfaceValide) {
    const victoires = new Map(donneesVictoires(surfaceValide).map(function (r) { return [r.playerId, r.valeur]; }));
    const totaux = donneesTotalMatchs(surfaceValide);
    return totaux
        .filter(function (r) { return r.valeur >= MIN_MATCHS_RATIO; })
        .map(function (r) { return { playerId: r.playerId, valeur: (victoires.get(r.playerId) || 0) / r.valeur, victoires: victoires.get(r.playerId) || 0, total: r.valeur }; });
}

function donneesStreakVictoires(surfaceValide) {
    const { clause, params } = clauseEtParamSurface('surface', surfaceValide, []);
    const rows = db.prepare(`
        SELECT player_id AS playerId, semaine, vainqueur
        FROM matchs
        WHERE score NOT LIKE 'Forfait%'${clause}
        ORDER BY player_id, semaine ASC, id ASC
    `).all(...params);

    const parJoueur = new Map();
    rows.forEach(function (r) {
        if (!parJoueur.has(r.playerId)) parJoueur.set(r.playerId, []);
        parJoueur.get(r.playerId).push(r.vainqueur === 'joueur');
    });

    const resultats = [];
    parJoueur.forEach(function (victoiresOrdonnees, playerId) {
        let courant = 0, meilleur = 0;
        victoiresOrdonnees.forEach(function (v) {
            courant = v ? courant + 1 : 0;
            if (courant > meilleur) meilleur = courant;
        });
        resultats.push({ playerId, valeur: meilleur });
    });
    return resultats;
}

function donneesNum1Total() {
    const rows = db.prepare(`
        SELECT cle, COUNT(*) AS valeur FROM classement_historique WHERE rang = 1 AND cle LIKE 'joueur:%' GROUP BY cle
    `).all();
    return rows.map(function (r) { return { playerId: Number(r.cle.split(':')[1]), valeur: r.valeur }; });
}

function donneesNum1Consecutif() {
    const rows = db.prepare(`
        SELECT cle, semaine, rang FROM classement_historique WHERE cle LIKE 'joueur:%' ORDER BY cle, semaine ASC
    `).all();
    const parCle = new Map();
    rows.forEach(function (r) {
        if (!parCle.has(r.cle)) parCle.set(r.cle, []);
        parCle.get(r.cle).push(r);
    });
    const resultats = [];
    parCle.forEach(function (liste, cle) {
        let courant = 0, meilleur = 0, semainePrecedente = null;
        liste.forEach(function (r) {
            if (r.rang === 1 && semainePrecedente !== null && r.semaine === semainePrecedente + 1) courant++;
            else if (r.rang === 1) courant = 1;
            else courant = 0;
            if (courant > meilleur) meilleur = courant;
            semainePrecedente = r.semaine;
        });
        resultats.push({ playerId: Number(cle.split(':')[1]), valeur: meilleur });
    });
    return resultats;
}

function donneesPointsRace() {
    const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    const semaineActuelle = etat.semaine_actuelle;
    const positionSaisonBrute = ((semaineActuelle - 1) % LONGUEUR_SAISON) + 1;
    const debutSaison = semaineActuelle - positionSaisonBrute + 2;
    const resultats = [];
    ['ATP', 'WTA'].forEach(function (circuit) {
        calculerClassementGlobal(circuit, debutSaison, semaineActuelle)
            .filter(function (c) { return c.playerId !== null; })
            .forEach(function (c) { resultats.push({ playerId: c.playerId, valeur: c.points }); });
    });
    return resultats;
}

function donneesBreakSauveesMatch(surfaceValide) {
    const { clause, params } = clauseEtParamSurface('surface', surfaceValide, []);
    return db.prepare(`
        SELECT player_id AS playerId, MAX(balles_break_sauvees) AS valeur
        FROM matchs
        WHERE score NOT LIKE 'Forfait%'${clause}
        GROUP BY player_id
    `).all(...params);
}

function donneesBreakSauveesTournoi(surfaceValide) {
    const { clause, params } = clauseEtParamSurface('m.surface', surfaceValide, []);
    const rows = db.prepare(`
        SELECT m.player_id AS playerId, m.tournoi_id AS tournoiId, t.nom AS tournoiNom, SUM(m.balles_break_sauvees) AS total
        FROM matchs m
        JOIN tournoi_joueurs tj ON tj.tournoi_id = m.tournoi_id AND tj.player_id = m.player_id AND tj.est_reel = 1
        JOIN tournois t ON t.id = m.tournoi_id
        WHERE tj.tour_elimine = 'Vainqueur' AND m.score NOT LIKE 'Forfait%'${clause}
        GROUP BY m.player_id, m.tournoi_id
    `).all(...params);

    const meilleurParJoueur = new Map();
    rows.forEach(function (r) {
        const actuel = meilleurParJoueur.get(r.playerId);
        if (!actuel || r.total > actuel.valeur) meilleurParJoueur.set(r.playerId, { valeur: r.total, tournoiId: r.tournoiId, tournoiNom: r.tournoiNom });
    });
    return Array.from(meilleurParJoueur.entries()).map(function ([playerId, v]) { return { playerId, valeur: v.valeur, tournoiId: v.tournoiId, tournoiNom: v.tournoiNom }; });
}

function donneesRivalite(surfaceValide) {
    const { clause, params } = clauseEtParamSurface('t.surface', surfaceValide, []);
    const rows = db.prepare(`
        SELECT j1.player_id AS p1, j2.player_id AS p2, j1.id AS j1_id, j2.id AS j2_id, tm.vainqueur_id
        FROM tournoi_matchs tm
        JOIN tournoi_joueurs j1 ON j1.id = tm.joueur1_id
        JOIN tournoi_joueurs j2 ON j2.id = tm.joueur2_id
        JOIN tournois t ON t.id = tm.tournoi_id
        WHERE j1.est_reel = 1 AND j2.est_reel = 1 AND tm.vainqueur_id IS NOT NULL${clause}
    `).all(...params);

    const parPaire = new Map();
    rows.forEach(function (r) {
        const vainqueurPlayerId = r.vainqueur_id === r.j1_id ? r.p1 : r.p2;
        const a = Math.min(r.p1, r.p2), b = Math.max(r.p1, r.p2);
        const cle = a + '-' + b;
        if (!parPaire.has(cle)) parPaire.set(cle, { a, b, victoiresA: 0, victoiresB: 0 });
        const entree = parPaire.get(cle);
        if (vainqueurPlayerId === a) entree.victoiresA++; else entree.victoiresB++;
    });
    return Array.from(parPaire.values());
}

// Formate le detenteur d'un record cote joueur (fiche adversaire.html?type=reel).
function detenteurJoueur(joueursById, playerId) {
    const j = joueursById.get(playerId);
    if (!j) return null;
    return { id: j.id, prenom: j.prenom, nom: j.nom, drapeau: drapeau(j.nationalite), type: j.type };
}

// Classement complet d'un record + detenteur (1er) + nombre d'ex aequo du 1er
// (onglet Records de statistiques.html : "+ N autres" et bouton "Voir +", demande
// utilisateur 2026-10-02). liste = entrees deja triees par valeur decroissante ;
// cleValeur = champ compare pour les ex aequo. Classement plafonne a
// TAILLE_CLASSEMENT_RECORD lignes (rang "olympique" : 1, 1, 3...).
const TAILLE_CLASSEMENT_RECORD = 50;
function resultatRecord(liste, cleValeur) {
    if (liste.length === 0) return null;
    const valeurRecord = liste[0][cleValeur];
    let rang = 0;
    const classement = liste.slice(0, TAILLE_CLASSEMENT_RECORD).map(function (e, i) {
        if (i === 0 || e[cleValeur] !== liste[i - 1][cleValeur]) rang = i + 1;
        return Object.assign({ rang: rang }, e);
    });
    const exAequo = liste.filter(function (e) { return e[cleValeur] === valeurRecord; }).length - 1;
    return Object.assign({}, liste[0], { exAequo: exAequo, classement: classement });
}

// Tri decroissant stable (a valeur egale, l'ordre d'arrivee est conserve - le
// detenteur affiche reste donc le meme qu'avant l'ajout du classement).
function trierDecroissant(liste, cleValeur) {
    return liste
        .map(function (e, i) { return { e: e, i: i }; })
        .sort(function (x, y) { return (y.e[cleValeur] - x.e[cleValeur]) || (x.i - y.i); })
        .map(function (x) { return x.e; });
}

// Record d'un circuit donne pour une serie de donnees {playerId, valeur} - une
// seule ligne par joueur au classement (sa meilleure), certaines series en ayant
// plusieurs (ex. balles de break sauvees : une ligne par match).
function meilleurJoueurCircuit(donnees, joueursById, type) {
    const parJoueur = new Map();
    donnees.forEach(function (d) {
        const j = joueursById.get(d.playerId);
        // Valeur nulle = pas un record (ex. 0 semaine n°1 pour tout le monde, qui
        // affichait "+ 103 autres a egalite") - meme regle que meilleurCoach.
        if (!j || j.type !== type || !(d.valeur > 0)) return;
        const actuel = parJoueur.get(d.playerId);
        if (!actuel || d.valeur > actuel.valeur) parJoueur.set(d.playerId, d);
    });
    const liste = trierDecroissant(Array.from(parJoueur.values()), 'valeur').map(function (d) {
        return { valeur: d.valeur, joueur: detenteurJoueur(joueursById, d.playerId), extra: d };
    });
    return resultatRecord(liste, 'valeur');
}

// Meme principe cote coach : somme (ou max) des valeurs de ses 2 joueurs.
function meilleurCoach(donnees, joueursById, mode) {
    const parCoach = new Map();
    donnees.forEach(function (d) {
        const j = joueursById.get(d.playerId);
        if (!j) return;
        if (mode === 'max') {
            const actuel = parCoach.get(j.user_id);
            if (!actuel || d.valeur > actuel.valeur) parCoach.set(j.user_id, d);
        } else {
            const actuel = parCoach.get(j.user_id) || 0;
            parCoach.set(j.user_id, actuel + d.valeur);
        }
    });
    const entrees = [];
    parCoach.forEach(function (valeurOuObjet, userId) {
        const valeur = mode === 'max' ? valeurOuObjet.valeur : valeurOuObjet;
        if (valeur <= 0) return;
        entrees.push({ valeur: valeur, coach: { userId: userId, pseudo: nomCoach(userId) }, extra: mode === 'max' ? valeurOuObjet : null });
    });
    return resultatRecord(trierDecroissant(entrees, 'valeur'), 'valeur');
}

function meilleureRivaliteCircuit(paires, joueursById, type) {
    const entrees = [];
    paires.forEach(function (p) {
        const ja = joueursById.get(p.a), jb = joueursById.get(p.b);
        if (!ja || !jb || ja.type !== type || jb.type !== type) return;
        entrees.push({ nbMatchs: p.victoiresA + p.victoiresB, joueur1: detenteurJoueur(joueursById, p.a), joueur2: detenteurJoueur(joueursById, p.b), victoires1: p.victoiresA, victoires2: p.victoiresB });
    });
    return resultatRecord(trierDecroissant(entrees, 'nbMatchs'), 'nbMatchs');
}

function meilleureRivaliteCoachs(paires, joueursById) {
    const parPaireCoach = new Map();
    paires.forEach(function (p) {
        const ja = joueursById.get(p.a), jb = joueursById.get(p.b);
        if (!ja || !jb || ja.user_id === jb.user_id) return;
        const uA = Math.min(ja.user_id, jb.user_id), uB = Math.max(ja.user_id, jb.user_id);
        const cle = uA + '-' + uB;
        parPaireCoach.set(cle, (parPaireCoach.get(cle) || 0) + p.victoiresA + p.victoiresB);
    });
    const entrees = [];
    parPaireCoach.forEach(function (valeur, cle) {
        if (valeur <= 0) return;
        const [uA, uB] = cle.split('-').map(Number);
        entrees.push({ nbMatchs: valeur, coach1: { userId: uA, pseudo: nomCoach(uA) }, coach2: { userId: uB, pseudo: nomCoach(uB) } });
    });
    return resultatRecord(trierDecroissant(entrees, 'nbMatchs'), 'nbMatchs');
}

// Records suivis pour l'accueil (« record battu ») : uniquement ceux dont le
// detenteur change rarement et pour une vraie raison (pas les ratios, qui bougent
// a chaque match). Toutes surfaces confondues.
const RECORDS_SUIVIS = {
    trophees: 'Record de trophées', victoires: 'Record de victoires', victoiresConsecutives: 'Record de victoires à la suite',
    breakSauveesMatch: 'Balles de break sauvées en un match', tiebreaksGagnes: 'Record de tie-breaks gagnés',
    plusLongMatch: 'Plus long match (en jeux)', sets60: 'Record de sets gagnés 6-0',
    dureeNum1: 'Record de semaines au n°1', dureeNum1Consecutive: 'Record de semaines consécutives au n°1'
};
function detenteursRecordsSuivis() {
    const joueursById = joueursReelsParId();
    const jeu = donneesRecordsJeu(null);
    const donnees = {
        trophees: donneesTrophees(null), victoires: donneesVictoires(null), victoiresConsecutives: donneesStreakVictoires(null),
        breakSauveesMatch: donneesBreakSauveesMatch(null), tiebreaksGagnes: jeu.tiebreaks, plusLongMatch: jeu.plusLongMatch,
        sets60: jeu.sets60, dureeNum1: donneesNum1Total(), dureeNum1Consecutive: donneesNum1Consecutif()
    };
    const res = { ATP: {}, WTA: {} };
    for (const circuit of ['ATP', 'WTA']) {
        for (const cle of Object.keys(RECORDS_SUIVIS)) {
            const r = meilleurJoueurCircuit(donnees[cle], joueursById, circuit === 'ATP' ? 'joueur' : 'joueuse');
            res[circuit][cle] = r && r.joueur ? { playerId: r.joueur.id, valeur: r.valeur, exAequo: r.exAequo || 0, userId: (joueursById.get(r.joueur.id) || {}).user_id } : null;
        }
    }
    return res;
}
// Compare aux detenteurs connus et note chaque record qui change de main. Premier
// passage : simple photo de depart, sans evenement (sinon tout serait « battu »).
function suivreRecords() {
    const actuels = detenteursRecordsSuivis();
    const semaine = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
    const lire = db.prepare('SELECT * FROM records_suivi WHERE circuit = ? AND cle = ?');
    const ecrire = db.prepare('INSERT INTO records_suivi (circuit, cle, player_id, valeur) VALUES (?, ?, ?, ?) ON CONFLICT(circuit, cle) DO UPDATE SET player_id = excluded.player_id, valeur = excluded.valeur');
    const noter = db.prepare('INSERT INTO records_evenements (circuit, cle, player_id, valeur, ancien_player_id, ancienne_valeur, semaine) VALUES (?, ?, ?, ?, ?, ?, ?)');
    db.transaction(function () {
        for (const circuit of ['ATP', 'WTA']) {
            const premier = !db.prepare('SELECT 1 FROM records_suivi WHERE circuit = ?').get(circuit);
            for (const cle of Object.keys(RECORDS_SUIVIS)) {
                const r = actuels[circuit][cle];
                if (!r || r.exAequo) continue; // egalite : pas de detenteur unique, on attend
                const avant = lire.get(circuit, cle);
                if (!premier && avant && avant.player_id !== r.playerId && r.valeur > avant.valeur) {
                    noter.run(circuit, cle, r.playerId, r.valeur, avant.player_id, avant.valeur, semaine);
                }
                if (premier || !avant || avant.player_id !== r.playerId || avant.valeur !== r.valeur) ecrire.run(circuit, cle, r.playerId, r.valeur);
            }
        }
    })();
}

// Derniers records battus (et detenteurs actuels, pour l'accueil s'il n'y en a pas encore).
app.get('/api/bot/records', routeBot(function (req) {
    const joueurs = joueursReelsParId();
    const qui = function (playerId) {
        const j = joueurs.get(playerId);
        return j ? { id: 'joueur:' + playerId, nom: j.prenom + ' ' + j.nom, drapeau: drapeau(j.nationalite), coach: nomCoach(j.user_id) } : null;
    };
    const battus = db.prepare('SELECT * FROM records_evenements ORDER BY id DESC LIMIT ?').all(entierBot(req.query.limite, 5, 1, 50))
        .map(function (e) {
            return { circuit: e.circuit, record: RECORDS_SUIVIS[e.cle] || e.cle, valeur: e.valeur, joueur: qui(e.player_id),
                ancien: e.ancien_player_id ? Object.assign(qui(e.ancien_player_id) || {}, { valeur: e.ancienne_valeur }) : null,
                saison: phaseAffichee(e.semaine).numeroSaison, semaine: positionSemaineAffichee(e.semaine), date: e.date };
        }).filter(function (e) { return e.joueur; });
    const detenteurs = db.prepare('SELECT * FROM records_suivi ORDER BY circuit, cle').all()
        .map(function (r) { return { circuit: r.circuit, record: RECORDS_SUIVIS[r.cle] || r.cle, cle: r.cle, valeur: r.valeur, joueur: qui(r.player_id) }; })
        .filter(function (r) { return r.joueur && RECORDS_SUIVIS[r.cle]; });
    return { battus, detenteurs };
}));

app.get('/api/statistiques/records', (req, res) => {
    try {
        const vue = ['ATP', 'WTA', 'coachs'].includes(req.query.vue) ? req.query.vue : 'ATP';
        const surfaceValide = ['dur', 'terre', 'herbe'].includes(req.query.surface) ? req.query.surface : null;
        const joueursById = joueursReelsParId();
        const type = vue === 'WTA' ? 'joueuse' : 'joueur';

        const rivalite = donneesRivalite(surfaceValide);
        const trophees = donneesTrophees(surfaceValide);
        const victoires = donneesVictoires(surfaceValide);
        const streak = donneesStreakVictoires(surfaceValide);
        const totalMatchs = donneesTotalMatchs(surfaceValide);
        const ratio = donneesRatioVictoire(surfaceValide);
        const breakMatch = donneesBreakSauveesMatch(surfaceValide);
        const breakTournoi = donneesBreakSauveesTournoi(surfaceValide);
        const recordsJeu = donneesRecordsJeu(surfaceValide);

        let resultats;
        if (vue === 'coachs') {
            resultats = {
                rivalite: meilleureRivaliteCoachs(rivalite, joueursById),
                trophees: meilleurCoach(trophees, joueursById, 'somme'),
                victoires: meilleurCoach(victoires, joueursById, 'somme'),
                victoiresConsecutives: meilleurCoach(streak, joueursById, 'max'),
                totalMatchs: meilleurCoach(totalMatchs, joueursById, 'somme'),
                ratioVictoire: meilleurCoach(ratio, joueursById, 'max'),
                breakSauveesMatch: meilleurCoach(breakMatch, joueursById, 'max'),
                breakSauveesTournoi: meilleurCoach(breakTournoi, joueursById, 'max'),
                conversionBreak: meilleurCoach(recordsJeu.conversion, joueursById, 'max'),
                tiebreaksGagnes: meilleurCoach(recordsJeu.tiebreaks, joueursById, 'somme'),
                plusLongMatch: meilleurCoach(recordsJeu.plusLongMatch, joueursById, 'max'),
                sets60: meilleurCoach(recordsJeu.sets60, joueursById, 'somme')
            };
            if (!surfaceValide) {
                resultats.dureeNum1 = meilleurCoach(donneesNum1Total(), joueursById, 'somme');
                resultats.dureeNum1Consecutive = meilleurCoach(donneesNum1Consecutif(), joueursById, 'max');
                resultats.pointsRace = meilleurCoach(donneesPointsRace(), joueursById, 'somme');
            }
        } else {
            resultats = {
                rivalite: meilleureRivaliteCircuit(rivalite, joueursById, type),
                trophees: meilleurJoueurCircuit(trophees, joueursById, type),
                victoires: meilleurJoueurCircuit(victoires, joueursById, type),
                victoiresConsecutives: meilleurJoueurCircuit(streak, joueursById, type),
                totalMatchs: meilleurJoueurCircuit(totalMatchs, joueursById, type),
                ratioVictoire: meilleurJoueurCircuit(ratio, joueursById, type),
                breakSauveesMatch: meilleurJoueurCircuit(breakMatch, joueursById, type),
                breakSauveesTournoi: meilleurJoueurCircuit(breakTournoi, joueursById, type),
                conversionBreak: meilleurJoueurCircuit(recordsJeu.conversion, joueursById, type),
                tiebreaksGagnes: meilleurJoueurCircuit(recordsJeu.tiebreaks, joueursById, type),
                plusLongMatch: meilleurJoueurCircuit(recordsJeu.plusLongMatch, joueursById, type),
                sets60: meilleurJoueurCircuit(recordsJeu.sets60, joueursById, type)
            };
            if (!surfaceValide) {
                resultats.dureeNum1 = meilleurJoueurCircuit(donneesNum1Total(), joueursById, type);
                resultats.dureeNum1Consecutive = meilleurJoueurCircuit(donneesNum1Consecutif(), joueursById, type);
                resultats.pointsRace = meilleurJoueurCircuit(donneesPointsRace(), joueursById, type);
            }
        }

        // Pour surligner ses propres joueurs (ou soi-meme, vue Coachs) dans les
        // classements "Voir +". Route publique (pas de req.userId pose par le
        // middleware) : session lue ici si le visiteur est connecte, sinon rien.
        let monUserId = null;
        const token = req.cookies.session_token;
        if (token) {
            const session = db.prepare('SELECT user_id, date_expiration FROM sessions WHERE token = ?').get(token);
            if (session && new Date(session.date_expiration) > new Date()) monUserId = session.user_id;
        }
        const mesJoueurs = monUserId ? db.prepare('SELECT id FROM players WHERE user_id = ?').all(monUserId).map(function (p) { return p.id; }) : [];
        res.json({ success: true, resultats, mesJoueurs, monUserId });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// ---------- Presse ----------

// Enrichit une ligne brute articles_presse (+ jointures tournoi/joueur) avec les
// libelles/liens prets a afficher - partage entre la liste et le detail.
function formaterArticle(a) {
    return {
        id: a.id,
        titre: a.titre,
        contenu: a.contenu,
        imagePath: a.image_path,
        dateCreation: a.date_creation,
        auteur: nomCoach(a.user_id),
        auteurUserId: a.user_id,
        lienTournoi: a.lien_tournoi_id ? {
            id: a.lien_tournoi_id, nom: a.tournoi_nom, calendrierId: a.tournoi_calendrier_id, semaine: a.tournoi_semaine
        } : null,
        lienJoueur: a.lien_player_id ? {
            id: a.lien_player_id, prenom: a.joueur_prenom, nom: a.joueur_nom, type: a.joueur_type, drapeau: drapeau(a.joueur_nationalite)
        } : null
    };
}

const SELECT_ARTICLE = `
    SELECT ap.*, t.nom AS tournoi_nom, t.calendrier_id AS tournoi_calendrier_id, t.semaine AS tournoi_semaine,
           p.prenom AS joueur_prenom, p.nom AS joueur_nom, p.type AS joueur_type, p.nationalite AS joueur_nationalite
    FROM articles_presse ap
    LEFT JOIN tournois t ON t.id = ap.lien_tournoi_id
    LEFT JOIN players p ON p.id = ap.lien_player_id
`;

// Options pour le formulaire de creation d'article (lien optionnel vers un
// tournoi termine ou un joueur reel valide) - limite a 100 tournois (les plus
// recents) pour garder un menu deroulant raisonnable meme apres plusieurs saisons.
app.get('/api/presse/options-liens', (req, res) => {
    try {
        const joueurs = db.prepare("SELECT id, prenom, nom, type FROM players WHERE statut = 'valide' ORDER BY prenom").all();
        const tournois = db.prepare("SELECT id, nom, semaine, circuit FROM tournois WHERE statut = 'termine' ORDER BY semaine DESC LIMIT 100").all();
        tournois.forEach(function (t) { t.positionSemaine = positionSemaineAffichee(t.semaine); });
        res.json({ success: true, joueurs, tournois });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/presse', (req, res) => {
    try {
        const articles = db.prepare(SELECT_ARTICLE + ' ORDER BY ap.id DESC').all();
        res.json({ success: true, articles: articles.map(formaterArticle) });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/presse/:id', (req, res) => {
    try {
        const article = db.prepare(SELECT_ARTICLE + ' WHERE ap.id = ?').get(req.params.id);
        if (!article) {
            return res.status(404).json({ error: 'Article introuvable.' });
        }
        res.json({ success: true, article: formaterArticle(article) });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/presse', function (req, res) {
    uploadPresse.single('image')(req, res, function (erreurUpload) {
        if (erreurUpload) {
            return res.status(400).json({ error: erreurUpload.code === 'LIMIT_FILE_SIZE' ? 'Image trop volumineuse (5 Mo maximum).' : erreurUpload.message });
        }

        try {
            const userId = req.userId;
            const { titre, contenu, lienTournoiId, lienPlayerId } = req.body;

            const user = db.prepare('SELECT est_redacteur FROM users WHERE id = ?').get(userId);
            if (!user || !user.est_redacteur) {
                if (req.file) fs.unlink(req.file.path, function () {});
                return res.status(403).json({ error: 'Seuls les rédacteurs autorisés par l\'administrateur peuvent publier un article.' });
            }
            if (!titre || !titre.trim() || !contenu || !contenu.trim()) {
                if (req.file) fs.unlink(req.file.path, function () {});
                return res.status(400).json({ error: 'Titre et contenu sont obligatoires.' });
            }
            if (lienTournoiId && lienPlayerId) {
                if (req.file) fs.unlink(req.file.path, function () {});
                return res.status(400).json({ error: 'Un article ne peut être lié qu\'à un seul élément (tournoi OU joueur).' });
            }

            const imagePath = req.file ? '/uploads/presse/' + req.file.filename : null;

            const insertion = db.prepare(`
                INSERT INTO articles_presse (user_id, titre, contenu, image_path, lien_tournoi_id, lien_player_id, date_creation)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(userId, titre.trim(), contenu.trim(), imagePath, lienTournoiId || null, lienPlayerId || null, new Date().toISOString());

            res.json({ success: true, articleId: insertion.lastInsertRowid });
        } catch (err) {
            console.error(err);
            res.status(500).json({ error: 'ERREUR : ' + err.message });
        }
    });
});

// Modification d'un article existant - meme regle d'autorisation que la
// suppression (auteur ou admin). Le champ `supprimerImage` ('true') retire la
// photo sans en mettre une nouvelle ; sinon, un nouveau fichier envoye remplace
// l'ancien (ancien fichier supprime) ; sinon la photo actuelle est conservee.
app.put('/api/presse/:id', function (req, res) {
    uploadPresse.single('image')(req, res, function (erreurUpload) {
        if (erreurUpload) {
            return res.status(400).json({ error: erreurUpload.code === 'LIMIT_FILE_SIZE' ? 'Image trop volumineuse (5 Mo maximum).' : erreurUpload.message });
        }

        try {
            const { titre, contenu, lienTournoiId, lienPlayerId, supprimerImage } = req.body;

            const article = db.prepare('SELECT * FROM articles_presse WHERE id = ?').get(req.params.id);
            if (!article) {
                if (req.file) fs.unlink(req.file.path, function () {});
                return res.status(404).json({ error: 'Article introuvable.' });
            }
            if (Number(article.user_id) !== Number(req.userId) && !estAdmin(req.userId)) {
                if (req.file) fs.unlink(req.file.path, function () {});
                return res.status(403).json({ error: 'Tu ne peux modifier que tes propres articles.' });
            }
            if (!titre || !titre.trim() || !contenu || !contenu.trim()) {
                if (req.file) fs.unlink(req.file.path, function () {});
                return res.status(400).json({ error: 'Titre et contenu sont obligatoires.' });
            }
            if (lienTournoiId && lienPlayerId) {
                if (req.file) fs.unlink(req.file.path, function () {});
                return res.status(400).json({ error: 'Un article ne peut être lié qu\'à un seul élément (tournoi OU joueur).' });
            }

            let imagePath = article.image_path;
            if (req.file) {
                if (article.image_path) fs.unlink(path.join(__dirname, article.image_path), function () {});
                imagePath = '/uploads/presse/' + req.file.filename;
            } else if (supprimerImage === 'true') {
                if (article.image_path) fs.unlink(path.join(__dirname, article.image_path), function () {});
                imagePath = null;
            }

            db.prepare(`
                UPDATE articles_presse SET titre = ?, contenu = ?, image_path = ?, lien_tournoi_id = ?, lien_player_id = ?
                WHERE id = ?
            `).run(titre.trim(), contenu.trim(), imagePath, lienTournoiId || null, lienPlayerId || null, req.params.id);

            res.json({ success: true });
        } catch (err) {
            console.error(err);
            res.status(500).json({ error: 'ERREUR : ' + err.message });
        }
    });
});

app.delete('/api/presse/:id', (req, res) => {
    try {
        const article = db.prepare('SELECT * FROM articles_presse WHERE id = ?').get(req.params.id);
        if (!article) {
            return res.status(404).json({ error: 'Article introuvable.' });
        }
        if (Number(article.user_id) !== Number(req.userId) && !estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Tu ne peux supprimer que tes propres articles.' });
        }

        if (article.image_path) {
            fs.unlink(path.join(__dirname, article.image_path), function () {});
        }
        db.prepare('DELETE FROM articles_presse WHERE id = ?').run(req.params.id);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Annonce unique de l'administrateur (pas une liste, une seule ligne toujours
// ecrasee) - affichee en bas de la page Presse pour tous les coachs.
app.get('/api/annonce', (req, res) => {
    try {
        const annonce = db.prepare('SELECT contenu, date_modification FROM annonce_admin WHERE id = 1').get();
        res.json({ success: true, contenu: annonce.contenu, dateModification: annonce.date_modification });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/annonce', (req, res) => {
    try {
        const { contenu } = req.body;
        if (!estAdmin(req.userId)) {
            return res.status(403).json({ error: 'Acces reserve a l administrateur.' });
        }

        db.prepare('UPDATE annonce_admin SET contenu = ?, date_modification = ? WHERE id = 1').run((contenu || '').trim(), new Date().toISOString());
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// ---------- Coupe Davis / Billie Jean King Cup (ex-Fed Cup) ----------
// Ancien format (2026-07-28) : 16 nations par circuit, tableau a elimination
// directe (1er tour/Quarts/Demies/Finale), chaque manche = 5 rencontres (2
// simples/1 double/2 simples retour). Capitaine designe une fois par saison
// (candidature Pre-saison+S0, vote S1), puis pour CHAQUE manche : surface (S-3),
// composition/ordre (S-2), styles (S-1), matchs (S0) - cf. memoire
// project_discord_et_pistes_futures pour l'historique complet de la conception.
//
// Groupe mondial + promotion/relegation (2026-08-12, demande explicite) : le
// tableau de 16 n'est plus retire integralement chaque saison. Les 8 vainqueurs
// du 1er tour sont maintenus AUTOMATIQUEMENT dans le Groupe mondial l'annee
// suivante (quel que soit leur parcours ensuite en quarts/demies/finale, qui ne
// determinent que le vainqueur sportif de la saison). Les 8 perdants du 1er tour
// jouent en meme temps que les demies (S37) un barrage de maintien contre les 8
// meilleures nations HORS Groupe mondial (classement Live du moment) ; les 8
// vainqueurs de ce barrage completent le Groupe mondial a 16 la saison suivante.
// Cf. memoire project_coupe_groupe_mondial.

const MANCHES_COUPE = ['1er_tour', 'quarts', 'demies', 'finale'];
const LABELS_MANCHE = { '1er_tour': '1er tour', quarts: 'Quarts de finale', demies: 'Demi-finales', finale: 'Finale', barrage: 'Barrage de maintien' };

// Libelle d'une rencontre (numero 1-5) - partage entre l'ecriture des lignes matchs
// (simulerMancheCoupe) et leur relecture sur la page Matchs (matchs.numero_tour).
// Format 2 simples (chacun rejoue une 2e fois en position inversee) + 1 double.
// Les 2 simples retour se nomment "Simple 3"/"Simple 4" plutot que "Simple 1/2
// (retour)" (demande explicite de l'utilisateur, 2026-08-26).
function libelleRubber(numero) {
    if (numero === 3) return 'Coupe - Double';
    return 'Coupe - Simple ' + (numero < 3 ? numero : numero - 1);
}

// Tous les joueurs eligibles pour representer une nation sur un circuit donne :
// vrais joueurs valides de cette nationalite + rivaux persistants du roster. Un
// rival n'a qu'un niveau plat (pas de detail par surface), coherent avec le
// traitement deja applique ailleurs (resoudreMatchAdversaire, lambda-vs-lambda).
// Identite (nom complet + nationalite) d'un vrai joueur ou d'un rival, utilisee pour
// afficher l'adversaire d'un match de Coupe Davis/Fed Cup sur la page Matchs (pas de
// tournoi_matchs ici, l'identite se retrouve via coupe_rubbers).
function identiteJoueurOuRival(estReel, id) {
    if (!id) return null;
    if (estReel) {
        const p = db.prepare('SELECT prenom, nom, nationalite FROM players WHERE id = ?').get(id);
        return p ? { nom: p.prenom + ' ' + p.nom.toUpperCase(), nationalite: p.nationalite } : null;
    }
    const r = db.prepare('SELECT nom, nationalite FROM classement_joueurs WHERE id = ?').get(id);
    return r ? { nom: r.nom, nationalite: r.nationalite } : null;
}

// Complete le roster persistant de rivaux d'une nation si elle n'a pas assez de
// joueurs (reels + rivaux existants) pour remplir une composition de Coupe Davis/
// Fed Cup (4 simples distincts + 1 paire de double) - genere alors de nouveaux
// rivaux PERSISTANTS (jamais jetables, contrairement aux lambdas de tournoi) avec
// cette nationalite, une seule fois pour de bon. Necessaire car le roster de 200
// rivaux/circuit genere a la creation du jeu tire une nationalite au hasard par
// joueur (genererJoueurLambda) : sur 200 tirages, une grande partie des ~190
// nationalites possibles du jeu n'a jamais ete tiree (22 seulement couvertes en
// pratique) - demande explicite de l'utilisateur, 2026-08-25, plutot que des bots
// jetables regeneres a chaque fois (qui ne laisseraient aucune trace stable dans
// les classements/confrontations, contrairement aux rivaux habituels).
const MINIMUM_JOUEURS_NATION_COUPE = 5;
function assurerRosterMinimalNation(circuit, nation) {
    const nbActuel = db.prepare(`
        SELECT
            (SELECT COUNT(*) FROM players WHERE statut = 'valide' AND type = ? AND nationalite = ?) +
            (SELECT COUNT(*) FROM classement_joueurs WHERE circuit = ? AND nationalite = ?) AS n
    `).get(circuit === 'ATP' ? 'joueur' : 'joueuse', nation, circuit, nation).n;
    const manquants = MINIMUM_JOUEURS_NATION_COUPE - nbActuel;
    if (manquants <= 0) return;

    const estFeminin = circuit === 'WTA';
    const cleNation = normaliserPays(nation);
    const nomsExistants = new Set(db.prepare('SELECT nom FROM classement_joueurs WHERE circuit = ?').all(circuit).map(function (r) { return r.nom; }));
    // Ne jamais donner a un rival le nom exact d'un vrai personnage du jeu, ni le
    // prenom d'un vrai joueur de la meme nation (pas de "rapport avec un joueur reel").
    const nomsReels = new Set(db.prepare('SELECT prenom, nom FROM players').all().map(function (p) { return normaliserPays(p.prenom + ' ' + p.nom).replace(/\s+/g, ' ').trim(); }));
    const prenomsReelsNation = new Set(
        db.prepare('SELECT prenom FROM players WHERE nationalite = ? AND type = ?').all(nation, circuit === 'ATP' ? 'joueur' : 'joueuse')
            .map(function (p) { return normaliserPays(p.prenom).trim(); })
    );
    const estNomReel = function (nomComplet) {
        if (nomsReels.has(normaliserPays(nomComplet).replace(/\s+/g, ' ').trim())) return true;
        return prenomsReelsNation.has(normaliserPays(nomComplet.split(' ')[0]).trim());
    };
    const insert = db.prepare('INSERT INTO classement_joueurs (circuit, nom, nationalite, niveau) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < manquants; i++) {
        const categorie = CATEGORIES_ROSTER[Math.floor(Math.random() * CATEGORIES_ROSTER.length)];
        // Nom coherent avec `nation` si une banque locale existe, sinon nom generique.
        let nomFinal, essais = 0;
        do {
            nomFinal = genererNomLocal(cleNation, estFeminin) || genererJoueurLambda(categorie, estFeminin).nom;
            essais += 1;
        } while ((nomsExistants.has(nomFinal) || estNomReel(nomFinal)) && essais < 60);
        if (nomsExistants.has(nomFinal) || estNomReel(nomFinal)) continue;
        nomsExistants.add(nomFinal);
        const fourchette = NIVEAU_ROSTER_PAR_CATEGORIE[categorie];
        const niveau = Math.round(fourchette.min + Math.random() * (fourchette.max - fourchette.min));
        insert.run(circuit, nomFinal, nation, niveau);
    }
}

function joueursEligiblesNation(circuit, nation) {
    assurerRosterMinimalNation(circuit, nation);
    const type = circuit === 'ATP' ? 'joueur' : 'joueuse';
    const reels = db.prepare("SELECT id, user_id, prenom, nom FROM players WHERE statut = 'valide' AND type = ? AND nationalite = ?").all(type, nation)
        .map(function (p) { return { estReel: true, id: p.id, userId: p.user_id, nom: p.prenom + ' ' + p.nom.toUpperCase() }; });
    // Jamais de niveau ici (2026-12-23) : la liste est envoyee telle quelle aux coachs
    // (GET /api/coupe/tie/:tieId), aucun indice de niveau ne doit en sortir.
    const rivaux = db.prepare('SELECT id, nom FROM classement_joueurs WHERE circuit = ? AND nationalite = ?').all(circuit, nation)
        .map(function (r) { return { estReel: false, id: r.id, userId: null, nom: r.nom }; });
    return reels.concat(rivaux);
}

// Classement d'une nation (PDF) : cumul des points Live des 4 meilleurs joueurs
// (reels ou rivaux) de cette nationalite - utilise pour le seeding du Groupe
// mondial, le tirage du 1er tour et la selection/le seeding des challengers de
// barrage, ET repris tel quel par le classement NATION public (classementNationsSomme,
// classements.html). calculerClassementGlobal renvoie deja un classement trie par
// points decroissants : les 4 premieres occurrences rencontrees pour une nation
// donnee sont donc bien ses 4 meilleurs joueurs, en un seul passage.
function classementNationsTop4(circuit) {
    const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    const classement = calculerClassementGlobal(circuit, etat.semaine_actuelle - FENETRE_LIVE, etat.semaine_actuelle);
    const parNation = new Map();
    classement.forEach(function (c) {
        if (!c.nationalite) return;
        // Cle normalisee (sans accents/casse) car un meme pays peut etre orthographie
        // differemment selon la source du joueur (rivaux/lambdas non-accentues vs
        // formulaire de creation accentue) - voir normaliserPays(). Le libelle affiche
        // reste la premiere graphie rencontree.
        const cle = normaliserPays(c.nationalite);
        const compte = parNation.get(cle) || { total: 0, n: 0, libelle: c.nationalite };
        if (compte.n < 4) {
            compte.total += c.points;
            compte.n += 1;
            parNation.set(cle, compte);
        }
    });
    const totaux = new Map();
    parNation.forEach(function (v) { totaux.set(v.libelle, v.total); });
    return totaux;
}

function nombreSaisonAffichee() {
    const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    return phaseAffichee(etat.semaine_actuelle).numeroSaison;
}

// Constitue le Groupe mondial (16 nations) d'une saison/circuit, si ce n'est pas
// deja fait (idempotent) : soit un bootstrap (toute 1ere edition - les 16
// meilleures nations au classement Live), soit une reconduction de la saison
// precedente (8 maintenues + 8 promues du barrage - voir plus haut).
function constituerGroupeMondial(circuit, saison) {
    const dejaConstitue = db.prepare('SELECT COUNT(*) AS n FROM coupe_groupe_mondial WHERE saison = ? AND circuit = ?').get(saison, circuit).n;
    if (dejaConstitue > 0) return;

    const saisonPrecedente = db.prepare('SELECT MAX(saison) AS s FROM coupe_groupe_mondial WHERE circuit = ? AND saison < ?').get(circuit, saison).s;

    let nations;
    if (!saisonPrecedente) {
        const parNation = classementNationsTop4(circuit);
        nations = Array.from(parNation.keys())
            .sort(function (a, b) { return parNation.get(b) - parNation.get(a); })
            .slice(0, 16);
    } else {
        const maintenues = db.prepare(`
            SELECT nation_vainqueur AS nation FROM coupe_equipes
            WHERE saison = ? AND circuit = ? AND manche = '1er_tour' AND statut = 'termine'
        `).all(saisonPrecedente, circuit).map(function (r) { return r.nation; });
        const promues = db.prepare(`
            SELECT nation_vainqueur AS nation FROM coupe_equipes
            WHERE saison = ? AND circuit = ? AND manche = 'barrage' AND statut = 'termine'
        `).all(saisonPrecedente, circuit).map(function (r) { return r.nation; });
        nations = maintenues.concat(promues);
    }

    nations.forEach(function (nation) {
        db.prepare('INSERT OR IGNORE INTO coupe_groupe_mondial (saison, circuit, nation) VALUES (?, ?, ?)').run(saison, circuit, nation);
    });
}

// Cree les 8 ties du 1er tour pour une saison/circuit donnes, si ce n'est pas deja
// fait (idempotent). Appelee au debut de la Pre-saison. Pas de Coupe Davis/Fed Cup
// en Saison 1 (choix explicite de l'utilisateur) : les rangs de meilleur joueur par
// nation ne seraient sinon composes que de rivaux fictifs faute d'assez de vrais
// coachs inscrits en tout debut de partie - on laisse le temps a de vrais joueurs
// de rejoindre avant la 1ere edition, en Saison 2.
function assurerTableauCoupe(circuit) {
    const saison = nombreSaisonAffichee();
    if (saison <= 1) return;
    const existe = db.prepare('SELECT COUNT(*) AS n FROM coupe_equipes WHERE saison = ? AND circuit = ?').get(saison, circuit).n;
    if (existe > 0) return;

    constituerGroupeMondial(circuit, saison);
    const nations = db.prepare('SELECT nation FROM coupe_groupe_mondial WHERE saison = ? AND circuit = ?').all(saison, circuit).map(function (r) { return r.nation; });
    if (nations.length < 16) return; // pas encore assez de nations connues (ne devrait pas arriver une fois la partie lancee)

    // Seeding du 1er tour par classement Live courant (1 vs 16, 2 vs 15, etc.),
    // la nation la mieux classee de chaque paire recoit l'avantage du terrain.
    const parNation = classementNationsTop4(circuit);
    const nationsSeeds = nations.slice().sort(function (a, b) {
        return (parNation.get(b) || 0) - (parNation.get(a) || 0);
    });

    // Appelee EXACTEMENT au debut de la Pre-saison (position 1 du cycle de 54) :
    // semaine_actuelle EST donc la semaine de Pre-saison elle-meme. La Semaine 5
    // (position 7 : 1=presaison, 2=S0, 3=S1...7=S5) tombe 6 semaines plus tard.
    const etatCourant = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    const semaineDuMatch = etatCourant.semaine_actuelle + 6;

    for (let i = 0; i < 8; i++) {
        db.prepare(`
            INSERT INTO coupe_equipes (saison, circuit, manche, semaine, nation_domicile, nation_exterieur, statut, position, division)
            VALUES (?, ?, '1er_tour', ?, ?, ?, 'a_venir', ?, 1)
        `).run(saison, circuit, semaineDuMatch, nationsSeeds[i], nationsSeeds[15 - i], i);
    }
}

// Semaine de match de chaque manche (position dans le cycle de saison, cf.
// SEMAINES_COUPES_EQUIPE), reindexee sur les cles internes de MANCHES_COUPE.
const SEMAINE_PAR_MANCHE = {
    '1er_tour': SEMAINES_COUPES_EQUIPE[0].semaine,
    quarts: SEMAINES_COUPES_EQUIPE[1].semaine,
    demies: SEMAINES_COUPES_EQUIPE[2].semaine,
    finale: SEMAINES_COUPES_EQUIPE[3].semaine
};

// Barrage de maintien : une fois les 8 ties du 1er tour terminees, oppose les 8
// nations perdantes aux 8 meilleures nations HORS Groupe mondial actuel (classement
// Live du moment). Seeding : le perdant le mieux classe affronte le challenger le
// moins bien classe (et inversement), le perdant recoit l'avantage du terrain (il
// defend sa place). Le vainqueur de chaque barrage rejoint le Groupe mondial de la
// saison suivante (cf. constituerGroupeMondial) - pas de manche apres le barrage,
// contrairement a 1er_tour/quarts/demies/finale.
function genererBarrage(saison, circuit) {
    const dejaGeneree = db.prepare("SELECT COUNT(*) AS n FROM coupe_equipes WHERE saison = ? AND circuit = ? AND manche = 'barrage'").get(saison, circuit).n;
    if (dejaGeneree > 0) return;

    const premiersTours = db.prepare("SELECT * FROM coupe_equipes WHERE saison = ? AND circuit = ? AND manche = '1er_tour'").all(saison, circuit);
    if (premiersTours.length === 0 || premiersTours.some(function (t) { return t.statut !== 'termine'; })) return;

    const perdants = premiersTours.map(function (t) {
        return t.nation_vainqueur === t.nation_domicile ? t.nation_exterieur : t.nation_domicile;
    });

    const membresGroupe = new Set(db.prepare('SELECT nation FROM coupe_groupe_mondial WHERE saison = ? AND circuit = ?').all(saison, circuit).map(function (r) { return r.nation; }));
    const parNation = classementNationsTop4(circuit);
    const challengers = Array.from(parNation.keys())
        .filter(function (n) { return !membresGroupe.has(n); })
        .sort(function (a, b) { return parNation.get(b) - parNation.get(a); })
        .slice(0, 8);
    if (challengers.length < 8) return; // pas assez de nations candidates hors Groupe mondial (partie encore jeune)

    const perdantsTries = perdants.slice().sort(function (a, b) {
        return (parNation.get(b) || 0) - (parNation.get(a) || 0);
    });

    const semaineBarrage = premiersTours[0].semaine + (SEMAINES_COUPES_EQUIPE[2].semaine - SEMAINES_COUPES_EQUIPE[0].semaine);

    perdantsTries.forEach(function (perdant, i) {
        db.prepare(`
            INSERT INTO coupe_equipes (saison, circuit, manche, semaine, nation_domicile, nation_exterieur, statut, position, division)
            VALUES (?, ?, 'barrage', ?, ?, ?, 'a_venir', ?, 1)
        `).run(saison, circuit, semaineBarrage, perdant, challengers[7 - i], i);
        // Filet de securite : le capitaine de chaque nation a deja ete designe en
        // debut de saison par resoudreCapitainesSaison (candidature/vote ou repli),
        // donc dejaDesigne interrompt resoudreCapitaine immediatement ici dans le cas
        // normal. Ne sert que si une nation a rejoint le jeu trop tard pour avoir eu
        // sa fenetre de candidature/vote.
        resoudreCapitaine(saison, circuit, challengers[7 - i]);
    });
}

// Une fois TOUTES les ties d'une manche terminees, genere la manche suivante en
// appariant les vainqueurs par position consecutive (0&1 -> 0, 2&3 -> 1, etc.) -
// pas de protection de tete de serie façon "S-curve" au-dela du 1er tour, simplification
// assumee (cf. memoire project_discord_et_pistes_futures). Chaque division (s'il y en
// a plusieurs) est traitee independamment : une division peut generer sa manche
// suivante sans attendre qu'une autre division ait fini la sienne.
function genererMancheSuivante(saison, circuit, mancheActuelle) {
    // Le barrage n'est PLUS genere ici (retire le 2026-08-27, demande explicite de
    // l'utilisateur) : le 1er tour se joue et se termine des la semaine S5-S6,
    // beaucoup trop tot pour designer equitablement les 8 nations challengers hors
    // Groupe mondial (classementNationsTop4 aurait alors reflete a peine 5-6
    // semaines de saison). Genere desormais depuis executerAvancementSemaine, a
    // l'entree en S29 (une fois le classement des outsiders "stabilise" a la fin
    // de S28), voir plus bas.

    const indexManche = MANCHES_COUPE.indexOf(mancheActuelle);
    if (indexManche === -1 || indexManche === MANCHES_COUPE.length - 1) return; // pas de manche apres la finale

    const mancheSuivante = MANCHES_COUPE[indexManche + 1];
    const divisions = db.prepare('SELECT DISTINCT division FROM coupe_equipes WHERE saison = ? AND circuit = ? AND manche = ?').all(saison, circuit, mancheActuelle).map(function (r) { return r.division; });

    divisions.forEach(function (division) {
        const ties = db.prepare('SELECT * FROM coupe_equipes WHERE saison = ? AND circuit = ? AND manche = ? AND division = ? ORDER BY position ASC').all(saison, circuit, mancheActuelle, division);
        if (ties.length === 0 || ties.some(function (t) { return t.statut !== 'termine'; })) return;

        const dejaGeneree = db.prepare('SELECT COUNT(*) AS n FROM coupe_equipes WHERE saison = ? AND circuit = ? AND manche = ? AND division = ?').get(saison, circuit, mancheSuivante, division).n;
        if (dejaGeneree > 0) return;

        // ties[].semaine est une semaine ABSOLUE ; SEMAINE_PAR_MANCHE ne donne qu'une
        // POSITION dans le cycle de saison - on applique l'ecart de position a la
        // semaine absolue deja connue de la manche qui vient de se terminer.
        const semaineDuMatch = ties[0].semaine + (SEMAINE_PAR_MANCHE[mancheSuivante] - SEMAINE_PAR_MANCHE[mancheActuelle]);

        for (let i = 0; i < ties.length; i += 2) {
            const tieA = ties[i], tieB = ties[i + 1];
            if (!tieB) break; // nombre impair (ne devrait pas arriver avec 16/8/4/2)
            db.prepare(`
                INSERT INTO coupe_equipes (saison, circuit, manche, semaine, nation_domicile, nation_exterieur, statut, position, division)
                VALUES (?, ?, ?, ?, ?, ?, 'a_venir', ?, ?)
            `).run(saison, circuit, mancheSuivante, semaineDuMatch, tieA.nation_vainqueur, tieB.nation_vainqueur, i / 2, division);
        }
    });
}

// Resout le capitaine (vote ou repli) de toutes les nations du tableau d'une saison,
// pour les 2 circuits - appelee une seule fois, a la bascule S1->S2.
// Regle du PDF : un capitaine est designe pour TOUTE nation ayant au moins un vrai
// joueur sur ce circuit, pas seulement les 16 du Groupe mondial - une nation hors
// Groupe mondial peut avoir besoin du sien plus tard si elle est retenue comme
// challenger au barrage (cf. genererBarrage), bien avant que cette qualification
// ne soit connue.
function resoudreCapitainesSaison(saison) {
    ['ATP', 'WTA'].forEach(function (circuit) {
        const type = circuit === 'ATP' ? 'joueur' : 'joueuse';
        const nations = new Set(
            db.prepare("SELECT DISTINCT nationalite FROM players WHERE type = ? AND statut = 'valide'").all(type)
                .map(function (r) { return r.nationalite; })
        );
        nations.forEach(function (nation) { resoudreCapitaine(saison, circuit, nation); });
    });
}

// ---------- Capitaine : candidature + vote ----------

app.get('/api/coupe/statut-capitaine/:playerId', (req, res) => {
    try {
        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(req.params.playerId, req.userId);
        if (!player) return res.status(404).json({ error: 'Joueur introuvable.' });

        const circuit = player.type === 'joueur' ? 'ATP' : 'WTA';
        const saison = nombreSaisonAffichee();
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const phase = phaseDeSemaine(etat.semaine_actuelle);

        // Pas de capitainat en Saison 1 (demande explicite de l'utilisateur,
        // 2026-09-18) : masque les fenetres de candidature/vote cote UI, en plus des
        // garde-fous sur les routes POST correspondantes.
        const fenetreCandidature = saison >= 2 && (phase.type === 'presaison' || phase.type === 's0');
        const fenetreVote = saison >= 2 && phase.type === 'tournoi' && phase.positionSemaine === 1;

        const dansLeTableau = !!db.prepare(`
            SELECT 1 FROM coupe_equipes WHERE saison = ? AND circuit = ? AND (nation_domicile = ? OR nation_exterieur = ?)
        `).get(saison, circuit, player.nationalite, player.nationalite);

        const capitaine = db.prepare('SELECT player_id FROM coupe_capitaines WHERE saison = ? AND circuit = ? AND nation = ?').get(saison, circuit, player.nationalite);
        const candidatures = db.prepare(`
            SELECT c.player_id, p.prenom, p.nom FROM coupe_candidatures c JOIN players p ON p.id = c.player_id
            WHERE c.saison = ? AND c.circuit = ? AND c.nation = ?
        `).all(saison, circuit, player.nationalite);
        const monVote = db.prepare('SELECT candidat_player_id FROM coupe_votes WHERE saison = ? AND circuit = ? AND nation = ? AND votant_player_id = ?').get(saison, circuit, player.nationalite, player.id);
        const maCandidature = candidatures.some(function (c) { return c.player_id === player.id; });
        const estCapitaine = !!capitaine && Number(capitaine.player_id) === Number(player.id);
        const etapeAction = estCapitaine ? etapeActionCapitaineEnAttente(saison, circuit, player.nationalite) : null;
        // Rappel de style : independant du statut de capitaine, s'applique a tout
        // joueur reel selectionne dans une composition (voir styleEnAttentePourJoueur
        // plus bas). N'ecrase l'alerte capitaine que si celle-ci est absente (les 2
        // ne devraient jamais se declencher la meme semaine pour la meme rencontre,
        // mais un joueur peut etre capitaine d'une autre rencontre en parallele).
        const styleDu = dansLeTableau && !etapeAction ? styleEnAttentePourJoueur(player.id, player.nationalite, circuit) : false;

        res.json({
            success: true, dansLeTableau, fenetreCandidature, fenetreVote,
            capitaine: capitaine ? capitaine.player_id : null,
            candidatures, maCandidature,
            monVote: monVote ? monVote.candidat_player_id : null,
            alerte: etapeAction ? TEXTES_ALERTE_ACCUEIL[etapeAction] : (styleDu ? TEXTE_ALERTE_STYLE_ACCUEIL : null),
            alerteJoueur: etapeAction ? TEXTES_ALERTE_JOUEUR[etapeAction] : (styleDu ? TEXTE_ALERTE_STYLE_JOUEUR : null)
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.get('/api/coupe/mes-rencontres/:playerId', (req, res) => {
    try {
        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(req.params.playerId, req.userId);
        if (!player) return res.status(404).json({ error: 'Joueur introuvable.' });
        const circuit = player.type === 'joueur' ? 'ATP' : 'WTA';
        const saison = nombreSaisonAffichee();

        const ties = db.prepare(`
            SELECT * FROM coupe_equipes WHERE saison = ? AND circuit = ? AND (nation_domicile = ? OR nation_exterieur = ?)
            ORDER BY semaine ASC
        `).all(saison, circuit, player.nationalite, player.nationalite);
        const nbDivisions = db.prepare('SELECT MAX(division) AS n FROM coupe_equipes WHERE saison = ? AND circuit = ?').get(saison, circuit).n || 1;

        // positionSemaine : le numero absolu brut (t.semaine) n'a de sens que pour
        // l'implementation - jamais a afficher tel quel, sinon "Semaine 58" au lieu de
        // "Semaine 5" une fois hors saison 1 (bug signale par l'utilisateur, 2026-08-24,
        // meme categorie que le badge "Semaine 56" deja corrige ailleurs le 2026-07-20 -
        // coupe.html n'avait pas ete couvert par ce correctif-la).
        res.json({
            success: true, nbDivisions, circuit,
            ties: ties.map(function (t) { return Object.assign({}, t, { manche: LABELS_MANCHE[t.manche] || t.manche, positionSemaine: positionSemaineAffichee(t.semaine) }); })
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Tableau de bord du capitaine (page dediee capitanat.html) : refuse l'acces (403)
// a quiconque n'est pas REELLEMENT le capitaine designe de sa nation cette saison -
// contrairement a coupe.html qui reste ouvert a tout participant. Pour chaque
// rencontre, `actionRequise` dit si une action de capitaine (surface/composition)
// est due CETTE semaine et pas encore faite - c'est ce qui declenche l'affichage du
// formulaire inline sur la page (demande explicite de l'utilisateur, 2026-08-24).
app.get('/api/coupe/capitanat/:playerId', (req, res) => {
    try {
        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(req.params.playerId, req.userId);
        if (!player) return res.status(404).json({ error: 'Joueur introuvable.' });

        const circuit = player.type === 'joueur' ? 'ATP' : 'WTA';
        const saison = nombreSaisonAffichee();
        const nation = player.nationalite;

        const capitaineId = capitaineDe(saison, circuit, nation);
        if (!capitaineId || Number(capitaineId) !== Number(player.id)) {
            return res.status(403).json({ error: 'Tu n es pas capitaine de la Coupe Davis / Fed Cup cette saison.' });
        }

        const ties = db.prepare(`
            SELECT * FROM coupe_equipes WHERE saison = ? AND circuit = ? AND (nation_domicile = ? OR nation_exterieur = ?)
            ORDER BY semaine ASC
        `).all(saison, circuit, nation, nation);

        res.json({
            success: true, nation, circuit,
            ties: ties.map(function (t) {
                const etape = etapeCoupe(t);
                const compositionFaite = !!db.prepare('SELECT 1 FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(t.id, nation);
                const actionRequise = (etape === 'surface' && t.nation_domicile === nation && t.surface == null)
                    || (etape === 'composition' && !compositionFaite);
                return Object.assign({}, t, {
                    manche: LABELS_MANCHE[t.manche] || t.manche,
                    positionSemaine: positionSemaineAffichee(t.semaine),
                    etape, actionRequise, compositionFaite
                });
            })
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Tableau complet du groupe mondial (page coupe-tableau.html) : en acces libre,
// jamais filtre par nation - meme esprit que GET /api/coupe/tie/:tieId qui n'a
// jamais impose de verification de nation non plus. Le barrage de maintien (meme
// semaine que les demies, mais une branche a part qui ne rejoint jamais l'echelle
// principale) est renvoye separement plutot que mele au tour "demies".
app.get('/api/coupe/tableau/:circuit', (req, res) => {
    try {
        const circuit = req.params.circuit === 'WTA' ? 'WTA' : 'ATP';
        const saison = nombreSaisonAffichee();

        const ties = db.prepare('SELECT * FROM coupe_equipes WHERE saison = ? AND circuit = ? ORDER BY division ASC, position ASC').all(saison, circuit);

        const echelle = {};
        const barrage = [];
        ties.forEach(function (t) {
            const ligne = Object.assign({}, t, {
                mancheLabel: LABELS_MANCHE[t.manche] || t.manche, positionSemaine: positionSemaineAffichee(t.semaine),
                // Drapeaux (memes codes flagcdn.com que partout ailleurs sur le site) -
                // demande explicite de l'utilisateur, 2026-08-26.
                nation_domicile_drapeau: drapeau(t.nation_domicile), nation_exterieur_drapeau: drapeau(t.nation_exterieur)
            });
            if (t.manche === 'barrage') { barrage.push(ligne); return; }
            if (!echelle[t.manche]) echelle[t.manche] = [];
            echelle[t.manche].push(ligne);
        });

        res.json({ success: true, circuit, saison, echelle, barrage });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/coupe/candidature', (req, res) => {
    try {
        const { playerId } = req.body;
        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player || player.statut !== 'valide') return res.status(404).json({ error: 'Joueur introuvable.' });

        const circuit = player.type === 'joueur' ? 'ATP' : 'WTA';
        const saison = nombreSaisonAffichee();
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const phase = phaseDeSemaine(etat.semaine_actuelle);

        if (phase.type !== 'presaison' && phase.type !== 's0') {
            return res.status(400).json({ error: 'La candidature au poste de capitaine n\'est ouverte qu\'en Pré-saison et Semaine 0.' });
        }
        // Pas de capitainat en toute 1ere saison (demande explicite de l'utilisateur,
        // 2026-09-18) : le temps que les coachs decouvrent la fonctionnalite, elle ne
        // s'active qu'a partir de la Saison 2.
        if (saison < 2) {
            return res.status(400).json({ error: 'Le capitainat de Coupe Davis / BJK Cup ne commence qu\'a partir de la Saison 2.' });
        }

        // Regle du PDF : un capitaine doit etre designe en debut de saison pour
        // TOUTE nation, qu'elle fasse partie du Groupe mondial ou non - meme celles
        // qui ne le sauront que plus tard (eventuelle qualification en barrage). Plus
        // de restriction "dansLeTableau" ici (le Groupe mondial de la saison n'est de
        // toute facon pas encore tire au moment de la candidature).
        db.prepare('INSERT OR IGNORE INTO coupe_candidatures (saison, circuit, nation, player_id) VALUES (?, ?, ?, ?)')
            .run(saison, circuit, player.nationalite, player.id);

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/coupe/vote', (req, res) => {
    try {
        const { votantPlayerId, candidatPlayerId } = req.body;
        const votant = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(votantPlayerId, req.userId);
        if (!votant || votant.statut !== 'valide') return res.status(404).json({ error: 'Joueur introuvable.' });

        const circuit = votant.type === 'joueur' ? 'ATP' : 'WTA';
        const saison = nombreSaisonAffichee();
        const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
        const phase = phaseDeSemaine(etat.semaine_actuelle);

        if (!(phase.type === 'tournoi' && phase.positionSemaine === 1)) {
            return res.status(400).json({ error: 'Le vote pour le capitaine n\'est ouvert qu\'en Semaine 1.' });
        }
        // Meme regle que la candidature ci-dessus : pas de capitainat en Saison 1.
        if (saison < 2) {
            return res.status(400).json({ error: 'Le capitainat de Coupe Davis / BJK Cup ne commence qu\'a partir de la Saison 2.' });
        }

        const estCandidat = db.prepare('SELECT 1 FROM coupe_candidatures WHERE saison = ? AND circuit = ? AND nation = ? AND player_id = ?')
            .get(saison, circuit, votant.nationalite, candidatPlayerId);
        if (!estCandidat) {
            return res.status(400).json({ error: 'Ce joueur ne fait pas partie des candidats de ta nation.' });
        }

        db.prepare(`
            INSERT INTO coupe_votes (saison, circuit, nation, votant_player_id, candidat_player_id) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(saison, circuit, nation, votant_player_id) DO UPDATE SET candidat_player_id = excluded.candidat_player_id
        `).run(saison, circuit, votant.nationalite, votant.id, candidatPlayerId);

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Depouille le vote et designe le capitaine - a appeler au moment ou la Semaine 1
// se termine (integration au scheduler a faire). Egalite entre plusieurs candidats
// en tete : le mieux classe (Live) l'emporte (regle PDF). Si personne n'a candidate
// ou vote, retombe sur le joueur reel le mieux classe de la nation (Live courant).
function resoudreCapitaine(saison, circuit, nation) {
    const dejaDesigne = db.prepare('SELECT 1 FROM coupe_capitaines WHERE saison = ? AND circuit = ? AND nation = ?').get(saison, circuit, nation);
    if (dejaDesigne) return;

    const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    const classement = calculerClassementGlobal(circuit, etat.semaine_actuelle - FENETRE_LIVE, etat.semaine_actuelle);
    const rangDe = function (playerId) {
        const idx = classement.findIndex(function (c) { return c.playerId === playerId; });
        return idx === -1 ? Infinity : idx;
    };

    const votes = db.prepare('SELECT candidat_player_id, COUNT(*) AS n FROM coupe_votes WHERE saison = ? AND circuit = ? AND nation = ? GROUP BY candidat_player_id ORDER BY n DESC').all(saison, circuit, nation);

    let capitaineId = null;
    if (votes.length > 0) {
        const maxVotes = votes[0].n;
        const enTete = votes.filter(function (v) { return v.n === maxVotes; });
        capitaineId = enTete.length === 1
            ? enTete[0].candidat_player_id
            : enTete.slice().sort(function (a, b) { return rangDe(a.candidat_player_id) - rangDe(b.candidat_player_id); })[0].candidat_player_id;
    }

    if (!capitaineId) {
        const meilleur = classement.find(function (c) { return c.playerId !== null && c.nationalite === nation; });
        capitaineId = meilleur ? meilleur.playerId : null;
    }

    if (capitaineId) {
        db.prepare('INSERT INTO coupe_capitaines (saison, circuit, nation, player_id) VALUES (?, ?, ?, ?)').run(saison, circuit, nation, capitaineId);
    }
}

// ---------- Surface / composition / styles avant chaque manche ----------
// Cascade a 3 semaines glissantes avant la semaine de match (tie.semaine) :
// tie.semaine-3 = surface, -2 = composition/ordre, -1 = styles, 0 = matchs.
function etapeCoupe(tie) {
    const etat = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
    const diff = tie.semaine - etat.semaine_actuelle;
    if (diff === 3) return 'surface';
    if (diff === 2) return 'composition';
    if (diff === 1) return 'styles';
    if (diff === 0) return 'matchs';
    return null;
}

function capitaineDe(saison, circuit, nation) {
    const row = db.prepare('SELECT player_id FROM coupe_capitaines WHERE saison = ? AND circuit = ? AND nation = ?').get(saison, circuit, nation);
    return row ? row.player_id : null;
}

// Texte d'alerte a afficher au capitaine s'il doit agir CETTE semaine sur une de
// ses rencontres non terminees - etapeCoupe() dit seulement "quelle semaine
// correspond a quelle etape", pas si l'action a deja ete faite, donc on croise avec
// l'absence de surface/composition enregistree. Une seule etape peut etre due a la
// fois en pratique (une nation ne joue jamais 2 rencontres la meme semaine), mais on
// boucle par securite et on retourne la premiere trouvee. Demande explicite de
// l'utilisateur, 2026-08-24 : textes exacts, pas de 3e alerte pour les styles
// (chaque joueur choisit le sien, ce n'est pas une action du capitaine).
function etapeActionCapitaineEnAttente(saison, circuit, nation) {
    const ties = db.prepare(`
        SELECT * FROM coupe_equipes
        WHERE saison = ? AND circuit = ? AND (nation_domicile = ? OR nation_exterieur = ?) AND statut != 'termine'
    `).all(saison, circuit, nation, nation);

    for (const tie of ties) {
        const etape = etapeCoupe(tie);
        if (etape === 'surface' && tie.nation_domicile === nation && tie.surface == null) return 'surface';
        if (etape === 'composition') {
            const dejaCompo = db.prepare('SELECT 1 FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(tie.id, nation);
            if (!dejaCompo) return 'composition';
        }
    }
    return null;
}

// Deux formulations pour la meme etape ('surface'/'composition') : l'accueil garde
// le format court "S-3 : ..."/"S-2 : ..." (demande explicite, 2026-08-24), la fiche
// joueur une phrase narrative plus discrete (demande explicite separee, meme jour -
// la fiche joueur ne doit plus rien montrer d'autre sur le capitanat, tout le reste
// vit desormais sur la page dediee capitanat.html accessible depuis le menu).
const TEXTES_ALERTE_ACCUEIL = {
    surface: 'S-3 : Attention tu dois choisir la surface cette semaine',
    composition: 'S-2 : Attention tu dois choisir les joueurs cette semaine'
};
const TEXTES_ALERTE_JOUEUR = {
    surface: 'Cette semaine le capitaine doit choisir la surface du prochain match de Coupe Davis',
    composition: 'Cette semaine le capitaine doit choisir les joueurs du prochain match de Coupe Davis'
};

// Rappel distinct de l'alerte capitaine ci-dessus : celui-ci s'adresse a N'IMPORTE
// QUEL joueur reel selectionne dans une composition (pas seulement le capitaine),
// pour qu'il pense a choisir SON PROPRE style avant le debut des matchs - sans
// notification, un joueur selectionne pouvait completement rater la semaine S-1 et
// se retrouver sans style choisi (bug signale par l'utilisateur, 2026-08-26).
// N'entre pas en contradiction avec le choix du 2026-08-24 ("pas de 3e alerte
// capitaine pour les styles") : ceci n'est pas une action du capitaine, c'est le
// rappel individuel de chaque joueur concerne pour SA propre rencontre.
function styleEnAttentePourJoueur(playerId, nationalite, circuit) {
    const saison = nombreSaisonAffichee();
    const ties = db.prepare(`
        SELECT * FROM coupe_equipes
        WHERE saison = ? AND circuit = ? AND (nation_domicile = ? OR nation_exterieur = ?) AND statut != 'termine'
    `).all(saison, circuit, nationalite, nationalite);

    for (const tie of ties) {
        if (etapeCoupe(tie) !== 'styles') continue;
        const nation = tie.nation_domicile === nationalite ? tie.nation_domicile : tie.nation_exterieur;
        const compo = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(tie.id, nation);
        // Uniquement les 2 rencontres de simple (aller/retour) - plus aucun style en
        // double depuis le 2026-08-26, jamais "en attente" pour ce poste-la.
        const postes = postesSimpleDuJoueur(compo, playerId);
        const unStyleManque = postes.some(function (p) {
            return !db.prepare('SELECT 1 FROM coupe_styles WHERE coupe_equipe_id = ? AND player_id = ? AND numero = ?').get(tie.id, playerId, p.numero);
        });
        if (unStyleManque) return true;
    }
    return false;
}
const TEXTE_ALERTE_STYLE_ACCUEIL = 'S-1 : Attention tu dois choisir ton style pour ta rencontre de Coupe Davis cette semaine';
const TEXTE_ALERTE_STYLE_JOUEUR = 'Cette semaine tu dois choisir ton style pour ta rencontre de Coupe Davis';

app.get('/api/coupe/tie/:tieId', (req, res) => {
    try {
        const tie = db.prepare('SELECT * FROM coupe_equipes WHERE id = ?').get(req.params.tieId);
        if (!tie) return res.status(404).json({ error: 'Rencontre introuvable.' });

        let composition = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ?').all(tie.id);
        const rubbers = db.prepare('SELECT * FROM coupe_rubbers WHERE coupe_equipe_id = ? ORDER BY numero').all(tie.id);
        const capitaineDomicile = capitaineDe(tie.saison, tie.circuit, tie.nation_domicile);
        const capitaineExterieur = capitaineDe(tie.saison, tie.circuit, tie.nation_exterieur);
        const nbDivisions = db.prepare('SELECT MAX(division) AS n FROM coupe_equipes WHERE saison = ? AND circuit = ?').get(tie.saison, tie.circuit).n || 1;

        if (tie.statut !== 'termine') {
            const semaineActuelle = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get().semaine_actuelle;
            // La fenetre de soumission de la composition (S-2) est fermee des que l'on
            // atteint S-1 (diff <= 1) - a ce stade elle DOIT etre definitive, jamais
            // encore "probable" (l'entree en S-1 la verrouille normalement pour de bon,
            // voir executerAvancementSemaine, mais une rencontre deja a ce stade AVANT
            // le deploiement de ce verrou n'a jamais ete rattrapee) : on force alors le
            // repli automatique reel (ecriture en base), pas un simple apercu - demande
            // explicite de l'utilisateur, 2026-08-26.
            if (tie.semaine - semaineActuelle <= 1) {
                assurerSurfaceAuto(tie);
                const tieAJour = db.prepare('SELECT * FROM coupe_equipes WHERE id = ?').get(tie.id);
                [tieAJour.nation_domicile, tieAJour.nation_exterieur].forEach(function (nation) { assurerCompositionAuto(tieAJour, nation); });
                composition = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ?').all(tie.id);
            } else {
                // Encore dans la fenetre normale (surface/composition pas encore due ou
                // en cours) : simple apercu non enregistre, marque prevue:true pour que
                // le front l'affiche comme un "probable" plutot que comme une
                // composition arretee.
                [tie.nation_domicile, tie.nation_exterieur].forEach(function (nation) {
                    if (composition.some(function (c) { return c.nation === nation; })) return;
                    const meilleurs = meilleursJoueursNation(tie.circuit, nation, tie.surface || 'dur');
                    if (!meilleurs) return;
                    const a = meilleurs.a, b = meilleurs.b;
                    composition.push({
                        coupe_equipe_id: tie.id, nation, prevue: true,
                        joueur_a_est_reel: a.estReel ? 1 : 0, joueur_a_id: a.id,
                        joueur_b_est_reel: b.estReel ? 1 : 0, joueur_b_id: b.id,
                        double_j1_est_reel: a.estReel ? 1 : 0, double_j1_id: a.id,
                        double_j2_est_reel: b.estReel ? 1 : 0, double_j2_id: b.id
                    });
                });
            }
        }

        res.json({
            success: true, nbDivisions,
            tie: Object.assign({}, tie, { manche: LABELS_MANCHE[tie.manche] || tie.manche, positionSemaine: positionSemaineAffichee(tie.semaine) }),
            composition, rubbers, capitaineDomicile, capitaineExterieur,
            etape: etapeCoupe(tie),
            joueursDomicile: joueursEligiblesNation(tie.circuit, tie.nation_domicile),
            joueursExterieur: joueursEligiblesNation(tie.circuit, tie.nation_exterieur)
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/coupe/surface', (req, res) => {
    try {
        const { tieId, capitainePlayerId, surface } = req.body;
        if (!['dur', 'terre', 'herbe'].includes(surface)) return res.status(400).json({ error: 'Surface invalide.' });

        const monPlayer = db.prepare('SELECT id FROM players WHERE id = ? AND user_id = ?').get(capitainePlayerId, req.userId);
        if (!monPlayer) return res.status(403).json({ error: 'Ce personnage ne t\'appartient pas.' });

        const tie = db.prepare('SELECT * FROM coupe_equipes WHERE id = ?').get(tieId);
        if (!tie) return res.status(404).json({ error: 'Rencontre introuvable.' });

        const capitaine = capitaineDe(tie.saison, tie.circuit, tie.nation_domicile);
        if (!capitaine || Number(capitaine) !== Number(capitainePlayerId)) {
            return res.status(403).json({ error: 'Seul le capitaine de la nation à domicile choisit la surface.' });
        }
        if (etapeCoupe(tie) !== 'surface') {
            return res.status(400).json({ error: 'Le choix de la surface n\'est pas ouvert cette semaine.' });
        }

        db.prepare('UPDATE coupe_equipes SET surface = ? WHERE id = ?').run(surface, tieId);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

app.post('/api/coupe/composition', (req, res) => {
    try {
        const { tieId, capitainePlayerId, nation, joueurA, joueurB, doubleJ1, doubleJ2 } = req.body;

        const monPlayer = db.prepare('SELECT id FROM players WHERE id = ? AND user_id = ?').get(capitainePlayerId, req.userId);
        if (!monPlayer) return res.status(403).json({ error: 'Ce personnage ne t\'appartient pas.' });

        const tie = db.prepare('SELECT * FROM coupe_equipes WHERE id = ?').get(tieId);
        if (!tie) return res.status(404).json({ error: 'Rencontre introuvable.' });
        if (nation !== tie.nation_domicile && nation !== tie.nation_exterieur) {
            return res.status(400).json({ error: 'Cette nation ne participe pas à cette rencontre.' });
        }

        const capitaine = capitaineDe(tie.saison, tie.circuit, nation);
        if (!capitaine || Number(capitaine) !== Number(capitainePlayerId)) {
            return res.status(403).json({ error: 'Seul le capitaine de ta nation soumet la composition.' });
        }
        if (etapeCoupe(tie) !== 'composition') {
            return res.status(400).json({ error: 'La composition d\'équipe n\'est pas ouverte cette semaine.' });
        }

        const eligibles = joueursEligiblesNation(tie.circuit, nation);
        const estEligible = function (e) { return e && eligibles.some(function (j) { return j.estReel === !!e.estReel && j.id === Number(e.id); }); };
        if (![joueurA, joueurB, doubleJ1, doubleJ2].every(estEligible)) {
            return res.status(400).json({ error: 'Un ou plusieurs joueurs choisis ne font pas partie de l\'équipe éligible.' });
        }

        const memeJoueur = function (a, b) { return !!a.estReel === !!b.estReel && Number(a.id) === Number(b.id); };
        if (memeJoueur(joueurA, joueurB)) {
            return res.status(400).json({ error: 'Le simple 1 et le simple 2 doivent être joués par 2 joueurs différents.' });
        }
        if (memeJoueur(doubleJ1, doubleJ2)) {
            return res.status(400).json({ error: 'La paire de double doit être composée de 2 joueurs différents.' });
        }

        db.prepare('DELETE FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').run(tie.id, nation);
        db.prepare(`
            INSERT INTO coupe_composition (coupe_equipe_id, nation, joueur_a_est_reel, joueur_a_id, joueur_b_est_reel, joueur_b_id, double_j1_est_reel, double_j1_id, double_j2_est_reel, double_j2_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(tie.id, nation, joueurA.estReel ? 1 : 0, joueurA.id, joueurB.estReel ? 1 : 0, joueurB.id, doubleJ1.estReel ? 1 : 0, doubleJ1.id, doubleJ2.estReel ? 1 : 0, doubleJ2.id);

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Les rencontres de simple (numero + libelle) qu'un joueur precis doit disputer
// d'apres la composition de sa nation - joueur_a joue 1 (aller) et 4 (retour),
// joueur_b joue 2 (aller) et 5 (retour). Jamais le double (numero 3, plus aucun
// style depuis le 2026-08-26) : un joueur uniquement double_j1/j2 (jamais aussi
// joueur_a/b) n'a donc aucune rencontre ici. Partage entre POST /api/coupe/style
// (validation) et GET /api/coupe/style-en-attente/:playerId (liste a afficher).
function postesSimpleDuJoueur(compo, playerId) {
    if (!compo) return [];
    const resultats = [];
    if (compo.joueur_a_est_reel && Number(compo.joueur_a_id) === Number(playerId)) {
        resultats.push({ numero: 1, label: 'Simple 1' }, { numero: 4, label: 'Simple 3' });
    }
    if (compo.joueur_b_est_reel && Number(compo.joueur_b_id) === Number(playerId)) {
        resultats.push({ numero: 2, label: 'Simple 2' }, { numero: 5, label: 'Simple 4' });
    }
    return resultats;
}

app.post('/api/coupe/style', (req, res) => {
    try {
        const { tieId, playerId, style, numero } = req.body;
        if (!STYLES_JEU.includes(style)) return res.status(400).json({ error: 'Style invalide.' });

        const tie = db.prepare('SELECT * FROM coupe_equipes WHERE id = ?').get(tieId);
        if (!tie) return res.status(404).json({ error: 'Rencontre introuvable.' });
        if (etapeCoupe(tie) !== 'styles') {
            return res.status(400).json({ error: 'Le choix des styles n\'est pas ouvert cette semaine.' });
        }

        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(playerId, req.userId);
        if (!player || (player.nationalite !== tie.nation_domicile && player.nationalite !== tie.nation_exterieur)) {
            return res.status(400).json({ error: 'Ce joueur ne participe pas à cette rencontre.' });
        }

        // Plus aucun style en double (toujours "aucun", demande explicite de
        // l'utilisateur, 2026-08-26) : le numero doit correspondre a une des 2
        // rencontres de simple REELLEMENT jouees par ce joueur precis d'apres la
        // composition de sa nation - jamais 3 (double), jamais le poste de l'autre
        // simple, jamais une rencontre non jouee par lui.
        const compo = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(tie.id, player.nationalite);
        const postesValides = postesSimpleDuJoueur(compo, player.id).map(function (p) { return p.numero; });
        if (!postesValides.includes(Number(numero))) {
            return res.status(400).json({ error: 'Ce joueur ne joue pas cette rencontre-la, ou il s\'agit du double (pas de style a y choisir).' });
        }

        // Meme restriction que pour un tournoi : impossible de reprendre un style
        // deja utilise a l'evenement precedent (tournoi OU rencontre de Coupe Davis/
        // Fed Cup, le plus recent des deux) - demande explicite de l'utilisateur,
        // 2026-08-26 ("la CD/FC compte comme un tournoi"). Aucune restriction entre
        // le simple aller et le simple retour d'une MEME rencontre (tie.semaine
        // identique pour les 2, donc jamais son propre "precedent").
        const stylesInterdits = stylesInterditsEvenementPrecedent(player.id, tie.semaine);
        if (stylesInterdits.includes(style)) {
            return res.status(400).json({ error: 'Impossible d utiliser un style deja utilise au tournoi ou a la rencontre de Coupe Davis/Fed Cup precedent(e).' });
        }

        db.prepare(`
            INSERT INTO coupe_styles (coupe_equipe_id, player_id, style, numero) VALUES (?, ?, ?, ?)
            ON CONFLICT(coupe_equipe_id, player_id, numero) DO UPDATE SET style = excluded.style
        `).run(tie.id, player.id, style, Number(numero));

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// Rencontres de simple de Coupe Davis/Fed Cup dont ce joueur doit choisir le style
// CETTE semaine (etape 'styles', S-1) - alimente le meme panneau que les styles de
// tournoi sur joueur.html, demande explicite de l'utilisateur, 2026-08-26 :
// pouvoir choisir directement ici plutot que d'aller sur coupe.html, et un style
// distinct pour l'aller et le retour (comme 2 tours de tournoi), jamais pour le
// double (aucun style possible, l'info le rappelle cote frontend).
app.get('/api/coupe/style-en-attente/:playerId', (req, res) => {
    try {
        const player = db.prepare('SELECT * FROM players WHERE id = ? AND user_id = ?').get(req.params.playerId, req.userId);
        if (!player) return res.status(404).json({ error: 'Joueur introuvable.' });

        const circuit = player.type === 'joueur' ? 'ATP' : 'WTA';
        const saison = nombreSaisonAffichee();
        const ties = db.prepare(`
            SELECT * FROM coupe_equipes
            WHERE saison = ? AND circuit = ? AND (nation_domicile = ? OR nation_exterieur = ?) AND statut != 'termine'
        `).all(saison, circuit, player.nationalite, player.nationalite);

        const rencontres = [];
        ties.forEach(function (tie) {
            if (etapeCoupe(tie) !== 'styles') return;
            const compo = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(tie.id, player.nationalite);
            const postes = postesSimpleDuJoueur(compo, player.id);
            if (postes.length === 0) return; // uniquement dans le double (ou pas selectionne) : rien a choisir
            const simples = postes.map(function (p) {
                const styleActuel = db.prepare('SELECT style FROM coupe_styles WHERE coupe_equipe_id = ? AND player_id = ? AND numero = ?').get(tie.id, player.id, p.numero);
                return { numero: p.numero, label: p.label, styleActuel: styleActuel ? styleActuel.style : 'aucun' };
            });
            const opposant = tie.nation_domicile === player.nationalite ? tie.nation_exterieur : tie.nation_domicile;
            rencontres.push({
                tieId: tie.id, opposant, manche: LABELS_MANCHE[tie.manche] || tie.manche,
                positionSemaine: positionSemaineAffichee(tie.semaine), simples,
                // Comme pour un tournoi : impossible de reprendre un style deja utilise
                // a l'evenement precedent (tournoi OU rencontre CD/FC) - demande
                // explicite de l'utilisateur, 2026-08-26.
                stylesInterdits: stylesInterditsEvenementPrecedent(player.id, tie.semaine)
            });
        });

        res.json({ success: true, rencontres });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ERREUR : ' + err.message });
    }
});

// ---------- Simulation de la manche (5 rencontres) ----------

const BAREME_XP_COUPE = {
    victoirePersoEtEquipe: 11,
    victoirePersoSeule: 10,
    defaitePersoMaisEquipeGagne: 10,
    defaitePersoEtEquipe: 9
};

// Style d'un joueur pour UNE rencontre precise (numero de coupe_rubbers, 1/2/4/5) -
// dissocie par rencontre depuis le 2026-08-26 (demande explicite de l'utilisateur) :
// un joueur de simple joue 2 rencontres (aller + retour), avec un style eventuellement
// different pour chacune, comme les tours d'un tournoi. Le double n'a pas de numero
// de style (jamais appele avec un numero par simulerRubberDouble, qui n'utilise plus
// aucun style).
function styleJoueur(tieId, playerId, numero) {
    const row = db.prepare('SELECT style FROM coupe_styles WHERE coupe_equipe_id = ? AND player_id = ? AND numero = ?').get(tieId, playerId, numero);
    return row ? row.style : null;
}

// Meme bareme de perte de mental courant que les tournois (PERTE_MENTAL_COURANT),
// faute de bareme dedie a la Coupe Davis dans le PDF - mappe la manche de la
// rencontre sur le label attendu par perteMentalCourant (categorie 250 toujours
// utilisee, la moins punitive, choix assume en l'absence de bareme officiel).
// Partage entre simulerRubberCoupe et simulerRubberDouble.
const LABEL_MANCHE_COUPE = { finale: 'Finale', demies: 'Demi-finale', quarts: '1/4 finale' };

// Simule UNE rencontre (simple ou double) et ecrit les lignes matchs necessaires
// (une par cote reel, aucune si les 2 cotes sont des rivaux) + la ligne coupe_rubbers.
// Simple uniquement - le double a sa propre fonction (simulerRubberDouble), les 2
// cotes y representent une PAIRE et non un joueur seul, ce qui change trop la forme
// des donnees pour partager le meme code sans le rendre confus.
function simulerRubberCoupe(tie, numero, domicileEntree, exterieurEntree, libelleRubber) {
    const surface = tie.surface;
    const styleDomicile = domicileEntree.estReel ? styleJoueur(tie.id, domicileEntree.id, numero) : null;
    const styleExterieur = exterieurEntree.estReel ? styleJoueur(tie.id, exterieurEntree.id, numero) : null;

    function valeurs(entree) {
        if (entree.estReel) {
            const player = db.prepare('SELECT * FROM players WHERE id = ?').get(entree.id);
            const normal = niveauNormal(player, surface);
            // Points importants : le mental remplace la forme (regle PDF).
            const mental = normal - player.forme + player.mental_courant;
            return { normal, mental, mentalCourant: player.mental_courant, joueur: player };
        }
        // Niveau du rival recale sur la moyenne des joueurs reels SELECTIONNES DANS
        // CETTE RENCONTRE (bande 55-78 %) - cf. niveauBotUnique/moyenneNiveauReelsCoupe.
        const niv = niveauBotUnique(tie, surface);
        return { normal: niv, mental: niv + BONUS_POINTS_IMPORTANTS_BOT, mentalCourant: 100, joueur: null };
    }

    const vDomicile = valeurs(domicileEntree);
    const vExterieur = valeurs(exterieurEntree);

    // Dispositions : actives en Coupe Davis/Fed Cup uniquement pour les simples (le
    // double n'a pas d'adversaire individuel identifiable). Pas de notion de tete de
    // serie ni de match indoor dans une rencontre par equipe, ces deux dispositions
    // ne peuvent donc jamais s'y declencher. "Dernier carre" suit la manche de la
    // rencontre (demies/finale), "Premiers tours" ne s'applique qu'au 1er tour.
    const contexteCoupe = {
        esTeteDeSerie: false,
        adversaireEsTeteDeSerie: false,
        estDemiOuFinale: tie.manche === 'demies' || tie.manche === 'finale',
        tourIndex: tie.manche === '1er_tour' ? 0 : 99,
        estIndoor: false
    };
    function entreeAdverse(entree) {
        return { est_reel: entree.estReel, player_id: entree.estReel ? entree.id : null, rival_id: entree.estReel ? null : entree.id };
    }
    const bonusDomicile = vDomicile.joueur ? calculerBonusDispositions(vDomicile.joueur, entreeAdverse(exterieurEntree), contexteCoupe) : { fixe: 0, sangFroid: 0 };
    const bonusExterieur = vExterieur.joueur ? calculerBonusDispositions(vExterieur.joueur, entreeAdverse(domicileEntree), contexteCoupe) : { fixe: 0, sangFroid: 0 };

    const domicileNormal = vDomicile.normal + bonusDomicile.fixe;
    const domicileMental = vDomicile.mental + bonusDomicile.fixe;
    const exterieurNormal = vExterieur.normal + bonusExterieur.fixe;
    const exterieurMental = vExterieur.mental + bonusExterieur.fixe;

    // Alignement complet sur un match de tournoi (demande explicite de l'utilisateur,
    // 2026-08-21) : un rubber de Coupe Davis/Fed Cup n'avait jusqu'ici AUCUN effet sur
    // l'etat physique (jamais de malus de condition ni d'alerte kine, jamais de perte
    // de forme/usure/gain de mental/automatismes - simulerMatch etait appele "nu").
    // etatPhysique fait desormais demarrer ET evoluer le malus de condition pendant
    // le rubber, exactement comme en tournoi.
    const etatPhysiqueDomicile = vDomicile.joueur ? { forme: vDomicile.joueur.forme, pointsEnergie: vDomicile.joueur.points_energie, condition: vDomicile.joueur.condition, type: vDomicile.joueur.type } : null;
    const etatPhysiqueExterieur = vExterieur.joueur ? { forme: vExterieur.joueur.forme, pointsEnergie: vExterieur.joueur.points_energie, condition: vExterieur.joueur.condition, type: vExterieur.joueur.type } : null;

    const resultat = simulerMatch(
        domicileNormal, domicileMental, exterieurNormal, exterieurMental,
        styleDomicile, vDomicile.mentalCourant, styleExterieur, vExterieur.mentalCourant,
        bonusDomicile.sangFroid, bonusExterieur.sangFroid, false,
        etatPhysiqueDomicile, etatPhysiqueExterieur
    );

    const labelPourEtatPostMatch = LABEL_MANCHE_COUPE[tie.manche] || 'premier tour';
    const kineDomicile = vDomicile.joueur
        ? appliquerEtatPostMatch(vDomicile.joueur, surface, styleDomicile, resultat.totalJeux, resultat.pointsImportants, 250, labelPourEtatPostMatch, resultat.conditionFinaleA, false, styleExterieur, resultat.nbAlertesA).kineIntervenu
        : false;
    const kineExterieur = vExterieur.joueur
        ? appliquerEtatPostMatch(vExterieur.joueur, surface, styleExterieur, resultat.totalJeux, resultat.pointsImportants, 250, labelPourEtatPostMatch, resultat.conditionFinaleB, false, styleDomicile, resultat.nbAlertesB).kineIntervenu
        : false;

    const nationVainqueur = resultat.vainqueur === 'A' ? tie.nation_domicile : tie.nation_exterieur;

    // Ecriture des lignes matchs pour chaque cote reel (independant l'un de l'autre,
    // pas de lien tournoi_matchs ici puisque ce n'est pas un tournoi individuel).
    let matchIdDomicile = null, matchIdExterieur = null;
    if (vDomicile.joueur) {
        matchIdDomicile = db.prepare(`
            INSERT INTO matchs (user_id, player_id, surface, difficulte, semaine, vainqueur, score, niveau_joueur, niveau_adversaire, evenements, numero_tour, balles_break_sauvees, coupe_equipe_id, kine_intervenu, niveau_mental_joueur, niveau_mental_adversaire)
            VALUES (?, ?, ?, 'coupe', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            vDomicile.joueur.user_id, vDomicile.joueur.id, surface, tie.semaine,
            resultat.vainqueur === 'A' ? 'joueur' : 'adversaire', resultat.score,
            Math.round(domicileNormal), Math.round(exterieurNormal),
            JSON.stringify(resultat.evenements || []), libelleRubber, resultat.ballesBreakSauveesA || 0, tie.id, kineDomicile ? 1 : 0,
            Math.round(domicileMental), Math.round(exterieurMental)
        ).lastInsertRowid;
    }
    if (vExterieur.joueur) {
        matchIdExterieur = db.prepare(`
            INSERT INTO matchs (user_id, player_id, surface, difficulte, semaine, vainqueur, score, niveau_joueur, niveau_adversaire, evenements, numero_tour, balles_break_sauvees, coupe_equipe_id, kine_intervenu, niveau_mental_joueur, niveau_mental_adversaire)
            VALUES (?, ?, ?, 'coupe', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            vExterieur.joueur.user_id, vExterieur.joueur.id, surface, tie.semaine,
            resultat.vainqueur === 'B' ? 'joueur' : 'adversaire', miroirScore(resultat.score),
            Math.round(exterieurNormal), Math.round(domicileNormal),
            JSON.stringify(miroirEvenements(resultat.evenements || [])), libelleRubber, resultat.ballesBreakSauveesB || 0, tie.id, kineExterieur ? 1 : 0,
            Math.round(exterieurMental), Math.round(domicileMental)
        ).lastInsertRowid;
    }

    db.prepare(`
        INSERT INTO coupe_rubbers (coupe_equipe_id, numero, type, domicile_est_reel, domicile_id, domicile_style, exterieur_est_reel, exterieur_id, exterieur_style, nation_vainqueur, score, match_id, match_id_j2)
        VALUES (?, ?, 'simple', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tie.id, numero, domicileEntree.estReel ? 1 : 0, domicileEntree.id, styleDomicile, exterieurEntree.estReel ? 1 : 0, exterieurEntree.id, styleExterieur, nationVainqueur, resultat.score, matchIdDomicile, matchIdExterieur);

    return { nationVainqueur, domicileGagne: resultat.vainqueur === 'A' };
}

// Simule les 5 rencontres d'une manche (idempotent : ne fait rien si deja terminee),
// applique le bareme XP, met a jour le score de la manche.
// Repli automatique quand personne n'a agi a temps - soit parce que la nation n'a
// aucun vrai joueur (100% pilotee par le jeu, jamais de capitaine humain), soit
// qu'un capitaine humain a simplement oublie. Sans ca, une manche impliquant une
// nation sans capitaine ne se simulerait JAMAIS (composition/surface jamais soumises).
function assurerSurfaceAuto(tie) {
    if (tie.surface) return tie.surface;
    const surfaces = ['dur', 'terre', 'herbe'];
    const choix = surfaces[Math.floor(Math.random() * surfaces.length)];
    db.prepare('UPDATE coupe_equipes SET surface = ? WHERE id = ?').run(choix, tie.id);
    return choix;
}

// Les 2 meilleurs joueurs eligibles d'une nation (classes par niveau approx sur la
// surface donnee) - coeur du repli automatique (assurerCompositionAuto) ET de
// l'apercu de composition non encore soumise (voir compositionPrevue plus bas,
// GET /api/coupe/tie/:tieId), factorise pour ne pas dupliquer le tri.
// Classes par CLASSEMENT LIVE depuis le 2026-12-23 (avant : par niveau sur la surface) -
// la composition probable/automatique est visible de tous, elle ne doit donner aucun
// indice sur le niveau des joueurs (demande explicite de l'utilisateur).
function meilleursJoueursNation(circuit, nation, surface) {
    const rangs = calculerRangsLiveGlobal(circuit);
    const rangDe = function (j) { return rangs.get((j.estReel ? 'joueur:' : 'rival:') + j.id) || Infinity; };
    const eligibles = joueursEligiblesNation(circuit, nation)
        .sort(function (a, b) { return (rangDe(a) - rangDe(b)) || (a.id - b.id); });
    if (eligibles.length === 0) return null; // ne devrait jamais arriver (assurerRosterMinimalNation garantit au moins 5 joueurs)
    return { a: eligibles[0], b: eligibles[1] || eligibles[0] };
}

function assurerCompositionAuto(tie, nation) {
    const existe = db.prepare('SELECT 1 FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(tie.id, nation);
    if (existe) return;

    const meilleurs = meilleursJoueursNation(tie.circuit, nation, tie.surface || 'dur');
    if (!meilleurs) return;

    // Retour au format Simple 1/Simple 2/Double (double reprend 1/2, comme avant),
    // sur demande explicite de l'utilisateur, 2026-08-26 (revient sur le format
    // "4 simples distincts" du 2026-08-25).
    const a = meilleurs.a, b = meilleurs.b;
    db.prepare(`
        INSERT INTO coupe_composition (coupe_equipe_id, nation, joueur_a_est_reel, joueur_a_id, joueur_b_est_reel, joueur_b_id, double_j1_est_reel, double_j1_id, double_j2_est_reel, double_j2_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tie.id, nation, a.estReel ? 1 : 0, a.id, b.estReel ? 1 : 0, b.id, a.estReel ? 1 : 0, a.id, b.estReel ? 1 : 0, b.id);
}

// Ordre standard d'une manche (2 simples/1 double/2 simples retour), commun a
// simulerUnRubberCoupe et finaliserMancheCoupe. Retour a ce format sur demande
// explicite de l'utilisateur, 2026-08-26 (revient sur le format "4 simples
// distincts" du 2026-08-25) : Simple 1 et Simple 2 rejouent chacun une 2e fois en
// position inversee (rubbers 4/5) plutot que d'introduire 2 joueurs de plus. Les
// entrees simple referencent directement A/B ; le double n'a pas besoin d'entrees
// ici (gere a part par simulerRubberDouble, qui lit compoDomicile/compoExterieur
// directement).
function ordreRubbersCoupe(compoDomicile, compoExterieur) {
    const A_d = { estReel: !!compoDomicile.joueur_a_est_reel, id: compoDomicile.joueur_a_id };
    const B_d = { estReel: !!compoDomicile.joueur_b_est_reel, id: compoDomicile.joueur_b_id };
    const A_e = { estReel: !!compoExterieur.joueur_a_est_reel, id: compoExterieur.joueur_a_id };
    const B_e = { estReel: !!compoExterieur.joueur_b_est_reel, id: compoExterieur.joueur_b_id };
    return [
        { numero: 1, type: 'simple', domicile: A_d, exterieur: A_e },
        { numero: 2, type: 'simple', domicile: B_d, exterieur: B_e },
        { numero: 3, type: 'double' },
        { numero: 4, type: 'simple', domicile: A_d, exterieur: B_e },
        { numero: 5, type: 'simple', domicile: B_d, exterieur: A_e }
    ];
}

// Simule LA PROCHAINE rencontre due (coupe_equipes.rubber_actuel, 0-based) d'une
// manche, comme un tour de tournoi classique (cf. simulerUnTour) - jamais les 5
// d'un coup. Repli automatique (surface/composition) applique une seule fois, avant
// la toute premiere rencontre (idempotent, ne fait rien si deja soumis). Finalise
// la manche des qu'une nation atteint 3 victoires (qualification anticipee, les
// rencontres restantes ne se jouent jamais - demande explicite de l'utilisateur,
// 2026-08-26), ou apres la 5e si aucune n'a encore atteint 3 avant.
function simulerUnRubberCoupe(tieId) {
    let tie = db.prepare('SELECT * FROM coupe_equipes WHERE id = ?').get(tieId);
    if (!tie || tie.statut === 'termine') return;
    if (tie.rubber_actuel >= 5) return;

    assurerSurfaceAuto(tie);
    tie = db.prepare('SELECT * FROM coupe_equipes WHERE id = ?').get(tieId);
    assurerCompositionAuto(tie, tie.nation_domicile);
    assurerCompositionAuto(tie, tie.nation_exterieur);

    const compoDomicile = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(tie.id, tie.nation_domicile);
    const compoExterieur = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(tie.id, tie.nation_exterieur);
    if (!compoDomicile || !compoExterieur) return; // ne devrait plus arriver, garde-fou

    const ordre = ordreRubbersCoupe(compoDomicile, compoExterieur);
    const r = ordre[tie.rubber_actuel];

    if (r.type === 'double') {
        simulerRubberDouble(tie, compoDomicile, compoExterieur);
    } else {
        simulerRubberCoupe(tie, r.numero, r.domicile, r.exterieur, libelleRubber(r.numero));
    }

    const nouveauRubberActuel = tie.rubber_actuel + 1;
    db.prepare('UPDATE coupe_equipes SET rubber_actuel = ? WHERE id = ?').run(nouveauRubberActuel, tie.id);

    const victoires = db.prepare(`
        SELECT
            SUM(CASE WHEN nation_vainqueur = ? THEN 1 ELSE 0 END) AS dom,
            SUM(CASE WHEN nation_vainqueur = ? THEN 1 ELSE 0 END) AS ext
        FROM coupe_rubbers WHERE coupe_equipe_id = ?
    `).get(tie.nation_domicile, tie.nation_exterieur, tie.id);

    if (nouveauRubberActuel >= 5 || victoires.dom >= 3 || victoires.ext >= 3) {
        finaliserMancheCoupe(tie.id);
    }
}

// Cloture une manche une fois ses 5 coupe_rubbers joues : score final, bareme XP
// (grille 2x2 validee), puis genere la manche suivante si c'etait la derniere
// rencontre en attente de cette manche/saison/circuit.
function finaliserMancheCoupe(tieId) {
    const tie = db.prepare('SELECT * FROM coupe_equipes WHERE id = ?').get(tieId);
    const rubbers = db.prepare('SELECT * FROM coupe_rubbers WHERE coupe_equipe_id = ?').all(tieId);

    let victoiresDomicile = 0, victoiresExterieur = 0;
    const victoiresParJoueur = new Map(); // playerId (reel uniquement) -> nb victoires perso
    function comptabiliseVictoire(estReel, id) {
        if (estReel && id) victoiresParJoueur.set(id, (victoiresParJoueur.get(id) || 0) + 1);
    }

    rubbers.forEach(function (r) {
        const domicileGagne = r.nation_vainqueur === tie.nation_domicile;
        if (domicileGagne) victoiresDomicile++; else victoiresExterieur++;

        if (r.type === 'double') {
            const cote = domicileGagne
                ? { estReel: r.domicile_est_reel, id1: r.domicile_id, id2: r.domicile_id2 }
                : { estReel: r.exterieur_est_reel, id1: r.exterieur_id, id2: r.exterieur_id2 };
            comptabiliseVictoire(!!cote.estReel, cote.id1);
            comptabiliseVictoire(!!cote.estReel, cote.id2);
        } else {
            const cote = domicileGagne
                ? { estReel: r.domicile_est_reel, id: r.domicile_id }
                : { estReel: r.exterieur_est_reel, id: r.exterieur_id };
            comptabiliseVictoire(!!cote.estReel, cote.id);
        }
    });

    const nationVainqueur = victoiresDomicile > victoiresExterieur ? tie.nation_domicile : tie.nation_exterieur;
    db.prepare('UPDATE coupe_equipes SET statut = ?, victoires_domicile = ?, victoires_exterieur = ?, nation_vainqueur = ? WHERE id = ?')
        .run('termine', victoiresDomicile, victoiresExterieur, nationVainqueur, tieId);
    // Packs de cartes : 1 par coach dont le joueur est dans l'equipe gagnante (2026-12-21)
    try { collectionAvent.attribuerPacksCoupe(tieId); } catch (e) { console.error('[packs] coupe ' + tieId + ' :', e.message); }

    // Bareme XP (grille 2x2 validee) - uniquement les VRAIS joueurs impliques,
    // retrouves via les 2 compositions (pas les rubbers, plus simple et complet
    // meme pour un joueur qui aurait perdu tous ses matchs).
    const compoDomicile = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(tieId, tie.nation_domicile);
    const compoExterieur = db.prepare('SELECT * FROM coupe_composition WHERE coupe_equipe_id = ? AND nation = ?').get(tieId, tie.nation_exterieur);
    const joueursImpliques = new Set();
    [compoDomicile, compoExterieur].forEach(function (c) {
        if (!c) return;
        [[c.joueur_a_est_reel, c.joueur_a_id], [c.joueur_b_est_reel, c.joueur_b_id],
         [c.double_j1_est_reel, c.double_j1_id], [c.double_j2_est_reel, c.double_j2_id]]
            .forEach(function (pair) { if (pair[0] && pair[1]) joueursImpliques.add(pair[1]); });
    });

    // Un joueur ayant abandonne OU declare forfait (blessure) sur l'un de ses rubbers
    // de cette rencontre ne touche aucune XP de progression, meme s'il a par ailleurs
    // gagne un autre rubber de la meme rencontre (ex. simple gagne puis double
    // abandonne) - meme regle que les tournois (demande explicite de l'utilisateur,
    // 2026-08-21).
    const abandonParJoueur = new Set();
    db.prepare("SELECT DISTINCT player_id FROM matchs WHERE coupe_equipe_id = ? AND (score LIKE '%(Abandon)%' OR score LIKE '%Forfait%')").all(tieId)
        .forEach(function (row) { abandonParJoueur.add(row.player_id); });

    joueursImpliques.forEach(function (playerId) {
        const player = db.prepare('SELECT nationalite FROM players WHERE id = ?').get(playerId);
        if (!player) return;
        if (abandonParJoueur.has(playerId)) return;
        const sonEquipeGagne = player.nationalite === nationVainqueur;
        const aGagneAuMoinsUnMatch = (victoiresParJoueur.get(playerId) || 0) > 0;
        let xp;
        if (aGagneAuMoinsUnMatch && sonEquipeGagne) xp = BAREME_XP_COUPE.victoirePersoEtEquipe;
        else if (aGagneAuMoinsUnMatch && !sonEquipeGagne) xp = BAREME_XP_COUPE.victoirePersoSeule;
        else if (!aGagneAuMoinsUnMatch && sonEquipeGagne) xp = BAREME_XP_COUPE.defaitePersoMaisEquipeGagne;
        else xp = BAREME_XP_COUPE.defaitePersoEtEquipe;
        db.prepare('UPDATE players SET points_experience = points_experience + ? WHERE id = ?').run(xp, playerId);
    });

    genererMancheSuivante(tie.saison, tie.circuit, tie.manche);
}

// Le double est simule a part (2 joueurs par cote au lieu d'1) : niveau d'equipe =
// moyenne des 2 partenaires, chacun ayant applique son propre style au prealable
// (ajustement "plat" set 1, pas la dynamique par set - simplification assumee,
// cf. memoire project_discord_et_pistes_futures).
function simulerRubberDouble(tie, compoDomicile, compoExterieur) {
    const surface = tie.surface;

    // Plus aucun style en double (toujours "aucun") - demande explicite de
    // l'utilisateur, 2026-08-26 : seuls les simples ont un style desormais, choisi
    // separement pour l'aller et le retour. ajusterNiveauxStyle(..., null, ...) ne
    // touche a rien (meme comportement que style === 'aucun').
    function valeurJoueur(estReel, id) {
        if (estReel) {
            const player = db.prepare('SELECT * FROM players WHERE id = ?').get(id);
            const normal = niveauDouble(player, surface);
            // Points importants : le mental remplace la forme (regle PDF).
            const mental = normal - player.forme + player.mental_courant;
            return Object.assign({ joueur: player, style: null }, ajusterNiveauxStyle(normal, mental, null, player.mental_courant, 1));
        }
        const niv = niveauBotUnique(tie, surface);
        return { normal: niv, mental: niv + BONUS_POINTS_IMPORTANTS_BOT };
    }

    const d1 = valeurJoueur(!!compoDomicile.double_j1_est_reel, compoDomicile.double_j1_id);
    const d2 = valeurJoueur(!!compoDomicile.double_j2_est_reel, compoDomicile.double_j2_id);
    const e1 = valeurJoueur(!!compoExterieur.double_j1_est_reel, compoExterieur.double_j1_id);
    const e2 = valeurJoueur(!!compoExterieur.double_j2_est_reel, compoExterieur.double_j2_id);

    const niveauEquipeDomicileNormal = (d1.normal + d2.normal) / 2;
    const niveauEquipeDomicileMental = (d1.mental + d2.mental) / 2;
    const niveauEquipeExterieurNormal = (e1.normal + e2.normal) / 2;
    const niveauEquipeExterieurMental = (e1.mental + e2.mental) / 2;

    const resultat = simulerMatch(niveauEquipeDomicileNormal, niveauEquipeDomicileMental, niveauEquipeExterieurNormal, niveauEquipeExterieurMental);
    const nationVainqueur = resultat.vainqueur === 'A' ? tie.nation_domicile : tie.nation_exterieur;
    const domicileGagne = resultat.vainqueur === 'A';

    // Consequences physiques (forme/mental/usure/automatismes/condition) pour chaque
    // vrai joueur de la paire, a moitie du taux normal pour la perte de forme, la
    // perte de mental courant et le gain de mental max - PAS l'usure, qui reste +1
    // dans tous les cas (demande explicite de l'utilisateur, 2026-08-26 : un match de
    // double se joue a 2 contre 2, chacun porte "la moitie" de l'effort individuel
    // d'un simple). Categorie 250 comme les simples de Coupe Davis (labelPourEtatPostMatch
    // partage, voir LABEL_MANCHE_COUPE), pas de kine/perte de caracteristique geree ici
    // separement - appliquerEtatPostMatch s'en charge deja pour chaque joueur.
    const labelPourEtatPostMatch = LABEL_MANCHE_COUPE[tie.manche] || 'premier tour';
    [[d1, resultat.conditionFinaleA], [d2, resultat.conditionFinaleA], [e1, resultat.conditionFinaleB], [e2, resultat.conditionFinaleB]]
        .forEach(function (pair) {
            const j = pair[0];
            if (!j.joueur) return;
            appliquerEtatPostMatch(j.joueur, surface, j.style, resultat.totalJeux, resultat.pointsImportants, 250, labelPourEtatPostMatch, pair[1], true);
        });

    function ecrireMatch(estReel, id, userId, monNiveau, adversaireNiveau, jaiGagne, score, evenements, estDomicile) {
        if (!estReel) return null;
        const monMental = estDomicile ? niveauEquipeDomicileMental : niveauEquipeExterieurMental;
        const adversaireMental = estDomicile ? niveauEquipeExterieurMental : niveauEquipeDomicileMental;
        return db.prepare(`
            INSERT INTO matchs (user_id, player_id, surface, difficulte, semaine, vainqueur, score, niveau_joueur, niveau_adversaire, evenements, numero_tour, balles_break_sauvees, coupe_equipe_id, niveau_mental_joueur, niveau_mental_adversaire)
            VALUES (?, ?, ?, 'coupe', ?, ?, ?, ?, ?, ?, 'Coupe - Double', ?, ?, ?, ?)
        `).run(userId, id, surface, tie.semaine, jaiGagne ? 'joueur' : 'adversaire', score, Math.round(monNiveau), Math.round(adversaireNiveau), JSON.stringify(evenements), jaiGagne ? resultat.ballesBreakSauveesA || 0 : resultat.ballesBreakSauveesB || 0, tie.id, Math.round(monMental), Math.round(adversaireMental)).lastInsertRowid;
    }

    let matchIdDomicileJ1 = null, matchIdDomicileJ2 = null, matchIdExterieurJ1 = null, matchIdExterieurJ2 = null;
    if (compoDomicile.double_j1_est_reel) {
        const player = db.prepare('SELECT user_id FROM players WHERE id = ?').get(compoDomicile.double_j1_id);
        matchIdDomicileJ1 = ecrireMatch(true, compoDomicile.double_j1_id, player.user_id, niveauEquipeDomicileNormal, niveauEquipeExterieurNormal, domicileGagne, resultat.score, resultat.evenements, true);
    }
    if (compoDomicile.double_j2_est_reel) {
        const player = db.prepare('SELECT user_id FROM players WHERE id = ?').get(compoDomicile.double_j2_id);
        matchIdDomicileJ2 = ecrireMatch(true, compoDomicile.double_j2_id, player.user_id, niveauEquipeDomicileNormal, niveauEquipeExterieurNormal, domicileGagne, resultat.score, resultat.evenements, true);
    }
    if (compoExterieur.double_j1_est_reel) {
        const player = db.prepare('SELECT user_id FROM players WHERE id = ?').get(compoExterieur.double_j1_id);
        matchIdExterieurJ1 = ecrireMatch(true, compoExterieur.double_j1_id, player.user_id, niveauEquipeExterieurNormal, niveauEquipeDomicileNormal, !domicileGagne, miroirScore(resultat.score), miroirEvenements(resultat.evenements), false);
    }
    if (compoExterieur.double_j2_est_reel) {
        const player = db.prepare('SELECT user_id FROM players WHERE id = ?').get(compoExterieur.double_j2_id);
        matchIdExterieurJ2 = ecrireMatch(true, compoExterieur.double_j2_id, player.user_id, niveauEquipeExterieurNormal, niveauEquipeDomicileNormal, !domicileGagne, miroirScore(resultat.score), miroirEvenements(resultat.evenements), false);
    }

    // domicile_id/domicile_id2 et exterieur_id/exterieur_id2 identifient TOUJOURS les
    // 4 joueurs de la paire (reel ou rival), independamment de savoir si une ligne
    // matchs existe pour chacun - sert a retrouver "la paire adverse" sur la page Matchs.
    db.prepare(`
        INSERT INTO coupe_rubbers (
            coupe_equipe_id, numero, type,
            domicile_est_reel, domicile_id, domicile_id2,
            exterieur_est_reel, exterieur_id, exterieur_id2,
            nation_vainqueur, score, match_id, match_id_j2
        )
        VALUES (?, 3, 'double', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        tie.id,
        compoDomicile.double_j1_est_reel, compoDomicile.double_j1_id, compoDomicile.double_j2_id,
        compoExterieur.double_j1_est_reel, compoExterieur.double_j1_id, compoExterieur.double_j2_id,
        nationVainqueur, resultat.score,
        matchIdDomicileJ1 || matchIdDomicileJ2, matchIdExterieurJ1 || matchIdExterieurJ2
    );

    return { nationVainqueur, domicileGagne };
}

// Suppression unique demandee par l'utilisateur (admin) le 2026-12-18 : les 8 coachs qui n'ont
// JAMAIS rien programme et sont inscrits depuis plus de 3 mois reels (avant le 2026-09-18) -
// deja prevenus par le mail du 2026-11-23. Meme traitement que /api/compte/supprimer.
// Garde-fous : compte toujours non supprime, role coach, et toujours aucune semaine
// programmee (journal hors « afk ») - sinon il n'est pas touche.
try { db.exec("ALTER TABLE jeu_etat ADD COLUMN patch_inactifs_3mois_20261218 INTEGER DEFAULT 0"); } catch (e) {}
if (db.prepare('SELECT patch_inactifs_3mois_20261218 AS p FROM jeu_etat WHERE id = 1').get().p === 0) {
    const CIBLES = { 85: 'Sorikai', 88: 'Frost', 92: 'angelo', 93: 'Milo', 96: 'Tempaah', 109: 'Mervvyn', 111: 'Thabo', 121: 'Jean-Eudes RUEL' };
    const faits = [], ignores = [];
    Object.keys(CIBLES).forEach(function (cle) {
        const id = Number(cle);
        const user = db.prepare('SELECT id, role, pseudo, supprime FROM users WHERE id = ?').get(id);
        const joue = db.prepare("SELECT COUNT(*) AS n FROM journal_semaine_joueur j JOIN players p ON p.id = j.player_id WHERE p.user_id = ? AND j.action_prevue != 'afk'").get(id).n;
        if (!user || user.supprime || user.role !== 'coach' || joue > 0 || (user.pseudo || '').trim() !== CIBLES[cle]) {
            ignores.push(id + ' ' + JSON.stringify({ pseudo: user && user.pseudo, role: user && user.role, supprime: user && user.supprime, joue: joue }));
            return;
        }
        try { anonymiserCompte(user); faits.push(id + ' ' + CIBLES[cle]); } catch (e) { ignores.push(id + ' erreur ' + e.message); }
    });
    console.log('[patch_inactifs_3mois_20261218] ' + faits.length + ' compte(s) supprime(s) : ' + faits.join(', '));
    if (ignores.length) console.log('[patch_inactifs_3mois_20261218] NON touches : ' + ignores.join(' ; '));
    db.prepare('UPDATE jeu_etat SET patch_inactifs_3mois_20261218 = 1 WHERE id = 1').run();
}

const serveurHttp = app.listen(PORT, () => {
    console.log('Serveur lance sur http://localhost:' + PORT);
    // photo de depart des records (ou rattrapage si le serveur etait arrete)
    setTimeout(function () { try { suivreRecords(); } catch (e) { console.error('[records_suivi]', e.message); } }, 15000);
});

// Recalcul de l'historique des pronostics des qu'une valeur du bareme change.
// Signature auto (BAREME_CASCADE + bonus vainqueur + valeurs du pari simple)
// stockee dans jeu_etat.bareme_pronos_signature : si elle differe, on re-note
// tout l'historique une fois, puis on memorise la nouvelle signature. Remplace
// les anciens flags patch_bareme_pronos_20260907 / patch_bareme_simple_*
// (laisses en place, sans effet) - plus besoin d'une migration par ajustement.
try {
    const sigActuelle = JSON.stringify({
        cascade: BAREME_CASCADE.map(function (e) { return [e.cle, e.parJoueur, e.parAffiche, e.bonusTour]; }),
        bonusVainqueur: BONUS_VAINQUEUR_CASCADE,
        simple: {
            '250': pointsVainqueurSimple({ categorie: '250' }),
            '500': pointsVainqueurSimple({ categorie: '500' }),
            finals: pointsVainqueurSimple({ categorie: 'finals' })
        }
    });
    const stockee = db.prepare('SELECT bareme_pronos_signature AS s FROM jeu_etat WHERE id = 1').get().s || '';
    if (stockee !== sigActuelle) {
        recalculerTousLesPronostics();
        db.prepare('UPDATE jeu_etat SET bareme_pronos_signature = ? WHERE id = 1').run(sigActuelle);
        console.log('[bareme_pronos] bareme modifie -> historique re-note');
    }
} catch (err) {
    console.error('[bareme_pronos] echec du recalcul :', err.message);
}

// Recalibrage unique des bots des tournois deja tires mais PAS commences, sur le
// nouveau critere "moyenne des inscrits reels du tournoi" (2026-09-10). Les
// tournois en cours (tour_actuel > 0) et ceux pas encore tires (statut
// 'inscriptions', recalibres a leur tirage) sont laisses tels quels.
try {
    if (db.prepare('SELECT patch_bots_reels_inscrits_20260910 AS p FROM jeu_etat WHERE id = 1').get().p === 0) {
        const aRecaler = db.prepare("SELECT id, circuit FROM tournois WHERE statut = 'a_venir' AND tour_actuel = 0").all();
        aRecaler.forEach(function (t) { recalerNiveauxBotsTournoi(t.id, t.circuit); });
        db.prepare('UPDATE jeu_etat SET patch_bots_reels_inscrits_20260910 = 1 WHERE id = 1').run();
        console.log('[bots_reels_inscrits] ' + aRecaler.length + ' tournoi(s) a_venir recalibre(s)');
    }
} catch (err) {
    console.error('[bots_reels_inscrits] echec :', err.message);
}

// Meme principe que le recalibrage ci-dessus, pour le passage a la bande 60-85 %
// sans plancher (2026-09-11, demande explicite de l'utilisateur) : les tournois
// deja tires mais pas encore commences reprennent immediatement le nouveau reglage
// au lieu d'attendre leur prochain tirage (qui n'arrivera jamais, un tournoi n'etant
// jamais re-tire). Les tournois en cours (tour_actuel > 0) sont laisses tels quels -
// leurs bots deja engages gardent le niveau qu'ils avaient au tirage.
try {
    if (db.prepare('SELECT patch_bande_60_85_20260911 AS p FROM jeu_etat WHERE id = 1').get().p === 0) {
        const aRecaler = db.prepare("SELECT id, circuit FROM tournois WHERE statut = 'a_venir' AND tour_actuel = 0").all();
        aRecaler.forEach(function (t) { recalerNiveauxBotsTournoi(t.id, t.circuit); });
        db.prepare('UPDATE jeu_etat SET patch_bande_60_85_20260911 = 1 WHERE id = 1').run();
        console.log('[bande_60_85] ' + aRecaler.length + ' tournoi(s) a_venir recalibre(s)');
    }
} catch (err) {
    console.error('[bande_60_85] echec :', err.message);
}

// Idem pour le passage a la bande 55-78 % (2026-10-12, demande explicite de
// l'utilisateur) : tournois tires mais pas commences recalibres immediatement.
try {
    try { db.exec('ALTER TABLE jeu_etat ADD COLUMN patch_bande_55_78_20261012 INTEGER DEFAULT 0'); } catch (e) {}
    if (db.prepare('SELECT patch_bande_55_78_20261012 AS p FROM jeu_etat WHERE id = 1').get().p === 0) {
        const aRecaler = db.prepare("SELECT id, circuit FROM tournois WHERE statut = 'a_venir' AND tour_actuel = 0").all();
        aRecaler.forEach(function (t) { recalerNiveauxBotsTournoi(t.id, t.circuit); });
        db.prepare('UPDATE jeu_etat SET patch_bande_55_78_20261012 = 1 WHERE id = 1').run();
        console.log('[bande_55_78] ' + aRecaler.length + ' tournoi(s) a_venir recalibre(s)');
    }
} catch (err) {
    console.error('[bande_55_78] echec :', err.message);
}

// 2026-09-14, demande explicite de l'utilisateur : Rotterdam (ATP) avait ete cree
// EN DOUBLE cette saison (2 lignes 'inscriptions', une a la bonne semaine, une a
// la semaine juste avant - origine exacte non identifiee, mais confirme par
// GET /api/admin/verifier-calendrier). Supprime les 2 editions 'inscriptions' en
// cours de calendrier_id='atp-rotterdam' (joueurs + liste d'attente + le tournoi
// lui-meme), puis recree une seule edition propre a la bonne semaine de CETTE
// saison via creerTournoi/genererEntrants (memes fonctions que le tirage normal -
// genererEntrants exclut deja tout seul les rivaux engages ailleurs cette semaine-
// la, donc aucun risque de doublon avec Montpellier/Dallas). N'AGIT QUE s'il
// trouve exactement 2 editions 'inscriptions' (etat attendu) - abandonne sans rien
// faire sinon, pour ne jamais agir sur un etat inattendu.
try {
    if (db.prepare('SELECT patch_rotterdam_doublon_20260914 AS p FROM jeu_etat WHERE id = 1').get().p === 0) {
        const doublons = db.prepare("SELECT id, semaine FROM tournois WHERE calendrier_id = 'atp-rotterdam' AND statut = 'inscriptions'").all();
        if (doublons.length !== 2) {
            console.log('[rotterdam_doublon] attendu 2 editions \'inscriptions\', trouve ' + doublons.length + ' - rien fait');
        } else {
            doublons.forEach(function (t) {
                const nbJoueurs = db.prepare('SELECT COUNT(*) AS n FROM tournoi_joueurs WHERE tournoi_id = ?').get(t.id).n;
                const nbReels = db.prepare('SELECT COUNT(*) AS n FROM tournoi_joueurs WHERE tournoi_id = ? AND est_reel = 1').get(t.id).n;
                db.prepare('DELETE FROM tournoi_joueurs WHERE tournoi_id = ?').run(t.id);
                db.prepare('DELETE FROM tournoi_liste_attente WHERE calendrier_id = ? AND semaine = ?').run('atp-rotterdam', t.semaine);
                db.prepare('DELETE FROM tournois WHERE id = ?').run(t.id);
                console.log('[rotterdam_doublon] edition id ' + t.id + ' (semaine ' + t.semaine + ') supprimee - ' + nbJoueurs + ' inscrit(s) dont ' + nbReels + ' reel(s)');
            });

            const entreeRotterdam = CALENDRIER_TOURNOIS.find(function (c) { return c.id === 'atp-rotterdam'; });
            const etatCourant = db.prepare('SELECT semaine_actuelle FROM jeu_etat WHERE id = 1').get();
            const numeroSaisonBrut = Math.floor((etatCourant.semaine_actuelle - 1) / LONGUEUR_SAISON) + 1;
            // +2 : positionSemaine (semaine_debut) correspond a positionSaison-2 dans
            // phaseDeSemaine (Pre-saison=1, Semaine 0=2, tournois a partir de 3) - meme
            // formule que resoudreSemaineDepuisRequete/?position=, verifiee separement.
            const semaineCorrecte = (numeroSaisonBrut - 1) * LONGUEUR_SAISON + entreeRotterdam.semaine_debut + 2;
            const nouveauId = creerTournoi(entreeRotterdam, semaineCorrecte);
            console.log('[rotterdam_doublon] nouvelle edition propre creee : id ' + nouveauId + ', semaine ' + semaineCorrecte);
        }
        db.prepare('UPDATE jeu_etat SET patch_rotterdam_doublon_20260914 = 1 WHERE id = 1').run();
    }
} catch (err) {
    console.error('[rotterdam_doublon] echec :', err.message);
}

// 2026-09-14, meme session que le doublon Rotterdam ci-dessus : en verifiant la
// semaine 7 WTA (signalee absente par l'utilisateur) on trouve un 2e symptome
// du meme genre de bug, mais different - le Qatar Open (Doha) WTA n'est pas en
// double, il est juste a la MAUVAISE semaine (une position trop tot par rapport
// a son calendrier_id : semaine_debut=7 mais cree en position 6). Meme famille
// de recalage que le patch_tournois_52 du 2026-08-30 (cf. plus haut dans ce
// fichier) - on rejoue une passe generique de la meme logique, cette fois sur
// TOUT tournoi encore 'inscriptions'/'a_venir' actuellement mal aligne (pas
// seulement Doha), au cas ou d'autres stragglers du meme type existeraient sans
// avoir encore ete signales. Deplace juste la ligne tournois + les lignes liste
// d'attente/favoris qui la referencent (contrairement a Rotterdam, ici il n'y a
// pas de doublon donc rien a supprimer/recreer - l'inscrit reel deja present est
// preserve).
try {
    if (db.prepare('SELECT patch_recalage_tournois_20260914 AS p FROM jeu_etat WHERE id = 1').get().p === 0) {
        const enCours = db.prepare("SELECT id, calendrier_id, semaine FROM tournois WHERE statut IN ('inscriptions', 'a_venir')").all();
        let nbCorriges = 0;
        enCours.forEach(function (t) {
            const entree = CALENDRIER_TOURNOIS.find(function (e) { return e.id === t.calendrier_id; });
            if (!entree) return;
            const phase = phaseDeSemaine(t.semaine);
            if (phase.type === 'tournoi' && phase.positionSemaine === entree.semaine_debut) return; // deja bien aligne

            const cycle = Math.floor((t.semaine - 1) / LONGUEUR_SAISON);
            const cible = cycle * LONGUEUR_SAISON + entree.semaine_debut + 2;
            if (cible === t.semaine) return;

            const collision = db.prepare('SELECT id FROM tournois WHERE calendrier_id = ? AND semaine = ?').get(t.calendrier_id, cible);
            if (collision) {
                console.log('[recalage_tournois] id ' + t.id + ' (' + t.calendrier_id + ', semaine ' + t.semaine + ' -> ' + cible + ') ignore : collision avec le tournoi id ' + collision.id);
                return;
            }

            db.prepare('UPDATE tournois SET semaine = ? WHERE id = ?').run(cible, t.id);
            db.prepare('UPDATE tournoi_liste_attente SET semaine = ? WHERE calendrier_id = ? AND semaine = ?').run(cible, t.calendrier_id, t.semaine);
            try {
                // tournoi_favoris a UNIQUE(player_id, semaine) (pas sur calendrier_id) : si
                // un coach a deja un AUTRE favori sur la semaine cible, ce deplacement-la
                // entre en collision - on isole cette etape pour ne jamais faire echouer le
                // recalage du tournoi lui-meme (bien plus important) pour un simple favori
                // (bug reel constate en prod le 2026-09-14 : plantait toute la boucle avant
                // meme d'atteindre les tournois suivants).
                db.prepare('UPDATE tournoi_favoris SET semaine = ? WHERE calendrier_id = ? AND semaine = ?').run(cible, t.calendrier_id, t.semaine);
            } catch (errFav) {
                console.log('[recalage_tournois] favori(s) non deplace(s) pour id ' + t.id + ' (' + t.calendrier_id + ') : ' + errFav.message);
            }
            console.log('[recalage_tournois] id ' + t.id + ' (' + t.calendrier_id + ') recale : semaine ' + t.semaine + ' -> ' + cible);
            nbCorriges++;
        });
        console.log('[recalage_tournois] termine - ' + nbCorriges + ' tournoi(s) corrige(s) sur ' + enCours.length + ' verifie(s)');
        db.prepare('UPDATE jeu_etat SET patch_recalage_tournois_20260914 = 1 WHERE id = 1').run();
    }
} catch (err) {
    console.error('[recalage_tournois] echec :', err.message);
}

// Compte de verification pour Apple / Google (2026-11-19, demande explicite de
// l'utilisateur) : les verificateurs des stores se connectent a l'appli mobile avec
// un coach qui a deja un joueur ATP et une joueuse WTA valides. Cree une seule fois,
// comme un coach normal (memes fonctions que /api/joueurs, budget courant), puis
// valide directement. Depot PUBLIC : seule l'empreinte bcrypt (cout 12) d'un mot de
// passe aleatoire de 20 caracteres est ici - le mot de passe lui-meme n'est jamais
// dans le code (donne a l'utilisateur, a saisir dans App Store Connect / Play Console).
try {
    try { db.exec('ALTER TABLE jeu_etat ADD COLUMN patch_compte_review_20261119 INTEGER DEFAULT 0'); } catch (e) {}
    if (db.prepare('SELECT patch_compte_review_20261119 AS p FROM jeu_etat WHERE id = 1').get().p === 0) {
        const EMAIL_REVIEW = 'review@tenniswebmanager.com';
        const HASH_REVIEW = '$2b$12$hwFTpC0Cnxg9G3W9lEs8O.0.I23CyTXstk1z9rg22guqtARSLAweq';
        const existant = db.prepare('SELECT id FROM users WHERE TRIM(email) = ? COLLATE NOCASE').get(EMAIL_REVIEW);
        if (existant) {
            console.log('[compte_review] deja present (user ' + existant.id + '), rien fait');
        } else {
            const budget = budgetActuelCompetences();
            const base = Math.floor(budget / COMPETENCES.length);
            const competences = {};
            COMPETENCES.forEach(function (cle, i) { competences[cle] = base + (i < budget - base * COMPETENCES.length ? 1 : 0); });
            const dispositions = { disp_adversite: 2, disp_coupeur_de_tetes: 2, disp_dernier_carre: 2, disp_premiers_tours: 2, disp_sang_froid: 2, disp_indoor: 1, disp_rivalite: 1 };
            db.transaction(function () {
                const userId = db.prepare('INSERT INTO users (email, password_hash, ip_inscription, pseudo) VALUES (?, ?, NULL, ?)')
                    .run(EMAIL_REVIEW, HASH_REVIEW, 'Compte Test Stores').lastInsertRowid;
                creerPersonnage(userId, 'joueur', Object.assign({ prenom: 'Alex', nom: 'Martin', age: 22, taille: 185, nationalite: 'France', main: 'droitier' }, competences, dispositions));
                creerPersonnage(userId, 'joueuse', Object.assign({ prenom: 'Lea', nom: 'Martin', age: 21, taille: 172, nationalite: 'France', main: 'droitier' }, competences, dispositions));
                db.prepare("UPDATE players SET statut = 'valide' WHERE user_id = ?").run(userId);
                console.log('[compte_review] cree : user ' + userId + ' (' + EMAIL_REVIEW + '), budget ' + budget + ' points par personnage, 2 personnages valides');
            })();
        }
        db.prepare('UPDATE jeu_etat SET patch_compte_review_20261119 = 1 WHERE id = 1').run();
    }
} catch (err) {
    console.error('[compte_review] echec :', err.message);
}

// Coeurs "Programmer l'inscription" decales par d'anciens changements de calendrier :
// recales a chaque demarrage (sans effet s'il n'y en a aucun), cf. realignerFavoris.
try {
    realignerFavoris();
} catch (err) {
    console.error('[realigner_favoris] echec :', err.message);
}

// Copie de test (MODE_STAGING) : force l'avancement automatique a l'arret a
// CHAQUE demarrage (pas un one-shot - doit toujours regagner sur ce que la
// synchronisation vient de copier depuis la prod, qui elle a saison_lancee=1).
// Garantit que la copie reste figee entre 2 synchronisations : seuls les
// boutons manuels d'Administration peuvent y faire avancer quoi que ce soit.
if (MODE_STAGING) {
    // saison_lancee=0 gele l'avancement auto ; maintenance=0 evite d'heriter d'un
    // etat de maintenance qui aurait ete actif sur la prod au moment de l'instantane
    // (la copie de test est deja protegee par ailleurs : Basic Auth + connexion).
    db.prepare('UPDATE jeu_etat SET saison_lancee = 0, maintenance = 0 WHERE id = 1').run();
    console.log('[staging] copie de test : avancement automatique force a l\'arret, maintenance desactivee.');
}

// Frequence de verification des creneaux (tour/semaine/coupe) : 15 -> 5 minutes
// une premiere fois, puis 5 -> 1 minute le meme jour (2026-09-17, demande
// explicite de l'utilisateur : "je veux juste que les matchs se passent bien a
// l'heure indiquee et pas [quelques] min apres"). Ces verifications sont peu
// couteuses (sortie immediate si rien n'est du), un intervalle court ne pose pas
// de probleme de charge - a 1 minute, le retard perçu devient negligeable sans
// pour autant reecrire le systeme en veritable setTimeout arme sur l'instant
// exact de chaque creneau (bien plus intrusif pour un gain marginal au-dela de
// cette frequence).
const INTERVALLE_VERIFICATION_MS = 60 * 1000;

// Recalcul RETROACTIF de classement_historique (2026-11-03, demande explicite de
// l'utilisateur) apres la correction des baremes du 1er tour (ATP 250/500 et WTA 500 a
// 28/32, patch_points_comme_en_vrai_20261103) : chaque photo hebdomadaire passee est
// refaite avec les points corriges, sur les MEMES entites qu'a l'epoque (un joueur cree
// plus tard n'y apparait pas), tournois de 2 semaines pas encore finis exclus
// (semainePhoto). Meilleur classement, semaines n°1/top 10, badges et Pantheon en
// dependent. Une seule fois (jeu_etat.patch_historique_classement_20261103).
function recalculerHistoriqueClassementRetroactif() {
    const etat = db.prepare('SELECT patch_historique_classement_20261103 AS p FROM jeu_etat WHERE id = 1').get();
    if (etat.p) return;
    const debut = Date.now();
    let rangsModifies = 0, lignes = 0;
    db.transaction(function () {
        ['ATP', 'WTA'].forEach(function (circuit) {
            const semaines = db.prepare('SELECT DISTINCT semaine FROM classement_historique WHERE circuit = ? ORDER BY semaine').all(circuit).map(function (r) { return r.semaine; });
            semaines.forEach(function (semaine) {
                const anciens = new Map(db.prepare('SELECT cle, rang FROM classement_historique WHERE circuit = ? AND semaine = ?').all(circuit, semaine).map(function (r) { return [r.cle, r.rang]; }));
                const liste = calculerClassementGlobal(circuit, semaine - FENETRE_LIVE, semaine, semaine).filter(function (j) { return anciens.has(j.cle); });
                const vus = new Set(liste.map(function (j) { return j.cle; }));
                // Garde-fou : une entite de l'ancienne photo introuvable aujourd'hui garde sa place en fin de liste.
                anciens.forEach(function (rang, cle) { if (!vus.has(cle)) liste.push({ cle: cle }); });
                db.prepare('DELETE FROM classement_historique WHERE circuit = ? AND semaine = ?').run(circuit, semaine);
                const ins = db.prepare('INSERT INTO classement_historique (circuit, cle, semaine, rang) VALUES (?, ?, ?, ?)');
                liste.forEach(function (j, i) {
                    ins.run(circuit, j.cle, semaine, i + 1);
                    lignes++;
                    if (anciens.get(j.cle) !== i + 1) rangsModifies++;
                });
            });
        });
        db.prepare('UPDATE jeu_etat SET patch_historique_classement_20261103 = 1 WHERE id = 1').run();
    })();
    invaliderCachesLourds();
    console.log('[patch_historique_classement_20261103] ' + lignes + ' rangs recalcules, ' + rangsModifies + ' modifies (' + (Date.now() - debut) + ' ms)');
}
try { recalculerHistoriqueClassementRetroactif(); } catch (e) { console.error('[patch_historique_classement_20261103] echec :', e); }

verifierAvancementAuto();
const intervalleSemaine = setInterval(verifierAvancementAuto, INTERVALLE_VERIFICATION_MS);

verifierAvancementTourAuto();
const intervalleTour = setInterval(verifierAvancementTourAuto, INTERVALLE_VERIFICATION_MS);

verifierAvancementTourCoupeAuto();
const intervalleTourCoupe = setInterval(verifierAvancementTourCoupeAuto, INTERVALLE_VERIFICATION_MS);

// Arret propre du processus (2026-09-11, pour la synchronisation prod -> copie de
// test, apres un fetch()). Cause isolee et reproduite hors de ce fichier : sur
// Windows, un process.exit() appele immediatement apres un fetch() (undici) plante
// sur une assertion libuv ("!(handle->flags & UV_HANDLE_CLOSING)") - le nettoyage
// interne du client HTTP d'undici n'a pas fini de fermer ses handles. Un court
// delai avant de sortir suffit a laisser ce nettoyage se terminer (verifie : sans
// delai -> crash systematique ; avec 50ms -> sortie propre, code 0). Coupe aussi
// les 3 minuteries + le serveur HTTP au passage, par hygiene (n'est pas la cause du
// crash, mais evite de laisser tourner des planificateurs inutiles pendant le
// court delai avant la sortie).
function arreterProprement(codeSortie) {
    clearInterval(intervalleSemaine);
    clearInterval(intervalleTour);
    clearInterval(intervalleTourCoupe);
    serveurHttp.close(function () {});
    setTimeout(function () { process.exit(codeSortie); }, 300).unref();
}
