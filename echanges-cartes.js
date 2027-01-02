'use strict';
/*
 * Echanges de cartes de la Collection TWM (2027-01-02, regles de l'artifact « Collection
 * TWM ») : une carte contre une carte, avec n'importe quel coach. Aucune vente, aucune
 * monnaie, aucun impact sur le jeu.
 *
 *  - un coach propose UNE de ses cartes contre UNE carte d'un autre coach ;
 *  - l'autre accepte ou refuse ; celui qui propose peut annuler tant que c'est en attente ;
 *  - une carte peut figurer dans plusieurs propositions : des qu'un echange la fait changer
 *    de main, toutes les autres propositions qui la contiennent deviennent « caduques » ;
 *  - a l'acceptation, les deux cartes changent de proprietaire dans la MEME transaction, et
 *    seulement si chacun possede encore la sienne.
 * cartes.pochette_id n'est pas modifie : il dit de quel pack la carte est sortie.
 */
const MAX_EN_ATTENTE = 20; // propositions envoyees en attente, par coach
const MAX_RESULTATS = 120;
const RNOM = { commune: 'commune', rare: 'rare', epique: 'épique', legendaire: 'légendaire' };

class Refus extends Error {}

module.exports = function installerEchanges(app, db, decrireCartes) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS echanges_cartes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            de_user_id INTEGER NOT NULL,
            a_user_id INTEGER NOT NULL,
            carte_donnee_id INTEGER NOT NULL,
            carte_recue_id INTEGER NOT NULL,
            statut TEXT NOT NULL DEFAULT 'en_attente',
            date_creation TEXT NOT NULL,
            date_reponse TEXT
        )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_echanges_de ON echanges_cartes(de_user_id, statut)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_echanges_a ON echanges_cartes(a_user_id, statut)');
    // jamais deux fois la meme proposition en attente, meme sur un double clic
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_echanges_unique ON echanges_cartes(de_user_id, carte_donnee_id, carte_recue_id) WHERE statut = 'en_attente'");

    const lireCarte = db.prepare('SELECT * FROM cartes WHERE id = ?');
    const lireCoach = db.prepare('SELECT id, pseudo FROM users WHERE id = ? AND COALESCE(supprime, 0) = 0');
    const nomCoach = function (id) { const u = db.prepare('SELECT pseudo FROM users WHERE id = ?').get(id); return (u && u.pseudo) || 'Coach #' + id; };
    const sansAccent = function (x) { return String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); };
    const entier = function (x) { const n = Number(x); return Number.isInteger(n) && n > 0 ? n : null; };

    function route(fn) {
        return function (req, res) {
            try {
                res.json(Object.assign({ success: true }, fn(req)));
            } catch (err) {
                if (err instanceof Refus) return res.status(400).json({ error: err.message });
                console.error(err);
                res.status(500).json({ error: 'ERREUR : ' + err.message });
            }
        };
    }

    /* ---------------- Lecture ---------------- */
    // Propositions vues par `userId` : « donne » / « recoit » sont toujours de SON point de vue.
    function decrire(lignes, userId) {
        const ids = Array.from(new Set(lignes.reduce(function (t, e) { return t.concat(e.carte_donnee_id, e.carte_recue_id); }, [])));
        const cartes = new Map(decrireCartes(ids).map(function (c) { return [c.id, c]; }));
        return lignes.map(function (e) {
            const envoyee = e.de_user_id === userId;
            const autre = envoyee ? e.a_user_id : e.de_user_id;
            return {
                id: e.id, envoyee: envoyee, statut: e.statut, dateCreation: e.date_creation, dateReponse: e.date_reponse,
                coach: { id: autre, pseudo: nomCoach(autre) },
                donne: cartes.get(envoyee ? e.carte_donnee_id : e.carte_recue_id) || null,
                recoit: cartes.get(envoyee ? e.carte_recue_id : e.carte_donnee_id) || null
            };
        }).filter(function (e) { return e.donne && e.recoit; });
    }
    function etat(userId) {
        const attente = db.prepare("SELECT * FROM echanges_cartes WHERE statut = 'en_attente' AND (de_user_id = ? OR a_user_id = ?) ORDER BY id DESC").all(userId, userId);
        const passes = db.prepare("SELECT * FROM echanges_cartes WHERE statut != 'en_attente' AND (de_user_id = ? OR a_user_id = ?) ORDER BY date_reponse DESC, id DESC LIMIT 30").all(userId, userId);
        const enCours = decrire(attente, userId);
        return {
            recues: enCours.filter(function (e) { return !e.envoyee; }),
            envoyees: enCours.filter(function (e) { return e.envoyee; }),
            historique: decrire(passes, userId),
            maxEnAttente: MAX_EN_ATTENTE
        };
    }
    app.get('/api/echanges', route(function (req) { return etat(req.userId); }));

    // Coachs qui ont des cartes (liste deroulante du choix de la carte voulue).
    app.get('/api/echanges/coachs', route(function (req) {
        return {
            coachs: db.prepare(`
                SELECT u.id AS id, u.pseudo AS pseudo, COUNT(*) AS cartes FROM cartes c JOIN users u ON u.id = c.user_id
                WHERE COALESCE(u.supprime, 0) = 0 AND u.id != ? GROUP BY u.id ORDER BY u.pseudo COLLATE NOCASE
            `).all(req.userId).map(function (u) { return { id: u.id, pseudo: u.pseudo || 'Coach #' + u.id, cartes: u.cartes }; })
        };
    }));

    // Cartes des AUTRES coachs : ?id= (une carte), ?coachId= (toutes celles d'un coach),
    // ?famille=&playerId=&tournoiId=&rarete= (qui a cette carte ?) ou ?q= (nom de joueur / tournoi).
    app.get('/api/echanges/cartes', route(function (req) {
        const q = req.query;
        const ou = ['c.user_id != ?', 'COALESCE(u.supprime, 0) = 0'], params = [req.userId];
        if (q.id) { ou.push('c.id = ?'); params.push(entier(q.id)); }
        else if (q.coachId) { ou.push('c.user_id = ?'); params.push(entier(q.coachId)); }
        else if (q.playerId) {
            ou.push('c.famille = ? AND c.player_id = ? AND c.tournoi_id = ? AND c.rarete = ?');
            params.push(String(q.famille || ''), entier(q.playerId), entier(q.tournoiId) || 0, String(q.rarete || ''));
        } else {
            const mots = sansAccent(q.q).split(/\s+/).filter(Boolean);
            if (mots.join('').length < 2) throw new Refus('Écris au moins 2 lettres.');
            const contient = function (texte) { const t = sansAccent(texte); return mots.every(function (m) { return t.includes(m); }); };
            const joueurs = db.prepare("SELECT id, prenom, nom FROM players WHERE id IN (SELECT DISTINCT player_id FROM cartes)").all()
                .filter(function (p) { return contient(p.prenom + ' ' + p.nom); }).map(function (p) { return p.id; });
            const tournois = db.prepare("SELECT id, nom FROM tournois WHERE id IN (SELECT DISTINCT tournoi_id FROM cartes WHERE famille = 'moment')").all()
                .filter(function (t) { return contient(t.nom); }).map(function (t) { return t.id; });
            if (!joueurs.length && !tournois.length) return { cartes: [], total: 0 };
            ou.push('(c.player_id IN (' + (joueurs.join(',') || 0) + ') OR c.tournoi_id IN (' + (tournois.join(',') || -1) + '))');
        }
        const lignes = db.prepare(`
            SELECT c.id AS id, c.user_id AS user_id, u.pseudo AS pseudo,
                   (SELECT COUNT(*) FROM cartes d WHERE d.user_id = c.user_id AND d.famille = c.famille AND d.player_id = c.player_id
                      AND d.tournoi_id = c.tournoi_id AND d.rarete = c.rarete) AS exemplaires
            FROM cartes c JOIN users u ON u.id = c.user_id WHERE ${ou.join(' AND ')}
            ORDER BY exemplaires > 1 DESC, CASE c.rarete WHEN 'legendaire' THEN 0 WHEN 'epique' THEN 1 WHEN 'rare' THEN 2 ELSE 3 END, c.famille, c.player_id, c.tournoi_id, c.numero
        `).all(...params);
        const gardees = q.coachId ? lignes : lignes.slice(0, MAX_RESULTATS);
        const infos = new Map(gardees.map(function (l) { return [l.id, l]; }));
        return {
            total: lignes.length,
            cartes: decrireCartes(gardees.map(function (l) { return l.id; })).map(function (c) {
                const l = infos.get(c.id);
                return Object.assign(c, { exemplaires: l.exemplaires, coach: { id: l.user_id, pseudo: l.pseudo || 'Coach #' + l.user_id } });
            })
        };
    }));

    /* ---------------- Actions ---------------- */
    app.post('/api/echanges/proposer', route(function (req) {
        const userId = req.userId, corps = req.body || {};
        const donnee = lireCarte.get(entier(corps.carteDonneeId)), recue = lireCarte.get(entier(corps.carteRecueId));
        if (!donnee || !recue) throw new Refus('Choisis une carte à donner et une carte à recevoir.');
        if (donnee.user_id !== userId) throw new Refus("Tu ne possèdes plus la carte que tu veux donner.");
        if (recue.user_id === userId) throw new Refus('Cette carte est déjà à toi.');
        if (!recue.user_id || !lireCoach.get(recue.user_id)) throw new Refus("Cette carte n'appartient à aucun coach actif.");
        // la carte a pu changer de main depuis l'affichage : ne pas proposer a quelqu'un d'autre
        if (corps.coachId && entier(corps.coachId) !== recue.user_id) throw new Refus('Cette carte vient de changer de propriétaire. Recharge la page.');
        const nb = db.prepare("SELECT COUNT(*) AS n FROM echanges_cartes WHERE de_user_id = ? AND statut = 'en_attente'").get(userId).n;
        if (nb >= MAX_EN_ATTENTE) throw new Refus('Tu as déjà ' + MAX_EN_ATTENTE + ' propositions en attente : annules-en une pour en envoyer une autre.');
        const r = db.prepare('INSERT OR IGNORE INTO echanges_cartes (de_user_id, a_user_id, carte_donnee_id, carte_recue_id, date_creation) VALUES (?, ?, ?, ?, ?)')
            .run(userId, recue.user_id, donnee.id, recue.id, new Date().toISOString());
        if (r.changes !== 1) throw new Refus('Tu as déjà envoyé cette proposition.');
        return { id: Number(r.lastInsertRowid) };
    }));

    const clore = db.prepare("UPDATE echanges_cartes SET statut = ?, date_reponse = ? WHERE id = ? AND statut = 'en_attente'");
    function enAttente(req, colonne) {
        const e = db.prepare('SELECT * FROM echanges_cartes WHERE id = ?').get(entier(req.params.id));
        if (!e || e[colonne] !== req.userId) throw new Refus('Proposition introuvable.');
        if (e.statut !== 'en_attente') throw new Refus("Cette proposition n'est plus en attente.");
        return e;
    }
    app.post('/api/echanges/:id/refuser', route(function (req) {
        clore.run('refuse', new Date().toISOString(), enAttente(req, 'a_user_id').id);
        return {};
    }));
    app.post('/api/echanges/:id/annuler', route(function (req) {
        clore.run('annule', new Date().toISOString(), enAttente(req, 'de_user_id').id);
        return {};
    }));
    app.post('/api/echanges/:id/accepter', route(function (req) {
        const e = enAttente(req, 'a_user_id');
        const date = new Date().toISOString();
        const donner = db.prepare('UPDATE cartes SET user_id = ?, date_obtention = ? WHERE id = ? AND user_id = ?');
        db.transaction(function () {
            if (donner.run(e.a_user_id, date, e.carte_donnee_id, e.de_user_id).changes !== 1 ||
                donner.run(e.de_user_id, date, e.carte_recue_id, e.a_user_id).changes !== 1 ||
                clore.run('accepte', date, e.id).changes !== 1) {
                throw new Refus("L'échange n'est plus possible : une des deux cartes a changé de main."); // tout est annule
            }
            db.prepare(`
                UPDATE echanges_cartes SET statut = 'caduc', date_reponse = ?
                WHERE statut = 'en_attente' AND (carte_donnee_id IN (?, ?) OR carte_recue_id IN (?, ?))
            `).run(date, e.carte_donnee_id, e.carte_recue_id, e.carte_donnee_id, e.carte_recue_id);
        })();
        console.log('[echanges] n°' + e.id + ' accepte : carte ' + e.carte_donnee_id + ' (coach ' + e.de_user_id + ') <-> carte ' + e.carte_recue_id + ' (coach ' + e.a_user_id + ')');
        return { carte: decrireCartes([e.carte_donnee_id])[0] };
    }));

    /* ---------------- Notifications ---------------- */
    const nomCarte = function (c) {
        const j = c.joueur || {};
        return (c.tournoi ? 'Moment ' + c.tournoi.nom : [j.prenom, String(j.nom || '').toUpperCase()].filter(Boolean).join(' ')) + ' (' + RNOM[c.rarete] + ')';
    };
    function notifications(userId) {
        const depuis = new Date(Date.now() - 3 * 86400000).toISOString();
        const lignes = db.prepare(`
            SELECT * FROM echanges_cartes WHERE (a_user_id = ? AND statut = 'en_attente')
              OR (de_user_id = ? AND statut IN ('accepte', 'refuse') AND date_reponse >= ?)
            ORDER BY id DESC LIMIT 20
        `).all(userId, userId, depuis);
        if (!lignes.length) return [];
        return decrire(lignes, userId).map(function (e) {
            const texte = !e.envoyee ? e.coach.pseudo + ' te propose un échange de cartes'
                : e.coach.pseudo + (e.statut === 'accepte' ? ' a accepté ton échange de cartes' : ' a refusé ton échange de cartes');
            return {
                id: 'echange-' + e.id + (e.envoyee ? '-' + e.statut : ''), type: 'echange', persistante: false, texte: texte,
                detail: e.envoyee && e.statut === 'accepte' ? 'Dans ta collection : ' + nomCarte(e.recoit)
                    : (e.envoyee ? nomCarte(e.recoit) + ' contre ' + nomCarte(e.donne) : 'Tu reçois ' + nomCarte(e.recoit) + ' contre ' + nomCarte(e.donne)),
                lien: 'collection.html?onglet=echanges', lienTexte: 'Voir', lienAppli: '/echanges'
            };
        });
    }

    return {
        notifications: notifications,
        // Compte supprime : ses propositions en attente tombent (ses cartes ne sont plus proposables).
        oublier: function (userId) {
            db.prepare("UPDATE echanges_cartes SET statut = 'caduc', date_reponse = ? WHERE statut = 'en_attente' AND (de_user_id = ? OR a_user_id = ?)")
                .run(new Date().toISOString(), userId, userId);
        }
    };
};
