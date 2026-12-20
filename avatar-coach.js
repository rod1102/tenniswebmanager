/*
 * Avatar du coach (2026-12-20, demande explicite de l'utilisateur).
 *
 * Chaque coach peut poser sa propre image des le debut (contrairement aux avatars
 * des joueurs, reserves a l'admin et aux redacteurs). Elle s'affiche sur sa fiche
 * coach, dans le menu de la refonte (/abcef/) et a cote de ses messages du forum
 * (y compris ceux relayes sur Discord par webhook).
 *
 * Chaque image envoyee passe d'abord par un « robot » de verification : Claude
 * (API Anthropic, cle ANTHROPIC_API_KEY dans les variables Railway) regarde l'image
 * et dit si elle est acceptable pour un jeu tout public. Image refusee = fichier
 * supprime aussitot, avec un court motif renvoye au coach.
 * Sans cle (ou si l'API ne repond pas), l'image n'est JAMAIS publiee directement :
 * elle reste « en attente » et l'admin l'accepte ou la refuse sur admin.html.
 *
 * Colonnes users.avatar_coach (image publiee) et users.avatar_coach_attente (image
 * en attente de l'admin), chemins du type /uploads/avatars-coach/xxx.png.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');

const MODELE_MODERATION = 'claude-opus-5-5';
const TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

const CONSIGNE = `Tu es le modérateur des avatars d'un jeu de gestion de tennis en ligne, tout public (des adolescents y jouent).
Un coach veut utiliser l'image jointe comme photo de profil, visible par tous les joueurs du site et sur le serveur Discord du jeu.
Refuse l'image si elle contient : nudité ou contenu sexuel/suggestif, violence choquante ou gore, symbole haineux ou extrémiste (croix gammée, etc.), insulte ou texte offensant, harcèlement ou moquerie visant une personne, drogue, arme mise en avant de façon menaçante, ou tout autre contenu inapproprié pour un public jeune.
Accepte tout le reste : photos de personnes habillées normalement, joueurs de tennis, animaux, paysages, logos, dessins, mèmes inoffensifs, etc. En cas de doute réel sur un contenu choquant, refuse.
Réponds avec "acceptable" (true/false) et un "motif" très court en français (une phrase, sans décrire le contenu choquant en détail).`;

module.exports = function (app, db, outils) {
    const { estAdmin, dossierDonnees } = outils;
    const DOSSIER = path.join(dossierDonnees, 'uploads', 'avatars-coach');
    fs.mkdirSync(DOSSIER, { recursive: true });

    // colonnes users.avatar_coach / avatar_coach_attente : migrations de database.js

    // Le client Claude n'est cree que si la cle existe (sinon : validation par l'admin).
    let claude = null;
    let formatJson = null;
    if (process.env.ANTHROPIC_API_KEY) {
        const Anthropic = require('@anthropic-ai/sdk');
        claude = new (Anthropic.default || Anthropic)();
        formatJson = require('@anthropic-ai/sdk/helpers/json-schema').jsonSchemaOutputFormat;
    }

    const envoi = multer({
        storage: multer.diskStorage({
            destination: DOSSIER,
            filename: (req, file, cb) => cb(null, Date.now() + '-' + crypto.randomBytes(6).toString('hex') + (TYPES[file.mimetype] || '.img'))
        }),
        // 3 Mo : une image plus lourde depasserait la limite de l'API une fois encodee
        limits: { fileSize: 3 * 1024 * 1024 },
        fileFilter: (req, file, cb) => TYPES[file.mimetype]
            ? cb(null, true)
            // pas de GIF : le robot ne verrait que la 1re image d'un GIF anime
            : cb(new Error('Format non accepté : JPG, PNG ou WebP uniquement.'))
    });

    const effacer = chemin => { if (chemin) fs.unlink(path.join(dossierDonnees, chemin), () => {}); };

    // Verifie le vrai contenu du fichier (pas seulement ce que dit le navigateur).
    function typeReel(fichier) {
        const b = Buffer.alloc(12);
        const fd = fs.openSync(fichier, 'r');
        try { fs.readSync(fd, b, 0, 12, 0); } finally { fs.closeSync(fd); }
        if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
        if (b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
        if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
        return null;
    }

    // { acceptable, motif } si le robot a repondu ; null si pas de cle / panne (=> admin).
    async function verifier(fichier, type) {
        if (!claude) return null;
        try {
            const reponse = await claude.messages.parse({
                model: MODELE_MODERATION,
                max_tokens: 2000,
                output_config: {
                    effort: 'low',
                    format: formatJson({
                        type: 'object',
                        properties: { acceptable: { type: 'boolean' }, motif: { type: 'string' } },
                        required: ['acceptable', 'motif'],
                        additionalProperties: false
                    })
                },
                messages: [{
                    role: 'user',
                    content: [
                        { type: 'image', source: { type: 'base64', media_type: type, data: fs.readFileSync(fichier).toString('base64') } },
                        { type: 'text', text: CONSIGNE }
                    ]
                }]
            });
            // Si Claude refuse lui-meme de traiter l'image, c'est qu'elle pose probleme.
            if (reponse.stop_reason === 'refusal') return { acceptable: false, motif: 'Image jugée inappropriée.' };
            const r = reponse.parsed_output;
            if (!r || typeof r.acceptable !== 'boolean') return null;
            return { acceptable: r.acceptable, motif: String(r.motif || '').slice(0, 200) };
        } catch (e) {
            console.error('[avatar_coach] verification impossible :', e.status || '', e.message);
            return null;
        }
    }

    app.post('/api/coach/avatar', (req, res) => {
        envoi.single('photo')(req, res, async erreur => {
            if (erreur) {
                return res.status(400).json({ error: erreur.code === 'LIMIT_FILE_SIZE' ? 'Image trop lourde (3 Mo maximum).' : erreur.message });
            }
            if (!req.file) return res.status(400).json({ error: 'Aucune image envoyée.' });
            const chemin = '/uploads/avatars-coach/' + req.file.filename;
            try {
                const type = typeReel(req.file.path);
                if (!type) { effacer(chemin); return res.status(400).json({ error: 'Ce fichier n\'est pas une image JPG, PNG ou WebP valide.' }); }
                const avant = db.prepare('SELECT avatar_coach, avatar_coach_attente FROM users WHERE id = ?').get(req.userId);
                if (!avant) { effacer(chemin); return res.status(404).json({ error: 'Compte introuvable.' }); }

                const avis = await verifier(req.file.path, type);
                if (avis && !avis.acceptable) {
                    effacer(chemin);
                    console.log('[avatar_coach] refuse par le robot, user ' + req.userId + ' : ' + avis.motif);
                    return res.status(422).json({ error: 'Image refusée par la vérification automatique' + (avis.motif ? ' : ' + avis.motif : '.') });
                }
                if (avis) {
                    db.prepare('UPDATE users SET avatar_coach = ?, avatar_coach_attente = NULL WHERE id = ?').run(chemin, req.userId);
                    effacer(avant.avatar_coach);
                    effacer(avant.avatar_coach_attente);
                    return res.json({ success: true, avatar: chemin });
                }
                // Pas de robot disponible : en attente de l'admin, l'ancien avatar reste affiche.
                db.prepare('UPDATE users SET avatar_coach_attente = ? WHERE id = ?').run(chemin, req.userId);
                effacer(avant.avatar_coach_attente);
                res.json({ success: true, attente: true });
            } catch (e) {
                console.error(e);
                effacer(chemin);
                res.status(500).json({ error: 'ERREUR : ' + e.message });
            }
        });
    });

    app.delete('/api/coach/avatar', (req, res) => {
        const u = db.prepare('SELECT avatar_coach, avatar_coach_attente FROM users WHERE id = ?').get(req.userId);
        if (!u) return res.status(404).json({ error: 'Compte introuvable.' });
        db.prepare('UPDATE users SET avatar_coach = NULL, avatar_coach_attente = NULL WHERE id = ?').run(req.userId);
        effacer(u.avatar_coach);
        effacer(u.avatar_coach_attente);
        res.json({ success: true });
    });

    // Admin : avatars en attente (pas de robot) + retrait d'un avatar deja publie.
    app.get('/api/admin/avatars-coach', (req, res) => {
        if (!estAdmin(req.userId)) return res.status(403).json({ error: 'Réservé à l\'admin.' });
        res.json({
            success: true,
            robot: !!claude,
            attente: db.prepare('SELECT id, pseudo, avatar_coach AS actuel, avatar_coach_attente AS image FROM users WHERE avatar_coach_attente IS NOT NULL ORDER BY id').all(),
            // avatars deja publies : l'admin peut retirer celui que le robot aurait laisse passer
            publies: db.prepare('SELECT id, pseudo, avatar_coach AS image FROM users WHERE avatar_coach IS NOT NULL ORDER BY pseudo COLLATE NOCASE').all()
        });
    });

    app.post('/api/admin/avatar-coach/:userId', (req, res) => {
        if (!estAdmin(req.userId)) return res.status(403).json({ error: 'Réservé à l\'admin.' });
        const u = db.prepare('SELECT avatar_coach, avatar_coach_attente FROM users WHERE id = ?').get(req.params.userId);
        if (!u) return res.status(404).json({ error: 'Coach introuvable.' });
        const decision = req.body && req.body.decision;
        if (decision === 'accepter' && u.avatar_coach_attente) {
            db.prepare('UPDATE users SET avatar_coach = avatar_coach_attente, avatar_coach_attente = NULL WHERE id = ?').run(req.params.userId);
            effacer(u.avatar_coach);
        } else if (decision === 'refuser') {
            db.prepare('UPDATE users SET avatar_coach_attente = NULL WHERE id = ?').run(req.params.userId);
            effacer(u.avatar_coach_attente);
        } else if (decision === 'retirer') {
            db.prepare('UPDATE users SET avatar_coach = NULL WHERE id = ?').run(req.params.userId);
            effacer(u.avatar_coach);
        } else {
            return res.status(400).json({ error: 'Décision inconnue.' });
        }
        res.json({ success: true });
    });

    return {
        // Suppression de compte : images effacees du disque (anonymiserCompte, server.js).
        oublier(userId) {
            const u = db.prepare('SELECT avatar_coach, avatar_coach_attente FROM users WHERE id = ?').get(userId);
            if (!u) return;
            db.prepare('UPDATE users SET avatar_coach = NULL, avatar_coach_attente = NULL WHERE id = ?').run(userId);
            effacer(u.avatar_coach);
            effacer(u.avatar_coach_attente);
        },
        robotActif: () => !!claude
    };
};
