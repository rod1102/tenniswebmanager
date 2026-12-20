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
 * Conversations propres au site (2026-12-18, demande explicite de l'utilisateur), jamais envoyees sur Discord :
 *   - groupes de nation « France · Coupe Davis » / « France · BJK Cup » : tous les coachs dont le joueur
 *     (ou la joueuse) valide est de cette nation, crees automatiquement (conversation « g<id> ») ;
 *   - messages prives entre deux coachs (conversation « p<id> »). Un robot ne peut pas lire les MP Discord :
 *     le MP vit sur le site, et le destinataire qui a relie son compte Discord (OAuth « identify »,
 *     variable DISCORD_CLIENT_SECRET) recoit une alerte en message prive du bot.
 * Reactions emoji : celles de Discord sont affichees ; celles des coachs sont gardees sur le site avec leur nom,
 * et le bot ajoute l'emoji une fois sur Discord (un bot ne peut reagir qu'une fois par emoji).
 *
 * Reglage : variable DISCORD_BOT_TOKEN (Railway). Sans elle, le forum affiche qu'il n'est
 * pas encore ouvert. Le jeton et les webhooks ne sont jamais renvoyes au navigateur.
 */

const API = process.env.DISCORD_API_TEST || 'https://discord.com/api/v10';
const JETON = (process.env.DISCORD_BOT_TOKEN || '').trim();
const SECRET_OAUTH = (process.env.DISCORD_CLIENT_SECRET || '').trim();
const CDN = 'https://cdn.discordapp.com';
// Voir les salons, gerer les messages, lire l'historique, gerer les webhooks, ajouter des reactions
const PERMISSIONS = String(1024 + 8192 + 65536 + 536870912 + 64);
const TYPES_LISIBLES = [0, 19, 20, 23]; // message, reponse, commandes ; le reste = messages systeme
const LONGUEUR_MAX = 1500;
const PAR_PAGE = 50;
const FRAICHEUR_MS = 4000;

const heureDe = id => Number(BigInt(id) >> 22n) + 1420070400000;
const idValide = id => /^\d{15,21}$/.test(String(id || ''));
const idLocal = id => /^[gp][1-9]\d{0,8}$/.test(String(id || ''));
const EMOJI_PERSO = /^[\w~-]{1,32}:\d{15,21}$/;
const emojiValide = e => typeof e === 'string' && e.length <= 32 && (EMOJI_PERSO.test(e)
    || (/^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\u200d\ufe0f\u20e3#*0-9])+$/u.test(e) && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(e)));

module.exports = function (app, db, outils) {
    const { estAdmin, siteUrl } = outils;
    const { drapeau } = require('./calendrier-tournois'); // drapeau du pays des groupes de nation (2026-12-20)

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
        CREATE TABLE IF NOT EXISTS forum_groupes (id INTEGER PRIMARY KEY AUTOINCREMENT, circuit TEXT NOT NULL, nation TEXT NOT NULL, UNIQUE (circuit, nation));
        CREATE TABLE IF NOT EXISTS forum_mp (id INTEGER PRIMARY KEY AUTOINCREMENT, a INTEGER NOT NULL, b INTEGER NOT NULL, createur INTEGER, UNIQUE (a, b));
        CREATE TABLE IF NOT EXISTS forum_reactions (message_id TEXT NOT NULL, user_id INTEGER NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY (message_id, user_id, emoji));
        CREATE TABLE IF NOT EXISTS forum_comptes (user_id INTEGER PRIMARY KEY, discord_id TEXT NOT NULL UNIQUE, nom TEXT);
    `);

    // categorie Discord du salon (pour ranger les salons comme sur Discord), ajoutee le 2026-12-17
    ['categorie TEXT', 'categorie_pos INTEGER'].forEach(c => { try { db.exec('ALTER TABLE forum_salons ADD COLUMN ' + c); } catch (e) { /* deja la */ } });
    // reactions venues de Discord (JSON), ajoutees le 2026-12-18
    try { db.exec('ALTER TABLE forum_messages ADD COLUMN reactions TEXT'); } catch (e) { /* deja la */ }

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
        garder: db.prepare(`INSERT INTO forum_messages (id, conv_id, auteur, avatar, contenu, pieces, reponse_a, modifie, reactions)
            VALUES (@id, @conv, @auteur, @avatar, @contenu, @pieces, @reponse, @modifie, @reactions)
            ON CONFLICT(id) DO UPDATE SET pieces = excluded.pieces, modifie = excluded.modifie, supprime = 0, reactions = excluded.reactions,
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
                modifie: m.edited_timestamp ? 1 : 0,
                reactions: m.reactions && m.reactions.length ? JSON.stringify(m.reactions.map(r => ({
                    e: r.emoji.id ? `${r.emoji.name || 'emoji'}:${r.emoji.id}` : r.emoji.name, a: !!r.emoji.animated, n: r.count, bot: !!r.me
                }))) : null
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
        const u = db.prepare('SELECT id, pseudo, role, avatar_coach FROM users WHERE id = ?').get(userId);
        const j = db.prepare("SELECT photo_avatar, type FROM players WHERE user_id = ? AND statut = 'valide' ORDER BY photo_avatar IS NULL, type").get(userId);
        return {
            id: userId, pseudo: (u && u.pseudo || '').trim(), valide: !!j || !!(u && u.role === 'admin'),
            // avatar du coach en priorite (avatar-coach.js), sinon celui de son joueur
            avatar: u && u.avatar_coach ? u.avatar_coach : j && j.photo_avatar ? '/' + String(j.photo_avatar).replace(/\\/g, '/').replace(/^\/+/, '') : '/icone-' + (j ? j.type : 'joueur') + '.png',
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

    // ---------- conversations du site (groupes de nation, messages prives) ----------
    const CIRCUITS = { joueur: { circuit: 'atp', coupe: 'Coupe Davis' }, joueuse: { circuit: 'wta', coupe: 'BJK Cup' } };
    const nomGroupe = g => `${g.nation} · ${g.circuit === 'atp' ? 'Coupe Davis' : 'BJK Cup'}`;
    // Les groupes d'un coach : un par joueur valide (nation du joueur ATP, nation de la joueuse WTA).
    function groupesDe(userId) {
        return db.prepare("SELECT DISTINCT type, nationalite FROM players WHERE user_id = ? AND statut = 'valide' AND nationalite IS NOT NULL AND nationalite != ''").all(userId)
            .filter(p => CIRCUITS[p.type]).map(p => {
                const circuit = CIRCUITS[p.type].circuit;
                db.prepare('INSERT OR IGNORE INTO forum_groupes (circuit, nation) VALUES (?, ?)').run(circuit, p.nationalite);
                return db.prepare('SELECT * FROM forum_groupes WHERE circuit = ? AND nation = ?').get(circuit, p.nationalite);
            }).sort((a, b) => a.circuit.localeCompare(b.circuit));
    }
    const membresGroupe = g => db.prepare(`SELECT DISTINCT u.id, u.pseudo FROM players p JOIN users u ON u.id = p.user_id
        WHERE p.type = ? AND p.nationalite = ? AND p.statut = 'valide' AND COALESCE(u.supprime, 0) = 0 AND u.pseudo IS NOT NULL AND u.pseudo != '' ORDER BY u.pseudo COLLATE NOCASE`).all(g.circuit === 'atp' ? 'joueur' : 'joueuse', g.nation);
    const pseudoDe = id => ((db.prepare('SELECT pseudo FROM users WHERE id = ?').get(id) || {}).pseudo || '').trim() || 'Compte supprimé';
    function mpDe(userId) {
        return db.prepare(`SELECT m.*, (SELECT id FROM forum_messages WHERE conv_id = 'p' || m.id AND supprime = 0 ORDER BY CAST(id AS INTEGER) DESC LIMIT 1) AS dernier
            FROM forum_mp m WHERE (m.a = ? OR m.b = ?)`).all(userId, userId)
            .filter(m => m.dernier || m.createur === userId)
            .sort((x, y) => (BigInt(y.dernier || 0) > BigInt(x.dernier || 0) ? 1 : -1));
    }
    // Conversation du site, seulement si le coach y a acces.
    function conversationLocale(id, userId) {
        if (!idLocal(id)) return null;
        const n = Number(id.slice(1));
        if (id[0] === 'g') {
            const g = db.prepare('SELECT * FROM forum_groupes WHERE id = ?').get(n);
            if (!g || !groupesDe(userId).some(x => x.id === g.id)) return null;
            return { id, local: 'groupe', titre: nomGroupe(g), membres: membresGroupe(g).map(m => m.pseudo) };
        }
        const m = db.prepare('SELECT * FROM forum_mp WHERE id = ?').get(n);
        if (!m || (m.a !== userId && m.b !== userId)) return null;
        const autre = m.a === userId ? m.b : m.a;
        return { id, local: 'mp', titre: pseudoDe(autre), autre };
    }
    // Discord ou site : la conversation que ce coach a le droit de lire
    const acces = (id, userId) => conversationLocale(String(id || ''), userId) || conversation(id);

    // identifiants au format Discord (date dans les bits de poids fort) : tri et heure comme les autres messages
    let dernierLocal = 0n;
    function nouvelId() {
        let id = (BigInt(Date.now() - 1420070400000) << 22n) | (31n << 17n);
        if (id <= dernierLocal) id = dernierLocal + 1n;
        dernierLocal = id;
        return String(id);
    }

    // ---------- compte Discord relie (alertes de messages prives) ----------
    let idAppli = null;
    async function applicationId() {
        if (!idAppli) idAppli = (await discord('GET', '/applications/@me')).id;
        return idAppli;
    }
    const alertes = new Map(); // conv:destinataire -> date de la derniere alerte
    const sansMarkdown = s => String(s).replace(/[*_~`|>\\]/g, '');
    async function alerterMp(conv, destinataire, pseudo, origine, dejaNonLu) {
        const compte = db.prepare('SELECT discord_id FROM forum_comptes WHERE user_id = ?').get(destinataire);
        if (!compte || !JETON || dejaNonLu) return;
        const cle = conv + ':' + destinataire;
        if (Date.now() - (alertes.get(cle) || 0) < 600000) return; // au plus une alerte toutes les 10 min par conversation
        alertes.set(cle, Date.now());
        try {
            const dm = await discord('POST', '/users/@me/channels', { recipient_id: compte.discord_id });
            await discord('POST', `/channels/${dm.id}/messages`, {
                content: `📩 **${sansMarkdown(pseudo)}** t'a envoyé un message privé sur Tennis Web Manager.\n${origine}/abcef/forum.html#salon/${conv}`,
                allowed_mentions: { parse: [] }
            });
        } catch (e) { console.error('[forum] alerte MP : ' + e.message); } // MP fermes cote Discord : tant pis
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
    const marquerLu = db.prepare(`INSERT INTO forum_lectures (user_id, conv_id, dernier_id) VALUES (?, ?, ?)
        ON CONFLICT(user_id, conv_id) DO UPDATE SET dernier_id = excluded.dernier_id
        WHERE CAST(excluded.dernier_id AS INTEGER) > CAST(dernier_id AS INTEGER)`);
    const marquerCommeLu = (userId, conv, id) => marquerLu.run(userId, conv, id);
    const nonLu = (lu, conv, dernier) => !!dernier && (!lu[conv] || BigInt(dernier) > BigInt(lu[conv]));

    app.get('/api/forum', route(async (req, res) => {
        const c = coach(req.userId), lu = lectures(req.userId);
        const dernier = db.prepare('SELECT id FROM forum_messages WHERE conv_id = ? AND supprime = 0 ORDER BY CAST(id AS INTEGER) DESC LIMIT 1');
        const discordiens = salonsActifs().map(s => ({
            id: s.id, nom: s.nom, genre: s.genre, categorie: s.categorie || '',
            nouveau: s.genre === 'forum'
                ? db.prepare('SELECT id, dernier_id FROM forum_sujets WHERE salon_id = ? AND supprime = 0').all(s.id).some(x => nonLu(lu, x.id, x.dernier_id))
                : nonLu(lu, s.id, (dernier.get(s.id) || {}).id)
        }));
        // les conversations du site d'abord : equipes nationales, puis messages prives
        const locales = [
            ...groupesDe(req.userId).map(g => ({ id: 'g' + g.id, nom: nomGroupe(g), genre: 'groupe', drapeau: drapeau(g.nation) || null, circuit: g.circuit, categorie: 'Équipes nationales', nouveau: nonLu(lu, 'g' + g.id, (dernier.get('g' + g.id) || {}).id) })),
            ...mpDe(req.userId).map(m => ({ id: 'p' + m.id, nom: pseudoDe(m.a === req.userId ? m.b : m.a), genre: 'mp', categorie: 'Messages privés', nouveau: nonLu(lu, 'p' + m.id, m.dernier) }))
        ];
        const compte = db.prepare('SELECT nom FROM forum_comptes WHERE user_id = ?').get(req.userId);
        res.json({
            ouvert: (!!JETON && discordiens.length > 0) || locales.length > 0, salons: [...locales, ...discordiens], admin: !!estAdmin(req.userId), moi: c.pseudo, refus: peutEcrire(c), max: LONGUEUR_MAX,
            discord: { possible: !!(JETON && SECRET_OAUTH), relie: compte ? compte.nom : null }
        });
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
            [...groupesDe(req.userId).map(g => 'g' + g.id), ...mpDe(req.userId).map(m => 'p' + m.id)]
                .forEach(id => { const d = dernier.get(id); if (d) marquer.run(req.userId, id, d.id); });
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

    const reactionsSite = db.prepare('SELECT r.emoji, r.user_id, u.pseudo FROM forum_reactions r LEFT JOIN users u ON u.id = r.user_id WHERE r.message_id = ? ORDER BY r.rowid');
    // Reactions affichees : celles de Discord (sans celle du bot, qui represente les coachs du site) + celles des coachs.
    function reactionsDe(m, moi) {
        const liste = [], par = {};
        const ajouter = (e, a) => { if (!par[e]) { par[e] = { e, n: 0, discord: 0, moi: false, noms: [], img: null }; liste.push(par[e]); } const id = /:(\d+)$/.exec(e); if (id) par[e].img = `${CDN}/emojis/${id[1]}.${a ? 'gif' : 'webp'}?size=48`; return par[e]; };
        (m.reactions ? JSON.parse(m.reactions) : []).forEach(r => { const x = ajouter(r.e, r.a); x.discord = Math.max(0, r.n - (r.bot ? 1 : 0)); x.n += x.discord; });
        reactionsSite.all(m.id).forEach(r => { const x = ajouter(r.emoji, false); x.n++; x.noms.push((r.pseudo || '').trim() || 'Compte supprimé'); if (r.user_id === moi) x.moi = true; });
        return liste.filter(x => x.n > 0).map(x => ({
            e: x.e, n: x.n, moi: x.moi, img: x.img,
            qui: [x.noms.join(', '), x.discord ? `${x.discord} sur Discord` : ''].filter(Boolean).join(' et ')
        }));
    }
    // Un coach qui change d'avatar le voit aussi sur ses anciens messages.
    const lireAvatarCoach = db.prepare('SELECT avatar_coach FROM users WHERE id = ?');
    function avatarActuel(userId, avant) {
        const u = lireAvatarCoach.get(userId);
        return u && u.avatar_coach ? u.avatar_coach : avant;
    }
    function presenter(m, moi, admin) {
        const r = m.reponse_a && q.message.get(m.reponse_a);
        return {
            reactions: reactionsDe(m, moi),
            id: m.id, date: heureDe(m.id), auteur: m.auteur, avatar: m.user_id ? avatarActuel(m.user_id, m.avatar) : m.avatar, texte: m.contenu || '', coach: m.user_id || null,
            modifie: !!m.modifie, supprimable: admin || (!!m.user_id && m.user_id === moi),
            pieces: m.pieces ? JSON.parse(m.pieces).map((p, i) => ({ url: `/api/forum/piece/${m.id}/${i}`, nom: p.nom, image: p.image, video: !!p.video || /\.(mp4|webm|mov)$/i.test(p.nom || ""), gif: !!p.gif })) : [],
            reponse: m.reponse_a ? (r ? { id: r.id, auteur: r.auteur, texte: (r.contenu || 'Image').slice(0, 140) } : { auteur: '', texte: 'Message supprimé' }) : null
        };
    }
    app.get('/api/forum/messages/:conv', route(async (req, res) => {
        const c = acces(req.params.conv, req.userId);
        if (!c) return refuser(res, 404, 'Conversation introuvable.');
        const avant = idValide(req.query.avant) ? String(req.query.avant) : null;
        const lire = () => db.prepare(`SELECT * FROM forum_messages WHERE conv_id = ? AND supprime = 0 ${avant ? 'AND CAST(id AS INTEGER) < CAST(? AS INTEGER)' : ''}
            ORDER BY CAST(id AS INTEGER) DESC LIMIT ${PAR_PAGE + 1}`).all(...(avant ? [c.id, avant] : [c.id]));
        let liste = lire();
        if (c.local) { /* conversation du site : rien a demander a Discord */ } else if (JETON && !avant) {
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
            titre: c.local ? c.titre : c.sujet ? c.sujet.titre : c.salon.nom, salon: c.local ? c.id : c.salon.id, verrouille: !!(c.sujet && c.sujet.verrouille), encore,
            local: c.local || null, membres: c.membres || null,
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
        marquerCommeLu(req.userId, cible, m.id); // son propre message n'est pas « nouveau »
        res.json({ success: true, id: m.id, conversation: cible });
    }
    app.post('/api/forum/messages/:conv', route(async (req, res) => {
        const c = acces(req.params.conv, req.userId);
        if (c && c.local) return publierLocal(req, res, c);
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
        const c = m && acces(m.conv_id, req.userId);
        if (!c) return refuser(res, 404, 'Message introuvable.');
        if (m.user_id !== req.userId && !estAdmin(req.userId)) return refuser(res, 403, 'Ce message n\'est pas le tien.');
        if (!c.local) await discord('DELETE', `/channels/${c.id}/messages/${m.id}`).catch(e => { if (e.statut !== 404) throw e; });
        q.effacer.run(m.id);
        res.json({ success: true });
    }));

    // ---------- conversations du site ----------
    async function publierLocal(req, res, c) {
        const moi = coach(req.userId), refus = peutEcrire(moi);
        if (refus) return refuser(res, 403, refus);
        const texte = String((req.body && req.body.texte) || '').trim();
        if (!texte) return refuser(res, 400, 'Écris un message.');
        if (texte.length > LONGUEUR_MAX) return refuser(res, 400, `${LONGUEUR_MAX} caractères maximum.`);
        if (tropVite(req.userId)) return refuser(res, 429, 'Doucement ! Attends une minute avant d\'écrire encore.');
        const cite = idValide(req.body.reponse) ? q.message.get(String(req.body.reponse)) : null;
        // le destinataire avait-il deja un message non lu ici ? (alors pas de nouvelle alerte Discord)
        const avant = db.prepare('SELECT id FROM forum_messages WHERE conv_id = ? AND supprime = 0 AND user_id != ? ORDER BY CAST(id AS INTEGER) DESC LIMIT 1');
        const dejaNonLu = c.local === 'mp' && (() => {
            const d = db.prepare('SELECT id FROM forum_messages WHERE conv_id = ? AND supprime = 0 ORDER BY CAST(id AS INTEGER) DESC LIMIT 1').get(c.id);
            const lu = db.prepare('SELECT dernier_id FROM forum_lectures WHERE user_id = ? AND conv_id = ?').get(c.autre, c.id);
            return !!(d && avant.get(c.id, c.autre) && (!lu || BigInt(d.id) > BigInt(lu.dernier_id)));
        })();
        const id = nouvelId();
        db.prepare('INSERT INTO forum_messages (id, conv_id, user_id, auteur, avatar, contenu, reponse_a) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(id, c.id, moi.id, moi.pseudo, moi.avatar, texte, cite && cite.conv_id === c.id ? cite.id : null);
        marquerCommeLu(req.userId, c.id, id);
        if (c.local === 'mp') alerterMp(c.id, c.autre, moi.pseudo, origineDe(req), dejaNonLu);
        res.json({ success: true, id, conversation: c.id });
    }
    const origineDe = req => (/^https?:\/\//.test(siteUrl) && !/localhost/.test(req.get('host') || '') ? 'https://' : req.protocol + '://') + req.get('host');

    // Accueil « Ça discute sur le forum » : derniers messages des salons Discord affiches
    // (jamais les groupes de nation ni les messages prives).
    app.get('/api/forum/derniers', route(async (req, res) => {
        const salons = new Map(salonsActifs().map(s => [s.id, s]));
        if (!JETON || !salons.size) return res.json({ messages: [] });
        const sujets = new Map(db.prepare(`SELECT id, salon_id, titre FROM forum_sujets WHERE supprime = 0 AND salon_id IN (${[...salons.keys()].map(() => '?').join(',')})`).all(...salons.keys()).map(s => [s.id, s]));
        const lieux = [...salons.keys(), ...sujets.keys()];
        const liste = db.prepare(`SELECT id, conv_id, auteur, contenu, pieces FROM forum_messages WHERE supprime = 0 AND conv_id IN (${lieux.map(() => '?').join(',')})
            ORDER BY CAST(id AS INTEGER) DESC LIMIT ?`).all(...lieux, Math.min(10, Math.max(1, parseInt(req.query.limite, 10) || 4)));
        const propre = t => String(t || '').replace(/<a?:(\w+):\d+>/g, ':$1:').replace(/<@[!&]?\d+>/g, '@…').replace(/<#\d+>/g, '#salon')
            .replace(/https?:\/\/\S+/g, '[lien]').replace(/[*_~`>|]{1,3}/g, '').replace(/\s+/g, ' ').trim();
        res.json({
            messages: liste.map(m => {
                const sujet = sujets.get(m.conv_id), salon = salons.get(sujet ? sujet.salon_id : m.conv_id);
                const texte = propre(m.contenu);
                return { auteur: m.auteur, texte: texte.length > 140 ? texte.slice(0, 137) + '…' : (texte || (m.pieces ? 'Image ou fichier' : '')),
                    lieu: sujet ? sujet.titre : salon.nom, salon: salon.nom, lien: sujet ? 'sujet/' + sujet.id : 'salon/' + salon.id, date: heureDe(m.id) };
            })
        });
    }));

    // chercher un coach a qui ecrire
    app.get('/api/forum/coachs', route(async (req, res) => {
        const texte = String(req.query.q || '').trim();
        if (texte.length < 2) return res.json({ coachs: [] });
        const motif = texte.replace(/[\\%_]/g, c => '\\' + c) + '%';
        res.json({
            coachs: db.prepare(`SELECT u.id, u.pseudo FROM users u WHERE u.id != ? AND u.pseudo LIKE ? ESCAPE '\\'
                AND EXISTS (SELECT 1 FROM players p WHERE p.user_id = u.id AND p.statut = 'valide') ORDER BY u.pseudo COLLATE NOCASE LIMIT 10`).all(req.userId, motif)
        });
    }));
    // ouvrir (ou retrouver) la conversation privee avec un coach
    app.post('/api/forum/mp', route(async (req, res) => {
        const autre = Number(req.body && req.body.userId);
        if (!autre || autre === req.userId || !db.prepare("SELECT 1 FROM users u WHERE u.id = ? AND u.pseudo IS NOT NULL AND u.pseudo != '' AND EXISTS (SELECT 1 FROM players p WHERE p.user_id = u.id AND p.statut = 'valide')").get(autre)) {
            return refuser(res, 404, 'Coach introuvable.');
        }
        const [a, b] = [Math.min(autre, req.userId), Math.max(autre, req.userId)];
        db.prepare('INSERT OR IGNORE INTO forum_mp (a, b, createur) VALUES (?, ?, ?)').run(a, b, req.userId);
        res.json({ success: true, conversation: 'p' + db.prepare('SELECT id FROM forum_mp WHERE a = ? AND b = ?').get(a, b).id });
    }));

    // ---------- reactions ----------
    const reactionsRecentes = new Map();
    app.post('/api/forum/reactions/:id', route(async (req, res) => {
        const m = idValide(req.params.id) && q.message.get(req.params.id);
        const c = m && acces(m.conv_id, req.userId);
        if (!c) return refuser(res, 404, 'Message introuvable.');
        const refus = peutEcrire(coach(req.userId));
        if (refus) return refuser(res, 403, refus);
        const emoji = req.body && req.body.emoji;
        // emoji du serveur Discord : seulement ceux deja poses sur ce message
        if (!emojiValide(emoji) || (EMOJI_PERSO.test(emoji) && !(m.reactions && JSON.parse(m.reactions).some(r => r.e === emoji)))) return refuser(res, 400, 'Emoji inconnu.');
        const l = (reactionsRecentes.get(req.userId) || []).filter(x => Date.now() - x < 60000);
        if (l.length >= 30) return refuser(res, 429, 'Doucement ! Attends une minute.');
        l.push(Date.now()); reactionsRecentes.set(req.userId, l);
        const deja = db.prepare('SELECT 1 FROM forum_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').get(m.id, req.userId, emoji);
        if (deja) db.prepare('DELETE FROM forum_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').run(m.id, req.userId, emoji);
        else db.prepare('INSERT INTO forum_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)').run(m.id, req.userId, emoji);
        // sur Discord, le bot pose l'emoji pour le premier coach et le retire apres le dernier
        const reste = db.prepare('SELECT COUNT(*) n FROM forum_reactions WHERE message_id = ? AND emoji = ?').get(m.id, emoji).n;
        if (!c.local && JETON && ((!deja && reste === 1) || (deja && reste === 0))) {
            await discord(deja ? 'DELETE' : 'PUT', `/channels/${m.conv_id}/messages/${m.id}/reactions/${encodeURIComponent(emoji)}/@me`)
                .catch(e => console.error('[forum] reaction : ' + e.message)); // droit « Ajouter des reactions » manquant : reste sur le site
        }
        res.json({ success: true, reactions: reactionsDe(q.message.get(m.id), req.userId) });
    }));

    // ---------- compte Discord relie ----------
    const etatsOauth = new Map(); // etat -> { userId, quand, retour }
    app.get('/api/forum/discord/relier', route(async (req, res) => {
        if (!JETON || !SECRET_OAUTH) return refuser(res, 404, 'Pas disponible.');
        const etatOauth = require('crypto').randomBytes(24).toString('hex');
        const retour = origineDe(req) + '/api/forum/discord/retour';
        etatsOauth.set(etatOauth, { userId: req.userId, quand: Date.now(), retour });
        for (const [k, v] of etatsOauth) if (Date.now() - v.quand > 600000) etatsOauth.delete(k);
        res.redirect(302, `https://discord.com/oauth2/authorize?response_type=code&client_id=${await applicationId()}&scope=identify&prompt=none&state=${etatOauth}&redirect_uri=${encodeURIComponent(retour)}`);
    }));
    app.get('/api/forum/discord/retour', route(async (req, res) => {
        const e = etatsOauth.get(String(req.query.state || ''));
        etatsOauth.delete(String(req.query.state || ''));
        const page = '/abcef/forum.html#compte/';
        if (!e || e.userId !== req.userId || Date.now() - e.quand > 600000 || !req.query.code) return res.redirect(302, page + 'refus');
        const jeton = await fetch(API + '/oauth2/token', {
            method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(10000),
            body: new URLSearchParams({ client_id: await applicationId(), client_secret: SECRET_OAUTH, grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: e.retour })
        }).then(r => r.ok ? r.json() : null).catch(() => null);
        if (!jeton || !jeton.access_token) return res.redirect(302, page + 'refus');
        const u = await fetch(API + '/users/@me', { headers: { Authorization: 'Bearer ' + jeton.access_token }, signal: AbortSignal.timeout(10000) }).then(r => r.ok ? r.json() : null).catch(() => null);
        if (!u || !idValide(u.id)) return res.redirect(302, page + 'refus');
        db.transaction(() => {
            db.prepare('DELETE FROM forum_comptes WHERE discord_id = ? OR user_id = ?').run(u.id, req.userId);
            db.prepare('INSERT INTO forum_comptes (user_id, discord_id, nom) VALUES (?, ?, ?)').run(req.userId, u.id, u.global_name || u.username || 'Discord');
        })();
        res.redirect(302, page + 'ok');
    }));
    app.post('/api/forum/discord/delier', route(async (req, res) => {
        db.prepare('DELETE FROM forum_comptes WHERE user_id = ?').run(req.userId);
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
            db.prepare('DELETE FROM forum_reactions WHERE user_id = ?').run(userId);
            db.prepare('DELETE FROM forum_comptes WHERE user_id = ?').run(userId);
        }
    };
};
