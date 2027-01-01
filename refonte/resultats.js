// Resultats PUBLICS de toutes les saisons (saison 0 des bots exclue), au format lu par
// wxyz/f/commun.js : Grand Chelem, Face-a-face et Musee de /abcef/ (2027-01-01).
// Jamais de niveau, de style ni de mise (regle absolue du jeu).
// Zero spoil : un tournoi n'apparait qu'a l'avancee de semaine qui suit sa finale.
module.exports = function (o) {
    const { db, calendrier, phase, position, drapeau, ancre, attenteTour1 } = o;
    const TOURS = { '64e de finale': 0, '32e de finale': 1, '16e de finale': 2, '8e de finale': 3, '1/4 finale': 4, '1/2 finale': 5, 'Finale': 6 };
    const capital = s => String(s || '').trim().toLowerCase().replace(/(^|[\s'-])\p{L}/gu, c => c.toUpperCase());
    const nom = (p, n) => capital(p) + '|' + String(n || '').trim().toUpperCase();
    const nomComplet = s => { s = String(s || '').replace(/\s+/g, ' ').trim(); const i = s.lastIndexOf(' '); return i < 0 ? '|' + s.toUpperCase() : nom(s.slice(0, i), s.slice(i + 1)); };
    const code = n => (n && drapeau(n)) || '';
    const fiche = id => calendrier.find(c => c.id === id) || {};
    const slug = id => id.replace(/^(atp|wta)-/, '');

    const MATCHS = `SELECT m.tournoi_id AS t, m.numero_tour AS r, m.score AS s, m.vainqueur_id = m.joueur1_id AS v,
            a.player_id AS ap, a.rival_id AS ar, a.nom AS an, a.nationalite AS ac, a.tete_de_serie AS at,
            b.player_id AS bp, b.rival_id AS br, b.nom AS bn, b.nationalite AS bc, b.tete_de_serie AS bt
        FROM tournoi_matchs m JOIN tournois t ON t.id = m.tournoi_id AND t.semaine > ?
        JOIN tournoi_joueurs a ON a.id = m.joueur1_id JOIN tournoi_joueurs b ON b.id = m.joueur2_id
        WHERE m.vainqueur_id IS NOT NULL`;
    // le score est note du cote du joueur d'un coach : on le remet du cote du joueur 1
    function score(m) {
        const s = m.s || '', d = [...s.matchAll(/(\d+)-(\d+)/g)].reduce((x, y) => x + Math.sign(y[1] - y[2]), 0);
        return (/Aband/.test(s) ? (!m.ap && m.bp) : (d !== 0 && (d > 0) !== !!m.v)) ? s.replace(/(\d+)-(\d+)/g, '$2-$1').replace(/\s/g, '') : s.replace(/\s/g, '');
    }
    const debutSaison1 = actuelle => { for (let s = 1; s <= actuelle + 60; s++) if (phase(s).numeroSaison === 1 && position(s) === 1) return s - 1; return 0; };

    function resultats() {
        const actuelle = db.prepare('SELECT semaine_actuelle AS s FROM jeu_etat WHERE id = 1').get().s;
        const saison = Math.max(1, phase(actuelle).numeroSaison);
        // semaines comptees en continu depuis la S1 de la saison 1
        const base = debutSaison1(actuelle);
        const r = { semaine: actuelle - base, base, saison, joueurs: {}, autres: {}, tournois: {}, matchs: [], rangs: {}, meilleurs: {}, rangsGC: {}, points: [], slams: {} };

        db.prepare(`SELECT p.id, p.type, p.prenom, p.nom, p.nationalite, p.photo_avatar, p.user_id, u.pseudo FROM players p
            JOIN users u ON u.id = p.user_id WHERE p.statut = 'valide'`).all().forEach(p => {
            r.joueurs[p.id] = [nom(p.prenom, p.nom), code(p.nationalite), p.type === 'joueur' ? 'ATP' : 'WTA',
                p.pseudo ? p.pseudo[0].toUpperCase() + p.pseudo.slice(1) : '', p.user_id, p.photo_avatar || '', 0, 0, '', '', p.nationalite];
        });
        const slams = [];
        db.prepare("SELECT id, calendrier_id, nom, circuit, categorie, surface, semaine, statut FROM tournois WHERE semaine > ? ORDER BY semaine").all(base).forEach(t => {
            const c = fiche(t.calendrier_id);
            if (t.statut !== 'termine' || t.semaine + (c.duree || 1) > actuelle) return;
            r.tournois[t.id] = [slug(t.calendrier_id), t.nom, t.circuit, String(t.categorie), c.indoor ? 'indoor' : t.surface, position(t.semaine), phase(t.semaine).numeroSaison, t.semaine - base];
            if (t.categorie === 'slam') slams.push(t.id);
        });

        const rivaux = new Map(db.prepare('SELECT id, nom, nationalite FROM classement_joueurs').all().map(x => [x.id, x]));
        const inconnus = {};
        let nb = 0;
        const cle = (p, v, n, c) => {
            if (p && r.joueurs[p]) return p;
            const k = v ? -v : (inconnus[n + '|' + c] ??= -(100000 + ++nb)), q = rivaux.get(v);
            r.autres[k] ??= [nomComplet(q ? q.nom : n), code(q ? q.nationalite : c)];
            return k;
        };
        db.prepare(MATCHS + ' ORDER BY m.tournoi_id, m.id').all(base).forEach(m => {
            const tour = TOURS[m.r], slam = r.tournois[m.t] && r.tournois[m.t][3] === 'slam';
            // matchs entre deux bots : seulement en Grand Chelem et pour les finales
            if (!r.tournois[m.t] || tour === undefined || (!slam && tour < 6 && !r.joueurs[m.ap] && !r.joueurs[m.bp])) return;
            r.matchs.push([m.t, tour, cle(m.ap, m.ar, m.an, m.ac), cle(m.bp, m.br, m.bn, m.bc), m.v ? 1 : 0, score(m), m.at || 0, m.bt || 0]);
        });
        // classement de chacun au tirage des Grands Chelems (rang public, fige par le tirage)
        // ; tableau tire avant que ce rang soit garde : photo de la semaine S-2, comme /api/tournois/detail
        const entree = db.prepare(`SELECT j.player_id AS p, j.rival_id AS v, COALESCE(j.rang_tirage, (SELECT h.rang FROM classement_historique h
            WHERE h.cle = CASE WHEN j.rival_id THEN 'rival:' || j.rival_id ELSE 'joueur:' || j.player_id END AND h.circuit = t.circuit AND h.semaine = t.semaine - 2)) AS r
            FROM tournoi_joueurs j JOIN tournois t ON t.id = j.tournoi_id WHERE j.tournoi_id = ?`);
        slams.forEach(t => { r.rangsGC[t] = entree.all(t).filter(x => x.r && (x.p || x.v)).map(x => [x.p || -x.v, x.r]); });

        const identifiant = k => k.startsWith('joueur:') ? +k.slice(7) : -k.slice(6);
        db.prepare('SELECT cle, MIN(rang) AS r FROM classement_historique WHERE semaine >= ? GROUP BY cle').all(base).forEach(x => {
            const id = identifiant(x.cle); if (r.joueurs[id]) r.meilleurs[id] = x.r;
        });
        db.prepare('SELECT cle, semaine, rang FROM classement_historique WHERE semaine BETWEEN ? AND ?').all(Math.max(base, actuelle - 4), actuelle).forEach(x => {
            const id = identifiant(x.cle); if (r.joueurs[id] || (r.autres[id] && x.rang <= 12)) (r.rangs[id] ??= {})[x.semaine - base] = x.rang;
        });
        // Grands Chelems de la saison en cours : date du premier tour
        calendrier.filter(c => c.categorie === 'slam').forEach(c => {
            const t = db.prepare('SELECT semaine FROM tournois WHERE calendrier_id = ? AND semaine > ? ORDER BY semaine DESC LIMIT 1').get(c.id, base);
            let s = t && phase(t.semaine).numeroSaison === saison ? t.semaine : 0;
            for (let k = actuelle; !s && k < actuelle + 60; k++) if (phase(k).numeroSaison === saison && position(k) === c.semaine_debut) s = k;
            if (s) r.slams[slug(c.id) + '-' + c.circuit] = { abs: s, debut: new Date(ancre(s).getTime() + attenteTour1).toISOString() };
        });
        return r;
    }

    // Une finale gagnee par un joueur du coach connecte, sinon null (ecran de victoire).
    function victoire(matchId, userId) {
        const m = db.prepare(`SELECT m.player_id, m.tournoi_id, t.calendrier_id, t.nom, t.circuit, t.categorie, t.surface, p.prenom, p.nom AS famille, p.photo_avatar
            FROM matchs m JOIN tournois t ON t.id = m.tournoi_id JOIN players p ON p.id = m.player_id
            WHERE m.id = ? AND p.user_id = ? AND m.numero_tour = 'Finale' AND m.vainqueur = 'joueur'`).get(matchId, userId);
        if (!m) return null;
        const pts = db.prepare('SELECT points_gagnes AS n FROM tournoi_joueurs WHERE tournoi_id = ? AND player_id = ?').get(m.tournoi_id, m.player_id);
        const cat = String(m.categorie);
        // Masters : 1 pack par match gagne ; ailleurs 2 ou 3 pour le titre (attribuerPacksFinTournoi)
        const gagnes = db.prepare("SELECT COUNT(*) AS n FROM matchs WHERE tournoi_id = ? AND player_id = ? AND vainqueur = 'joueur'").get(m.tournoi_id, m.player_id).n;
        return { nom: capital(m.prenom) + ' ' + String(m.famille).toUpperCase(), photo: m.photo_avatar || '', coach: userId, points: (pts && pts.n) || 0,
            packs: cat === 'finals' ? gagnes : /^(250|500)$/.test(cat) ? 2 : 3,
            t: { slug: slug(m.calendrier_id), nom: m.nom, circuit: m.circuit, cat, surface: fiche(m.calendrier_id).indoor ? 'indoor' : m.surface } };
    }

    // Un joueur du circuit (bot) avec tous ses matchs de tournois termines : l'adversaire
    // du prochain match d'un coach, dans le Face-a-face.
    function rival(id) {
        const actuelle = db.prepare('SELECT semaine_actuelle AS s FROM jeu_etat WHERE id = 1').get().s, base = debutSaison1(actuelle);
        const j = db.prepare('SELECT nom, nationalite FROM classement_joueurs WHERE id = ?').get(id);
        if (!j) return { matchs: [], autres: {} };
        const finis = new Set(db.prepare("SELECT id, calendrier_id, semaine FROM tournois WHERE statut = 'termine' AND semaine > ?").all(base)
            .filter(t => t.semaine + (fiche(t.calendrier_id).duree || 1) <= actuelle).map(t => t.id));
        const autres = { [-id]: [nomComplet(j.nom), code(j.nationalite)] }, matchs = [];
        let nb = 0;
        const cle = (p, v, n, c) => { const k = p || (v ? -v : -(500000 + ++nb)); autres[k] ??= [nomComplet(n), code(c)]; return k; };
        db.prepare(MATCHS + ' AND (a.rival_id = ? OR b.rival_id = ?)').all(base, id, id).forEach(m => {
            if (finis.has(m.t) && TOURS[m.r] !== undefined) matchs.push([m.t, TOURS[m.r], cle(m.ap, m.ar, m.an, m.ac), cle(m.bp, m.br, m.bn, m.bc), m.v ? 1 : 0, score(m), m.at || 0, m.bt || 0]);
        });
        const rang = db.prepare('SELECT rang FROM classement_historique WHERE cle = ? AND semaine BETWEEN ? AND ? ORDER BY semaine DESC LIMIT 1').get('rival:' + id, actuelle - 4, actuelle);
        const best = db.prepare('SELECT MIN(rang) AS r FROM classement_historique WHERE cle = ? AND semaine >= ?').get('rival:' + id, base);
        return { matchs, autres, pays: j.nationalite, rang: rang ? rang.rang : null, meilleur: best ? best.r : null };
    }
    return { resultats, victoire, rival, ancre };
};
