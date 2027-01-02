/*
 * Echanges de cartes entre coachs (2027-01-02) : onglet « Échanges » de collection.html
 * (site classique et /abcef/). Une carte contre une carte. Necessite collection.js,
 * collection.css et echanges.css. Routes : /api/echanges* (echanges-cartes.js).
 * Expose window.TWMEchanges.
 */
(function () {
    const C = window.TWMCollection, RNOM = C.RNOM, ORDRE = ['legendaire', 'epique', 'rare', 'commune'];
    const esc = function (t) { return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
    const sansAccent = function (x) { return String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); };
    const cle = function (c) { return c.famille + ':' + (c.joueur ? c.joueur.playerId : 0) + ':' + (c.tournoi ? c.tournoi.id : 0) + ':' + c.rarete; };
    const nom = function (c) { return (c.tournoi ? 'Moment ' + c.tournoi.nom + ' · ' : '') + [c.joueur && c.joueur.prenom, c.joueur && c.joueur.nom].filter(Boolean).join(' '); };
    const rarete = function (c) { return '<b style="color:var(--r-' + c.rarete + ')">' + RNOM[c.rarete] + '</b> ' + c.numero + '/' + c.total; };
    const date = function (iso) { return iso ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : ''; };
    const lienCoach = function (c) { return '<a href="coach.html?id=' + c.id + '">' + esc(c.pseudo) + '</a>'; };
    const STATUT = { accepte: 'Accepté', refuse: 'Refusé', annule: 'Annulé', caduc: 'Carte plus disponible' };

    async function appel(url, corps) {
        const r = await fetch('/api/echanges' + url, corps ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) } : undefined);
        const d = await r.json().catch(function () { return {}; });
        if (!r.ok) throw new Error(d.error || 'Une erreur est survenue, réessaie.');
        return d;
    }

    // opts.mesCartes() : mes cartes ; opts.change() : ma collection a change (promesse) ;
    // opts.nombre(n) : nombre de propositions recues.
    function installer(racine, opts) {
        let etat = null, coachs = null, message = null;
        let donne = null, veut = null, choix = null;            // composition en cours
        let resultats = null, total = 0, recherche = '', coachFiltre = '', manquantes = false, doublons = false, filtreMien = '';
        let clesAutre = null;                                    // cles des cartes du coach vise (« il ne l'a pas »)
        let demande = 0;                                         // ignore les reponses arrivees en retard

        racine.innerHTML = '<div class="ech-message" role="status" aria-live="polite" hidden></div><div class="ech-recues"></div><div class="ech-nouveau"></div><div class="ech-envoyees"></div><div class="ech-passes"></div>';
        const zone = function (n) { return racine.querySelector('.ech-' + n); };

        function dire(texte, erreur) {
            message = texte;
            const m = zone('message');
            m.hidden = !texte; m.textContent = texte || ''; m.classList.toggle('erreur', !!erreur);
            if (texte && m.getBoundingClientRect().top < 70) m.scrollIntoView({ block: 'center' });
        }

        /* ---------- Propositions ---------- */
        function cote(c, titre) {
            return '<div class="ech-cote"><small>' + titre + '</small>' + C.carteFlip(c, 7) + '<span><strong>' + esc(nom(c)) + '</strong><br>' + rarete(c) + '</span></div>';
        }
        function proposition(e) {
            const possede = opts.mesCartes().filter(function (c) { return cle(c) === cle(e.recoit); }).length;
            const double = opts.mesCartes().filter(function (c) { return cle(c) === cle(e.donne); }).length;
            return '<article class="ech-prop"><header>' + (e.envoyee ? 'Proposé à ' : 'Proposé par ') + lienCoach(e.coach) + ' <small>' + date(e.dateCreation) + '</small></header>' +
                '<div class="ech-duo">' + cote(e.donne, 'Tu donnes') + '<div class="ech-fleches" aria-hidden="true">⇄</div>' + cote(e.recoit, 'Tu reçois') + '</div>' +
                '<p class="ech-aide">' + (double > 1 ? 'Tu as ' + double + ' exemplaires de la carte à donner.' : 'C\'est ton seul exemplaire de la carte à donner.') +
                (possede ? ' Tu possèdes déjà la carte proposée.' : ' La carte à recevoir te manque.') + '</p>' +
                '<div class="ech-actions">' + (e.envoyee
                    ? '<button type="button" class="btn sec" data-action="annuler" data-id="' + e.id + '">Annuler ma proposition</button>'
                    : '<button type="button" class="btn" data-action="accepter" data-id="' + e.id + '">Accepter l\'échange</button><button type="button" class="btn sec" data-action="refuser" data-id="' + e.id + '">Refuser</button>') +
                '</div></article>';
        }
        function rendreListes() {
            zone('recues').innerHTML = '<h3>Propositions reçues' + (etat.recues.length ? ' (' + etat.recues.length + ')' : '') + '</h3>' +
                (etat.recues.length ? '<div class="ech-liste">' + etat.recues.map(proposition).join('') + '</div>' : '<p class="ech-vide">Aucune proposition en attente.</p>');
            zone('envoyees').innerHTML = etat.envoyees.length ? '<h3>Propositions envoyées (' + etat.envoyees.length + '/' + etat.maxEnAttente + ')</h3><div class="ech-liste">' + etat.envoyees.map(proposition).join('') + '</div>' : '';
            zone('passes').innerHTML = etat.historique.length ? '<h3>Historique</h3><ul class="ech-historique">' + etat.historique.map(function (e) {
                return '<li><span class="ech-statut s-' + e.statut + '">' + STATUT[e.statut] + '</span><span>' + lienCoach(e.coach) + ' : ' + esc(nom(e.donne)) + ' (' + rarete(e.donne) + ') ⇄ ' + esc(nom(e.recoit)) + ' (' + rarete(e.recoit) + ')</span><small>' + date(e.dateReponse) + '</small></li>';
            }).join('') + '</ul>' : '';
            opts.nombre(etat.recues.length);
        }

        /* ---------- Nouvelle proposition ---------- */
        function emplacement(type, c) {
            const titre = type === 'veut' ? 'Tu reçois' : 'Tu donnes';
            return '<div class="ech-cote"><small>' + titre + '</small><button type="button" class="ech-slot' + (choix === type ? ' actif' : '') + '" data-choix="' + type + '" aria-label="' + titre + ' : ' + (c ? esc(nom(c)) + ', changer de carte' : 'choisir une carte') + '">' +
                (c ? C.carte(c, 7) : '<span class="ech-plus">+<em>Choisir</em></span>') + '</button>' +
                '<span>' + (c ? '<strong>' + esc(nom(c)) + '</strong><br>' + rarete(c) + (c.coach ? '<br>à ' + esc(c.coach.pseudo) : '') : (type === 'veut' ? 'une carte d\'un autre coach' : 'une de tes cartes')) + '</span></div>';
        }
        function rendreNouveau() {
            zone('nouveau').innerHTML = '<h3>Proposer un échange</h3><div class="ech-prop">' +
                '<div class="ech-duo">' + emplacement('donne', donne) + '<div class="ech-fleches" aria-hidden="true">⇄</div>' + emplacement('veut', veut) + '</div>' +
                '<div class="ech-actions"><button type="button" class="btn" data-action="envoyer"' + (donne && veut ? '' : ' disabled') + '>Envoyer la proposition</button></div>' +
                '<div class="ech-choix"></div></div>';
            rendreChoix();
        }
        function vignettes(cartes, legende) {
            return '<div class="ech-grille">' + cartes.map(function (c) {
                return '<button type="button" class="ech-vignette" data-carte="' + c.id + '">' + C.carte(c, 6) + '<span>' + rarete(c) + legende(c) + '</span></button>';
            }).join('') + '</div>';
        }
        function rendreChoix() {
            const z = zone('choix');
            if (choix === 'veut') {
                z.innerHTML = '<div class="ech-filtres"><input type="search" class="ech-q" placeholder="Joueur ou tournoi" aria-label="Chercher une carte par joueur ou tournoi" value="' + esc(recherche) + '">' +
                    '<select class="ech-coach" aria-label="Cartes d\'un coach"><option value="">ou les cartes d\'un coach…</option>' + (coachs || []).map(function (u) { return '<option value="' + u.id + '"' + (String(u.id) === coachFiltre ? ' selected' : '') + '>' + esc(u.pseudo) + ' (' + u.cartes + ')</option>'; }).join('') + '</select>' +
                    '<label><input type="checkbox" class="ech-manquantes"' + (manquantes ? ' checked' : '') + '> Celles qui me manquent</label></div><div class="ech-resultats"></div>';
            } else if (choix === 'donne') {
                z.innerHTML = '<div class="ech-filtres"><input type="search" class="ech-mien" placeholder="Joueur ou tournoi" aria-label="Filtrer mes cartes" value="' + esc(filtreMien) + '">' +
                    '<label><input type="checkbox" class="ech-doublons"' + (doublons ? ' checked' : '') + '> Mes doublons seulement</label></div><div class="ech-resultats"></div>';
            } else { z.innerHTML = ''; return; }
            rendreResultats();
        }
        function rendreResultats() {
            const z = zone('resultats');
            if (!z) return;
            if (choix === 'veut') {
                if (!resultats) { z.innerHTML = '<p class="ech-vide">Cherche un joueur, un tournoi, ou choisis un coach.</p>'; return; }
                const miennes = new Set(opts.mesCartes().map(cle));
                const liste = manquantes ? resultats.filter(function (c) { return !miennes.has(cle(c)); }) : resultats;
                z.innerHTML = (total > resultats.length ? '<p class="ech-vide">' + resultats.length + ' cartes affichées sur ' + total + ' : précise ta recherche.</p>' : '') +
                    (liste.length ? vignettes(liste, function (c) {
                        return '<br>' + esc(c.coach.pseudo) + (c.exemplaires > 1 ? ' <mark>en a ' + c.exemplaires + '</mark>' : '') + (miennes.has(cle(c)) ? '<br><em>déjà dans ta collection</em>' : '');
                    }) : '<p class="ech-vide">Aucun autre coach ne possède de carte correspondante.</p>');
            } else if (choix === 'donne') {
                const miennes = opts.mesCartes(), nb = {};
                miennes.forEach(function (c) { nb[cle(c)] = (nb[cle(c)] || 0) + 1; });
                const mots = sansAccent(filtreMien).split(/\s+/).filter(Boolean);
                const liste = miennes.filter(function (c) { const t = sansAccent(nom(c)); return (!doublons || nb[cle(c)] > 1) && mots.every(function (m) { return t.includes(m); }); })
                    .sort(function (a, b) { return (nb[cle(b)] > 1) - (nb[cle(a)] > 1) || ORDRE.indexOf(b.rarete) - ORDRE.indexOf(a.rarete) || nom(a).localeCompare(nom(b)) || b.numero - a.numero; });
                z.innerHTML = liste.length ? vignettes(liste, function (c) {
                    return (nb[cle(c)] > 1 ? '<br><mark>tu en as ' + nb[cle(c)] + '</mark>' : '') + (clesAutre && !clesAutre.has(cle(c)) ? '<br><em>manque à ' + esc(veut.coach.pseudo) + '</em>' : '');
                }) : '<p class="ech-vide">' + (doublons ? 'Aucun doublon à échanger.' : 'Aucune carte.') + '</p>';
            }
        }
        async function chercher(params) {
            const n = ++demande;
            resultats = null;
            const z = zone('resultats');
            if (z) z.innerHTML = '<p class="ech-vide">Recherche…</p>';
            try {
                const d = await appel('/cartes?' + new URLSearchParams(params));
                if (n !== demande) return;
                resultats = d.cartes; total = d.total;
            } catch (e) { if (n === demande) dire(e.message, true); }
            if (n === demande && choix === 'veut') rendreResultats();
        }
        async function chargerAutre() {
            clesAutre = null;
            const vise = veut;
            if (!vise) return;
            try {
                const d = await appel('/cartes?coachId=' + vise.coach.id);
                if (veut !== vise) return;
                clesAutre = new Set(d.cartes.map(cle));
                if (choix === 'donne') rendreResultats();
            } catch (e) { /* simple indication en moins */ }
        }
        function ouvrirChoix(type) {
            choix = type;
            rendreNouveau();
            if (type === 'veut' && !coachs) {
                appel('/coachs').then(function (d) { coachs = d.coachs; if (choix === 'veut') rendreChoix(); }).catch(function () {});
            }
        }
        function prendre(id) {
            if (choix === 'veut') { veut = (resultats || []).find(function (c) { return c.id === id; }) || null; chargerAutre(); choix = donne ? null : 'donne'; }
            else { donne = opts.mesCartes().find(function (c) { return c.id === id; }) || null; choix = veut ? null : 'veut'; }
            dire('');
            ouvrirChoix(choix);
            zone('nouveau').scrollIntoView({ block: 'start', behavior: 'smooth' });
        }

        /* ---------- Evenements ---------- */
        async function agir(btn) {
            const action = btn.dataset.action, id = Number(btn.dataset.id);
            const e = id && etat.recues.concat(etat.envoyees).find(function (x) { return x.id === id; });
            const perdue = action === 'accepter' ? e.donne : (action === 'envoyer' ? donne : null);
            if (action === 'accepter' && !confirm('Donner ' + nom(e.donne) + ' (' + RNOM[e.donne.rarete] + ' ' + e.donne.numero + '/' + e.donne.total + ') contre ' + nom(e.recoit) + ' (' + RNOM[e.recoit.rarete] + ' ' + e.recoit.numero + '/' + e.recoit.total + ') ? Cet échange est définitif.')) return;
            if (action === 'envoyer' && perdue.rarete === 'legendaire' && !confirm('Tu proposes une carte légendaire, unique dans tout le jeu. Envoyer quand même ?')) return;
            racine.querySelectorAll('[data-action]').forEach(function (b) { b.disabled = true; });
            let texte = '', erreur = false;
            try {
                if (action === 'envoyer') {
                    await appel('/proposer', { carteDonneeId: donne.id, carteRecueId: veut.id, coachId: veut.coach.id });
                    texte = 'Proposition envoyée à ' + veut.coach.pseudo + '. Tu seras prévenu de sa réponse.';
                    donne = null; veut = null; clesAutre = null; choix = null;
                } else {
                    await appel('/' + id + '/' + action, {});
                    texte = action === 'accepter' ? 'Échange accepté : ' + nom(e.recoit) + ' (' + RNOM[e.recoit.rarete].toLowerCase() + ') rejoint ta collection.' : (action === 'refuser' ? 'Échange refusé. ' + e.coach.pseudo + ' est prévenu.' : 'Proposition annulée.');
                    if (action === 'accepter' && donne && donne.id === e.donne.id) donne = null;
                    if (action === 'accepter' && veut && veut.id === e.recoit.id) { veut = null; clesAutre = null; }
                }
            } catch (err) { texte = err.message; erreur = true; }
            if (action === 'accepter') { resultats = null; await opts.change(); }
            await charger();
            dire(texte, erreur);
        }
        racine.addEventListener('click', function (e) {
            const a = e.target.closest('[data-action]');
            if (a) { if (!a.disabled) agir(a); return; }
            const s = e.target.closest('[data-choix]');
            if (s) { ouvrirChoix(choix === s.dataset.choix ? null : s.dataset.choix); return; }
            const v = e.target.closest('[data-carte]');
            if (v) prendre(Number(v.dataset.carte));
        });
        let minuteur = null;
        racine.addEventListener('input', function (e) {
            const t = e.target;
            if (t.matches('.ech-q')) {
                recherche = t.value; coachFiltre = ''; zone('coach').value = '';
                clearTimeout(minuteur);
                if (recherche.trim().length < 2) { demande++; resultats = null; rendreResultats(); return; }
                minuteur = setTimeout(function () { chercher({ q: recherche.trim() }); }, 300);
            } else if (t.matches('.ech-mien')) { filtreMien = t.value; rendreResultats(); }
        });
        racine.addEventListener('change', function (e) {
            const t = e.target;
            if (t.matches('.ech-manquantes')) { manquantes = t.checked; rendreResultats(); }
            else if (t.matches('.ech-doublons')) { doublons = t.checked; rendreResultats(); }
            else if (t.matches('.ech-coach')) {
                clearTimeout(minuteur);
                coachFiltre = t.value; recherche = ''; zone('q').value = '';
                if (coachFiltre) chercher({ coachId: coachFiltre }); else { demande++; resultats = null; rendreResultats(); }
            }
        });

        async function charger() {
            try { etat = await appel(''); } catch (e) { dire(e.message, true); return; }
            rendreListes();
            rendreNouveau();
        }
        return {
            charger: charger,
            // Une de mes cartes, depuis l'album
            donner: function (id) { donne = opts.mesCartes().find(function (c) { return c.id === id; }) || null; ouvrirChoix(veut ? null : 'veut'); },
            // La carte d'un autre coach, depuis sa fiche
            vouloir: async function (id) {
                try {
                    veut = (await appel('/cartes?id=' + id)).cartes[0] || null;
                    if (!veut) dire('Cette carte a changé de main.', true);
                } catch (e) { dire(e.message, true); }
                ouvrirChoix(veut ? 'donne' : 'veut');
                chargerAutre();
            },
            // « Qui l'a ? » depuis une case vide de l'album
            chercherCase: function (famille, playerId, tournoiId, r) {
                recherche = ''; coachFiltre = ''; manquantes = false;
                ouvrirChoix('veut');
                chercher({ famille: famille, playerId: playerId, tournoiId: tournoiId, rarete: r });
            }
        };
    }
    window.TWMEchanges = { installer: installer };
})();
