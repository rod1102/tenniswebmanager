'use strict';
/*
 * Forum du jeu relie a Discord (2026-12-17, demande explicite de l'utilisateur),
 * visible uniquement dans la refonte (/abcef/forum.html).
 *
 * - Discord -> jeu : les salons choisis par l'admin sont lus par un bot (API REST) et
 *   recopies dans forum_messages. Pas de connexion permanente : un salon est relu quand
 *   quelqu'un le regarde (au plus toutes les 4 s), et tous les salons toutes les 2 min.
 *   Les 100 derniers messages sont compares a chaque lecture, donc les modifications et
 *   suppressions faites sur Discord suivent aussi.
 * - jeu -> Discord : un webhook par salon, avec le pseudo du coach et l'avatar de son joueur.
 *   Aucune mention n'est jamais declenchee (allowed_mentions vide).
 * - Salon texte = une conversation ; salon « forum » = une conversation par sujet.
 *
 * Reglage : variable DISCORD_BOT_TOKEN (Railway). Sans elle, le forum affiche qu'il n'est
 * pas encore ouvert. Le jeton et les webhooks ne sont jamais renvoyes au navigateur.
 */

const API = process.env.DISCORD_API_TEST || 'https://discord.com/api/v10';
const JETON = (process.env.DISCORD_BOT_TOKEN || '').trim();
const CDN = 'https://cdn.discordapp.com';
// Voir les salons, gerer les messages, lire l'historique, gerer les webhooks
const PERMISSIONS = String(1024 + 8192 + 65536 + 536870912);
const TYPES_LISIBLES = [0, 19, 20, 23]; // message, reponse, commandes ; le reste = messages systeme
const LONGUEUR_MAX = 1500;
const PAR_PAGE = 50;
const FRAICHEUR_MS = 4000;

const heureDe = id => Number(BigInt(id) >> 22n) + 1420070400000;
const idValide = id => /^\d{15,21}$/.test(String(id || ''));

module.exports = function (app, db, outils) {
    const { estAdmin, siteUrl } = outils;

    db.exec(`
        CREATE TABLE IF NOT EXISTS forum_salons (
            id TEXT PRIMARY KEY, serveur_id TEXT, nom TEXT NOT NULL, genre TEXT NOT NULL,
            position INTEGER DEFAULT 0, actif INTEGER DEFAULT 1, tags TEXT, tag_requis INTEGER DEFAULT 0,
            webhook_id TEXT, webhook_jeton TEXT
        );
        CREATE TABLE IF NOT EXISTS forum_sujets (
            id TEXT PRIMARY KEY, salon_id TEXT NOT NULL, titre TEXT NOT NULL,
            auteur TEXT, user_id INTEGER, epingle INTEGER DEFAULT 0, verrouille INTEGER DEFAULT 0,
            supprime INTEGER DEFAULT 0, dernier_id TEXT, nb INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_forum_sujets ON forum_sujets(salon_id);
        CREATE TABLE IF NOT EXISTS forum_messages (
            id TEXT PRIMARY KEY, conv_id TEXT NOT NULL, user_id INTEGER, auteur TEXT NOT NULL, avatar TEXT,
            contenu TEXT, pieces TEXT, reponse_a TEXT, modifie INTEGER DEFAULT 0, supprime INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_forum_messages ON forum_messages(conv_id, CAST(id AS INTEGER));
        CREATE TABLE IF NOT EXISTS forum_lectures (
            user_id INTEGER NOT NULL, conv_id TEXT NOT NULL, dernier_id TEXT NOT NULL, PRIMARY KEY (user_id, conv_id)
        );
        CREATE TABLE IF NOT EXISTS forum_bloques (user_id INTEGER PRIMARY KEY, date TEXT DEFAULT CURRENT_TIMESTAMP);
    `);

    // categorie Discord du salon (pour ranger les salons comme sur Discord), ajoutee le 2026-12-17
    ['categorie TEXT', 'categorie_pos INTEGER'].forEach(c => { try { db.exec('ALTER TABLE forum_salons ADD COLUMN ' + c); } catch (e) { /* deja la */ } });

    // ---------- appels a Discord ----------
    class ErreurDiscord extends Error {
        constructor(statut, corps) { super('Discord ' + statut + ' ' + ((corps && corps.message) || '')); this.statut = statut; this.code = corps && corps.code; }
    }
    const attendre = ms => new Promise(r => setTimeout(r, ms));
    async function discord(methode, chemin, corps, sansJeton) {
        for (let essai = 0; ; essai++) {
            const rep = await fetch(API + chemin, {
                method: methode,
                headers: Object.assign({ 'User-Agent': 'DiscordBot (forum, 1.0)' }, sansJeton ? {} : { Authorization: 'Bot ' + JETON },
                    corps ? { 'Content-Type': 'application/json' } : {}),
                body: corps ? JSON.stringify(corps) : undefined,
                signal: AbortSignal.timeout(10000)
            });
            const donnees = rep.status === 204 ? null : await rep.json().catch(() => null);
            if (rep.ok) return donnees;
            const pause = rep.status === 429 ? Number(donnees && donnees.retry_after) || 1 : 0;
            if (pause && pause <= 5 && essai < 2) { await attendre(pause * 1000 + 50); continue; }
            throw new ErreurDiscord(rep.status, donnees);
        }
    }

    // ---------- Discord -> base ----------
    const q = {
        salon: db.prepare('SELECT * FROM forum_salons WHERE id = ? AND actif = 1'),
        sujet: db.prepare('SELECT s.* FROM forum_sujets s JOIN forum_salons c ON c.id = s.salon_id AND c.actif = 1 WHERE s.id = ? AND s.supprime = 0'),
        message: db.prepare('SELECT * FROM forum_messages WHERE id = ? AND supprime = 0'),
        // un message ecrit depuis le jeu garde son auteur (user_id) quand il revient par Discord
        garder: db.prepare(`INSERT INTO forum_messages (id, conv_id, auteur, avatar, contenu, pieces, reponse_a, modifie)
            VALUES (@id, @conv, @auteur, @avatar, @contenu, @pieces, @reponse, @modifie)
            ON CONFLICT(id) DO UPDATE SET pieces = excluded.pieces, modifie = excluded.modifie, supprime = 0,
                auteur = CASE WHEN user_id IS NULL THEN excluded.auteur ELSE auteur END,
                avatar = CASE WHEN user_id IS NULL THEN excluded.avatar ELSE avatar END,
                contenu = CASE WHEN user_id IS NULL THEN excluded.contenu ELSE contenu END`),
        effacer: db.prepare("UPDATE forum_messages SET supprime = 1, contenu = NULL, pieces = NULL WHERE id = ?"),
        depuis: db.prepare('SELECT id FROM forum_messages WHERE conv_id = ? AND supprime = 0 AND CAST(id AS INTEGER) >= CAST(? AS INTEGER)')
    };

    function avatarDiscord(m) {
        const a = m.author || {};
        if (a.avatar) return `${CDN}/avatars/${a.id}/${a.avatar}.webp?size=80`;
        return `${CDN}/embed/avatars/${idValide(a.id) ? Number((BigInt(a.id) >> 22n) % 6n) : 0}.png`;
    }
    const MEDIAS_INTEGRES = ['gifv', 'image'];
    function texteLisible(m, salons) {
        let t = String(m.content || '');
        (m.mentions || []).forEach(u => { t = t.replace(new RegExp('<@!?' + u.id + '>', 'g'), () => '@' + ((u.member && u.member.nick) || u.global_name || u.username)); });
        t = t.replace(/<@&\d+>/g, '@rôle').replace(/<@!?\d+>/g, '@membre');
        t = t.replace(/<#(\d+)>/g, (x, id) => '#' + (salons[id] || 'salon'));
        t = t.replace(/<t:(\d+)(?::\w)?>/g, (x, s) => new Date(Number(s) * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'medium', timeStyle: 'short' }));
        // un lien seul vers un GIF (Tenor, Giphy...) : Discord n'affiche que le GIF, on fait pareil
        if ((m.embeds || []).some(e => MEDIAS_INTEGRES.includes(e.type) && e.url === t.trim())) t = '';
        if (!t) (m.embeds || []).forEach(e => { if (!MEDIAS_INTEGRES.includes(e.type)) t += [e.title, e.description].filter(Boolean).join('\n') + '\n'; });
        return t.trim();
    }
    function pieces(m) {
        const l = (m.attachments || []).map(a => {
            const type = a.content_type || '';
            return { url: a.url, nom: a.filename, image: /^image\/(png|jpe?g|gif|webp)/.test(type), video: /^video\/(mp4|webm|quicktime)/.test(type) || /\.(mp4|webm|mov)$/i.test(a.filename || '') };
        });
        // GIF animes (Tenor, Giphy) et images collees en lien
        (m.embeds || []).forEach(e => {
            const v = e.type === 'gifv' && e.video && (e.video.url || e.video.proxy_url);
            const i = e.type === 'image' && ((e.image && e.image.url) || (e.thumbnail && e.thumbnail.url));
            if (v && /^https:\/\//.test(v)) l.push({ url: v, nom: 'GIF', video: true, gif: true });
            else if (i && /^https:\/\//.test(i)) l.push({ url: i, nom: 'Image', image: true });
        });
        (m.sticker_items || []).forEach(s => { if (s.format_type !== 3) l.push({ url: `${CDN}/stickers/${s.id}.png`, nom: s.name, image: true }); });
        return l.length ? JSON.stringify(l) : null;
    }
    function enregistrer(conv, liste) {
        const noms = Object.fromEntries(db.prepare('SELECT id, nom FROM forum_salons').all().map(s => [s.id, s.nom]));
        db.transaction(() => liste.forEach(m => {
            if (!TYPES_LISIBLES.includes(m.type)) return;
            q.garder.run({
                id: m.id, conv, avatar: avatarDiscord(m), contenu: texteLisible(m, noms), pieces: pieces(m),
                auteur: (m.member && m.member.nick) || (m.author && (m.author.global_name || m.author.username)) || 'Discord',
                reponse: (m.type === 19 && m.message_reference && m.message_reference.message_id) || null,
                modifie: m.edited_timestamp ? 1 : 0
            });
        }))();
    }

    const etatLecture = new Map(); // conv -> { quand, promesse }
    async function lireConversation(conv) {
        const debut = Date.now();
        const connu = db.prepare('SELECT id FROM forum_messages WHERE conv_id = ? ORDER BY CAST(id AS INTEGER) DESC LIMIT 1').get(conv);
        let page = await discord('GET', `/channels/${conv}/messages?limit=100`);
        const tous = [...page];
        // longue absence : on remonte jusqu'au dernier message deja connu
        for (let i = 0; connu && i < 20 && page.length === 100 && BigInt(page[99].id) > BigInt(connu.id); i++) {
            page = await discord('GET', `/channels/${conv}/messages?limit=100&before=${page[99].id}`);
            tous.push(...page);
        }
        enregistrer(conv, tous);
        // supprimes sur Discord : connus ici, absents de ce que Discord vient de renvoyer
        const vus = new Set(tous.map(m => m.id));
        const borne = page.length === 100 ? tous[tous.length - 1].id : '0';
        q.depuis.all(conv, borne).forEach(m => { if (!vus.has(m.id) && heureDe(m.id) < debut - 5000) q.effacer.run(m.id); });
    }
    // Une seule lecture a la fois par conversation, au plus toutes les FRAICHEUR_MS.
    function rafraichir(cle, travail, delai = FRAICHEUR_MS) {
        const e = etatLecture.get(cle);
        if (e && (e.promesse || Date.now() - e.quand < delai)) return e.promesse || Promise.resolve();
        const suivi = { quand: Date.now(), promesse: null };
        suivi.promesse = travail().catch(err => {
            if (err.statut === 404) db.prepare('UPDATE forum_sujets SET supprime = 1 WHERE id = ?').run(cle);
            else console.error('[forum] ' + cle + ' : ' + err.message);
        }).finally(() => { suivi.quand = Date.now(); suivi.promesse = null; });
        etatLecture.set(cle, suivi);
        return suivi.promesse;
    }

    const garderSujet = db.prepare(`INSERT INTO forum_sujets (id, salon_id, titre, epingle, verrouille, dernier_id, nb)
        VALUES (@id, @salon, @titre, @epingle, @verrouille, @dernier, @nb)
        ON CONFLICT(id) DO UPDATE SET titre = excluded.titre, epingle = excluded.epingle, verrouille = excluded.verrouille,
            dernier_id = excluded.dernier_id, nb = excluded.nb, supprime = 0`);
    async function lireSujets(salon) {
        const actifs = (await discord('GET', `/guilds/${salon.serveur_id}/threads/active`)).threads.filter(t => t.parent_id === salon.id);
        const archives = await discord('GET', `/channels/${salon.id}/threads/archived/public?limit=100`);
        const tous = [...actifs, ...archives.threads];
        db.transaction(() => {
            tous.forEach(t => garderSujet.run({
                id: t.id, salon: salon.id, titre: t.name, epingle: (t.flags || 0) & 2 ? 1 : 0,
                verrouille: t.thread_metadata && t.thread_metadata.locked ? 1 : 0, dernier: t.last_message_id || t.id, nb: t.message_count || 0
            }));
            if (!archives.has_more) { // liste complete : ce qui n'y est plus a ete supprime
                const vus = new Set(tous.map(t => t.id));
                db.prepare('SELECT id FROM forum_sujets WHERE salon_id = ? AND supprime = 0').all(salon.id)
                    .forEach(s => { if (!vus.has(s.id) && heureDe(s.id) < Date.now() - 15000) db.prepare('UPDATE forum_sujets SET supprime = 1 WHERE id = ?').run(s.id); });
            }
        })();
        // l'auteur d'un sujet est celui de son premier message (meme identifiant que le sujet)
        const sans = db.prepare('SELECT id FROM forum_sujets WHERE salon_id = ? AND supprime = 0 AND auteur IS NULL ORDER BY CAST(dernier_id AS INTEGER) DESC LIMIT 15').all(salon.id);
        for (const s of sans) {
            const m = await discord('GET', `/channels/${s.id}/messages/${s.id}`).catch(e => { if (e.statut === 404) return null; throw e; });
            if (m) enregistrer(s.id, [m]);
            db.prepare('UPDATE forum_sujets SET auteur = ? WHERE id = ?').run(m ? q.message.get(m.id)?.auteur || 'Discord' : 'Discord', s.id);
        }
    }

    const salonsActifs = () => db.prepare('SELECT * FROM forum_salons WHERE actif = 1 ORDER BY COALESCE(categorie_pos, -1), position, nom').all();
    // Noms, categories et ordre des salons, repris de Discord (les salons sans categorie d'abord, comme sur Discord).
    function trier(liste) {
        const groupes = Object.fromEntries(liste.filter(c => c.type === 4).map(c => [c.id, c]));
        const rang = c => (groupes[c.parent_id] ? groupes[c.parent_id].position : -1);
        return { groupes, salons: liste.filter(c => [0, 5, 15].includes(c.type)).sort((a, b) => rang(a) - rang(b) || a.position - b.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1)) };
    }
    async function ordonner(serveurId) {
        const { groupes, salons } = trier(await discord('GET', `/guilds/${serveurId}/channels`));
        const maj = db.prepare('UPDATE forum_salons SET nom = ?, genre = ?, categorie = ?, categorie_pos = ?, position = ? WHERE id = ?');
        db.transaction(() => salons.forEach((c, i) => {
            const g = groupes[c.parent_id];
            maj.run(c.name, c.type === 15 ? 'forum' : 'texte', g ? g.name : null, g ? g.position : -1, i, c.id);
        }))();
    }
    async function toutRafraichir() {
        for (const g of new Set(salonsActifs().map(s => s.serveur_id))) await rafraichir('structure:' + g, () => ordonner(g), 600000);
        for (const s of salonsActifs()) {
            if (s.genre === 'forum') await rafraichir('liste:' + s.id, () => lireSujets(s));
            else await rafraichir(s.id, () => lireConversation(s.id));
        }
    }
    if (JETON) {
        setTimeout(toutRafraichir, 5000).unref();
        setInterval(toutRafraichir, 120000).unref();
    }

    // ---------- jeu -> Discord ----------
    async function webhook(salon, refaire) {
        if (salon.webhook_id && !refaire) return salon;
        const w = await discord('POST', `/channels/${salon.id}/webhooks`, { name: 'Forum du jeu' });
        db.prepare('UPDATE forum_salons SET webhook_id = ?, webhook_jeton = ? WHERE id = ?').run(w.id, w.token, salon.id);
        return Object.assign({}, salon, { webhook_id: w.id, webhook_jeton: w.token });
    }
    async function parWebhook(salon, methode, suite, corps) {
        let s = await webhook(salon);
        const appel = () => discord(methode, `/webhooks/${s.webhook_id}/${s.webhook_jeton}${suite}`, corps, true);
        try { return await appel(); } catch (e) {
            if (e.code !== 10015 || methode !== 'POST') throw e; // webhook supprime sur Discord : on en refait un
            s = await webhook(salon, true);
            return appel();
        }
    }
    // Discord refuse « discord » et « clyde » dans le nom affiche.
    const nomWebhook = p => (p.replace(/discord/gi, 'disc0rd').replace(/clyde/gi, 'clyd3').trim() || 'Coach').slice(0, 80);

    function coach(userId) {
        const u = db.prepare('SELECT id, pseudo, role FROM users WHERE id = ?').get(userId);
        const j = db.prepare("SELECT photo_avatar, type FROM players WHERE user_id = ? AND statut = 'valide' ORDER BY photo_avatar IS NULL, type").get(userId);
        return {
            id: userId, pseudo: (u && u.pseudo || '').trim(), valide: !!j || !!(u && u.role === 'admin'),
            avatar: j && j.photo_avatar ? '/' + String(j.photo_avatar).replace(/\\/g, '/').replace(/^\/+/, '') : '/icone-' + (j ? j.type : 'joueur') + '.png',
            bloque: !!db.prepare('SELECT 1 FROM forum_bloques WHERE user_id = ?').get(userId)
        };
    }
    function conversation(id) {
        if (!idValide(id)) return null;
        const sujet = q.sujet.get(id);
        if (sujet) return { id, sujet, salon: q.salon.get(sujet.salon_id) };
        const salon = q.salon.get(id);
        return salon && salon.genre !== 'forum' ? { id, salon } : null;
    }

    const envois = new Map(); // anti-inondation : 6 messages par minute et par coach
    function peutEcrire(c) {
        if (!c.pseudo) return 'Choisis d\'abord un pseudo de coach sur ta fiche.';
        if (c.bloque) return 'Tu ne peux plus écrire sur le forum.';
        if (!c.valide) return 'Tu pourras écrire dès que tes joueurs seront validés.';
        return null;
    }
    function tropVite(userId) {
        const l = (envois.get(userId) || []).filter(t => Date.now() - t < 60000);
        if (l.length >= 6) return true;
        l.push(Date.now());
        envois.set(userId, l);
        return false;
    }

    // ---------- routes ----------
    const route = f => async (req, res) => {
        try { await f(req, res); } catch (e) {
            console.error('[forum]', e.message);
            if (res.headersSent) return;
            const droits = e.statut === 403 || e.statut === 401;
            res.status(502).json({ error: droits ? 'Le bot n\'a pas les droits nécessaires sur Discord.' : 'Discord ne répond pas, réessaie dans un instant.' });
        }
    };
    const refuser = (res, statut, error) => { res.status(statut).json({ error }); };
    const reserveAdmin = (req, res) => estAdmin(req.userId) || (refuser(res, 403, 'Réservé à l\'administrateur.'), false);

    function lectures(userId) {
        return Object.fromEntries(db.prepare('SELECT conv_id, dernier_id FROM forum_lectures WHERE user_id = ?').all(userId).map(l => [l.conv_id, l.dernier_id]));
    }
    const nonLu = (lu, conv, dernier) => !!dernier && (!lu[conv] || BigInt(dernier) > BigInt(lu[conv]));

    app.get('/api/forum', route(async (req, res) => {
        const c = coach(req.userId), lu = lectures(req.userId);
        const dernier = db.prepare('SELECT id FROM forum_messages WHERE conv_id = ? AND supprime = 0 ORDER BY CAST(id AS INTEGER) DESC LIMIT 1');
        const salons = salonsActifs().map(s => ({
            id: s.id, nom: s.nom, genre: s.genre, categorie: s.categorie || '',
            nouveau: s.genre === 'forum'
                ? db.prepare('SELECT id, dernier_id FROM forum_sujets WHERE salon_id = ? AND supprime = 0').all(s.id).some(x => nonLu(lu, x.id, x.dernier_id))
                : nonLu(lu, s.id, (dernier.get(s.id) || {}).id)
        }));
        res.json({ ouvert: !!JETON && salons.length > 0, salons, admin: !!estAdmin(req.userId), moi: c.pseudo, refus: peutEcrire(c), max: LONGUEUR_MAX });
    }));

    // « Tout marquer comme vu » : chaque salon et chaque sujet est considere comme lu jusqu'a son dernier message
    app.post('/api/forum/tout-lu', route(async (req, res) => {
        const marquer = db.prepare(`INSERT INTO forum_lectures (user_id, conv_id, dernier_id) VALUES (?, ?, ?)
            ON CONFLICT(user_id, conv_id) DO UPDATE SET dernier_id = excluded.dernier_id
            WHERE CAST(excluded.dernier_id AS INTEGER) > CAST(dernier_id AS INTEGER)`);
        const dernier = db.prepare('SELECT id FROM forum_messages WHERE conv_id = ? AND supprime = 0 ORDER BY CAST(id AS INTEGER) DESC LIMIT 1');
        const sujets = db.prepare('SELECT id, dernier_id FROM forum_sujets WHERE salon_id = ? AND supprime = 0 AND dernier_id IS NOT NULL');
        db.transaction(() => {
            for (const s of salonsActifs()) {
                if (s.genre === 'forum') for (const x of sujets.all(s.id)) marquer.run(req.userId, x.id, x.dernier_id);
                else { const d = dernier.get(s.id); if (d) marquer.run(req.userId, s.id, d.id); }
            }
        })();
        res.json({ success: true });
    }));

    app.get('/api/forum/sujets/:salon', route(async (req, res) => {
        const salon = idValide(req.params.salon) && q.salon.get(req.params.salon);
        if (!salon || salon.genre !== 'forum') return refuser(res, 404, 'Salon introuvable.');
        const connus = db.prepare('SELECT COUNT(*) n FROM forum_sujets WHERE salon_id = ?').get(salon.id).n;
        const lecture = JETON ? rafraichir('liste:' + salon.id, () => lireSujets(salon), 10000) : null;
        if (!connus) await lecture;
        const lu = lectures(req.userId);
        res.json({
            sujets: db.prepare('SELECT * FROM forum_sujets WHERE salon_id = ? AND supprime = 0 ORDER BY epingle DESC, CAST(dernier_id AS INTEGER) DESC LIMIT 200').all(salon.id)
                .map(s => ({ id: s.id, titre: s.titre, auteur: s.auteur, epingle: !!s.epingle, verrouille: !!s.verrouille, reponses: s.nb, date: heureDe(s.dernier_id || s.id), nouveau: nonLu(lu, s.id, s.dernier_id) }))
        });
    }));

    function presenter(m, moi, admin) {
        const r = m.reponse_a && q.message.get(m.reponse_a);
        return {
            id: m.id, date: heureDe(m.id), auteur: m.auteur, avatar: m.avatar, texte: m.contenu || '', coach: m.user_id || null,
            modifie: !!m.modifie, supprimable: admin || (!!m.user_id && m.user_id === moi),
            pieces: m.pieces ? JSON.parse(m.pieces).map((p, i) => ({ url: `/api/forum/piece/${m.id}/${i}`, nom: p.nom, image: p.image, video: !!p.video || /\.(mp4|webm|mov)$/i.test(p.nom || ""), gif: !!p.gif })) : [],
            reponse: m.reponse_a ? (r ? { id: r.id, auteur: r.auteur, texte: (r.contenu || 'Image').slice(0, 140) } : { auteur: '', texte: 'Message supprimé' }) : null
        };
    }
    app.get('/api/forum/messages/:conv', route(async (req, res) => {
        const c = conversation(req.params.conv);
        if (!c) return refuser(res, 404, 'Conversation introuvable.');
        const avant = idValide(req.query.avant) ? String(req.query.avant) : null;
        const lire = () => db.prepare(`SELECT * FROM forum_messages WHERE conv_id = ? AND supprime = 0 ${avant ? 'AND CAST(id AS INTEGER) < CAST(? AS INTEGER)' : ''}
            ORDER BY CAST(id AS INTEGER) DESC LIMIT ${PAR_PAGE + 1}`).all(...(avant ? [c.id, avant] : [c.id]));
        let liste = lire();
        if (JETON && !avant) {
            const lecture = rafraichir(c.id, () => lireConversation(c.id));
            if (liste.length < 2 || req.query.frais) { await lecture; liste = lire(); }
        } else if (JETON && liste.length <= PAR_PAGE) { // plus ancien que notre copie : on le demande a Discord
            enregistrer(c.id, await discord('GET', `/channels/${c.id}/messages?limit=100&before=${avant}`));
            liste = lire();
        }
        const encore = liste.length > PAR_PAGE;
        liste = liste.slice(0, PAR_PAGE);
        // jusqu'au dernier message du sujet selon Discord, meme s'il a ete supprime depuis
        const fin = [liste[0] && liste[0].id, c.sujet && c.sujet.dernier_id].filter(Boolean).sort((a, b) => (BigInt(a) < BigInt(b) ? 1 : -1))[0];
        if (!avant && fin) {
            db.prepare(`INSERT INTO forum_lectures (user_id, conv_id, dernier_id) VALUES (?, ?, ?)
                ON CONFLICT(user_id, conv_id) DO UPDATE SET dernier_id = excluded.dernier_id
                WHERE CAST(excluded.dernier_id AS INTEGER) > CAST(dernier_id AS INTEGER)`).run(req.userId, c.id, fin);
        }
        const admin = !!estAdmin(req.userId);
        res.json({
            titre: c.sujet ? c.sujet.titre : c.salon.nom, salon: c.salon.id, verrouille: !!(c.sujet && c.sujet.verrouille), encore,
            messages: liste.reverse().map(m => presenter(m, req.userId, admin))
        });
    }));

    // Les liens des images Discord expirent au bout d'un jour : on les renouvelle a la demande.
    app.get('/api/forum/piece/:id/:n', route(async (req, res) => {
        const m = idValide(req.params.id) && q.message.get(req.params.id);
        const p = m && conversation(m.conv_id) && m.pieces && JSON.parse(m.pieces)[Number(req.params.n)];
        if (!p) return res.status(404).end();
        let url = p.url;
        const expire = /[?&]ex=([0-9a-f]+)/.exec(url);
        if (expire && parseInt(expire[1], 16) * 1000 < Date.now() + 60000) {
            const r = await discord('POST', '/attachments/refresh-urls', { attachment_urls: [url] });
            url = r.refreshed_urls[0].refreshed;
            const l = JSON.parse(m.pieces);
            l[Number(req.params.n)].url = url;
            db.prepare('UPDATE forum_messages SET pieces = ? WHERE id = ?').run(JSON.stringify(l), m.id);
        }
        res.set('Cache-Control', 'private, max-age=600').redirect(302, url);
    }));

    async function publier(req, res, salon, fil, titre) {
        const c = coach(req.userId), refus = peutEcrire(c);
        if (refus) return refuser(res, 403, refus);
        const texte = String((req.body && req.body.texte) || '').trim();
        if (!texte) return refuser(res, 400, 'Écris un message.');
        if (texte.length > LONGUEUR_MAX) return refuser(res, 400, `${LONGUEUR_MAX} caractères maximum.`);
        if (tropVite(req.userId)) return refuser(res, 429, 'Doucement ! Attends une minute avant d\'écrire encore.');
        const conv = fil || salon.id;
        const cite = idValide(req.body.reponse) ? q.message.get(String(req.body.reponse)) : null;
        const reponse = cite && cite.conv_id === conv ? cite : null;
        // Discord ne permet pas a un webhook de « repondre » : on cite le message.
        const citation = reponse ? `> **${reponse.auteur}** : ${(reponse.contenu || 'image').replace(/\s+/g, ' ').slice(0, 120)}\n` : '';
        const corps = { content: citation + texte, username: nomWebhook(c.pseudo), allowed_mentions: { parse: [] } };
        if (/^https:/.test(siteUrl)) corps.avatar_url = siteUrl + c.avatar;
        if (titre) {
            corps.thread_name = titre;
            if (salon.tag_requis) { const t = JSON.parse(salon.tags || '[]'); if (t.length) corps.applied_tags = [t[0]]; }
        }
        const m = await parWebhook(salon, 'POST', '?wait=true' + (fil ? '&thread_id=' + fil : ''), corps);
        const cible = titre ? m.channel_id : conv;
        db.transaction(() => {
            if (titre) db.prepare(`INSERT INTO forum_sujets (id, salon_id, titre, auteur, user_id, dernier_id, nb) VALUES (?, ?, ?, ?, ?, ?, 0)
                ON CONFLICT(id) DO UPDATE SET auteur = excluded.auteur, user_id = excluded.user_id`).run(cible, salon.id, titre, c.pseudo, c.id, m.id);
            else if (fil) db.prepare('UPDATE forum_sujets SET dernier_id = ?, nb = nb + 1 WHERE id = ?').run(m.id, fil);
            db.prepare(`INSERT INTO forum_messages (id, conv_id, user_id, auteur, avatar, contenu, reponse_a) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET user_id = excluded.user_id, auteur = excluded.auteur, avatar = excluded.avatar, contenu = excluded.contenu, reponse_a = excluded.reponse_a`)
                .run(m.id, cible, c.id, c.pseudo, c.avatar, texte, reponse ? reponse.id : null);
        })();
        res.json({ success: true, id: m.id, conversation: cible });
    }
    app.post('/api/forum/messages/:conv', route(async (req, res) => {
        const c = conversation(req.params.conv);
        if (!c || !JETON) return refuser(res, 404, 'Conversation introuvable.');
        if (c.sujet && c.sujet.verrouille) return refuser(res, 403, 'Ce sujet est fermé.');
        await publier(req, res, c.salon, c.sujet ? c.id : null);
    }));
    app.post('/api/forum/sujets/:salon', route(async (req, res) => {
        const salon = idValide(req.params.salon) && q.salon.get(req.params.salon);
        if (!salon || salon.genre !== 'forum' || !JETON) return refuser(res, 404, 'Salon introuvable.');
        const titre = String((req.body && req.body.titre) || '').replace(/\s+/g, ' ').trim();
        if (!titre || titre.length > 100) return refuser(res, 400, 'Donne un titre de 100 caractères maximum.');
        await publier(req, res, salon, null, titre);
    }));

    app.delete('/api/forum/messages/:id', route(async (req, res) => {
        const m = idValide(req.params.id) && q.message.get(req.params.id);
        const c = m && conversation(m.conv_id);
        if (!c) return refuser(res, 404, 'Message introuvable.');
        if (m.user_id !== req.userId && !estAdmin(req.userId)) return refuser(res, 403, 'Ce message n\'est pas le tien.');
        await discord('DELETE', `/channels/${c.id}/messages/${m.id}`).catch(e => { if (e.statut !== 404) throw e; });
        q.effacer.run(m.id);
        res.json({ success: true });
    }));

    // ---------- reglages (admin) ----------
    app.get('/api/admin/forum', route(async (req, res) => {
        if (!reserveAdmin(req, res)) return;
        const bloques = db.prepare('SELECT b.user_id AS id, u.pseudo FROM forum_bloques b JOIN users u ON u.id = b.user_id').all();
        if (!JETON) return res.json({ jeton: false, bloques });
        let appli;
        try { appli = await discord('GET', '/applications/@me'); } catch (e) {
            if (e.statut === 401) return res.json({ jeton: true, refuse: true, bloques });
            throw e;
        }
        const invitation = `https://discord.com/oauth2/authorize?client_id=${appli.id}&scope=bot&permissions=${PERMISSIONS}`;
        const contenu = !!((appli.flags || 0) & ((1 << 18) | (1 << 19)));
        const actifs = new Set(salonsActifs().map(s => s.id));
        const serveurs = await discord('GET', '/users/@me/guilds');
        const salons = [];
        for (const g of serveurs) {
            const { groupes, salons: liste } = trier(await discord('GET', `/guilds/${g.id}/channels`));
            // prive = @everyone (meme identifiant que le serveur) n'a pas le droit de voir le salon
            const cache = c => (c.permission_overwrites || []).some(o => o.id === g.id && BigInt(o.deny) & 1024n);
            liste.forEach(c => salons.push({ id: c.id, nom: c.name, genre: c.type === 15 ? 'forum' : 'texte', serveur: g.name, groupe: groupes[c.parent_id]?.name || '', prive: cache(c), actif: actifs.has(c.id) }));
        }
        res.json({ jeton: true, invitation, contenu, serveurs: serveurs.map(g => g.name), salons, bloques });
    }));
    app.post('/api/admin/forum', route(async (req, res) => {
        if (!reserveAdmin(req, res)) return;
        const voulus = ((req.body && req.body.salons) || []).map(String).filter(idValide).slice(0, 80);
        const details = [];
        for (const id of voulus) {
            const c = await discord('GET', '/channels/' + id);
            if (![0, 5, 15].includes(c.type)) continue;
            await discord('GET', `/channels/${id}/messages?limit=1`).catch(e => { if (c.type !== 15) throw e; });
            details.push(c);
        }
        db.transaction(() => {
            db.prepare('UPDATE forum_salons SET actif = 0').run();
            details.forEach((c, i) => db.prepare(`INSERT INTO forum_salons (id, serveur_id, nom, genre, position, actif, tags, tag_requis) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
                ON CONFLICT(id) DO UPDATE SET nom = excluded.nom, genre = excluded.genre, position = excluded.position, actif = 1, tags = excluded.tags, tag_requis = excluded.tag_requis`)
                .run(c.id, c.guild_id, c.name, c.type === 15 ? 'forum' : 'texte', i, JSON.stringify((c.available_tags || []).filter(t => !t.moderated).map(t => t.id)), (c.flags || 0) & 16 ? 1 : 0));
        })();
        for (const g of new Set(details.map(c => c.guild_id))) await ordonner(g);
        toutRafraichir();
        res.json({ success: true, nombre: details.length });
    }));
    app.post('/api/admin/forum/bloquer', route(async (req, res) => {
        if (!reserveAdmin(req, res)) return;
        const id = Number(req.body && req.body.userId);
        if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id) || estAdmin(id)) return refuser(res, 400, 'Ce coach ne peut pas être bloqué.');
        if (req.body.bloquer) db.prepare('INSERT OR IGNORE INTO forum_bloques (user_id) VALUES (?)').run(id);
        else db.prepare('DELETE FROM forum_bloques WHERE user_id = ?').run(id);
        res.json({ success: true });
    }));

    return {
        // compte supprime : ses messages restent dans les conversations, sans son pseudo ni sa photo
        oublier(userId) {
            db.prepare("UPDATE forum_messages SET auteur = 'Compte supprimé', avatar = '/icone-joueur.png' WHERE user_id = ?").run(userId);
            db.prepare("UPDATE forum_sujets SET auteur = 'Compte supprimé' WHERE user_id = ?").run(userId);
            db.prepare('DELETE FROM forum_lectures WHERE user_id = ?').run(userId);
        }
    };
};
