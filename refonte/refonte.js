// Mise en page de la proposition (/abcef/). Ne calcule rien : deplace et regroupe ce que
// les pages affichent deja, et gere le nouveau menu. Les scripts des pages restent inchanges.
(function () {
    const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
    const uid = localStorage.getItem('currentUserId'), page = document.body.dataset.page || 'accueil';
    const el = (cls, html) => { const d = document.createElement('div'); d.className = cls; if (html) d.innerHTML = html; return d; };

    // ----- menu -----
    const menu = $('.rf-menu'), plus = $('#rf-plus');
    const ouvert = () => menu.classList.contains('ouvert');
    function basculer(o) { // panneau plein ecran du telephone : toutes les rubriques depliees
        menu.classList.toggle('ouvert', o);
        plus.setAttribute('aria-expanded', o);
        $$('details', menu).forEach(d => { if (o) d.removeAttribute('name'); d.open = o; if (!o) d.setAttribute('name', 'm'); });
        document.body.style.overflow = o ? 'hidden' : '';
    }
    const fermer = cible => $$('.rf-nav details[open]').forEach(d => { if (!d.contains(cible)) d.open = false; });
    document.addEventListener('click', e => { if (!ouvert()) fermer(e.target); });
    document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; if (ouvert()) basculer(false); else fermer(null); });
    plus.addEventListener('click', e => { e.stopPropagation(); basculer(!ouvert()); });
    if (uid) {
        $$('#rf-fiche,.rf-lat-coach').forEach(a => { a.href = 'coach.html?id=' + encodeURIComponent(uid); });
        fetch('/api/utilisateur/' + uid).then(r => r.ok ? r.json() : null).then(d => {
            if (!d || !d.user) return;
            const p = (d.user.pseudo || '').trim();
            if (p) { $('.rf-lat-coach strong').textContent = p; $('.rf-lat-coach b').textContent = p.slice(0, 2).toUpperCase(); }
            // avatar du coach (avatar-coach.js) a la place des initiales
            if (d.user.avatar_coach) { const b = $('.rf-lat-coach b'); if (b) { b.textContent = ''; b.classList.add('rf-avatar'); b.style.backgroundImage = 'url("' + d.user.avatar_coach + '")'; } }
            if (d.user.role === 'admin') $$('.rf-admin').forEach(n => { n.hidden = false; });
        }).catch(() => {});
    }
    // « Capitanat » : visible dans le menu et accessible seulement si un des joueurs du coach
    // est capitaine de sa nation cette saison ; sinon la page renvoie a l'accueil (2026-12-20).
    // Reponse gardee 10 min dans la session pour ne pas reinterroger le serveur a chaque page.
    (function capitanat() {
        const appliquer = cap => {
            $$('.rf-capitaine').forEach(n => { n.hidden = !cap; });
            if (page === 'capitanat') { if (cap) document.body.classList.add('rf-cap-ok'); else location.replace('./'); }
        };
        if (!uid) { if (page === 'capitanat') location.replace('./'); return; }
        try {
            const c = JSON.parse(sessionStorage.getItem('twm.rfCapitaine') || 'null');
            if (c && c.u === uid && Date.now() - c.t < 600000 && page !== 'capitanat') return appliquer(c.v);
        } catch (e) {}
        fetch('/api/joueurs/' + uid).then(r => r.json()).then(d => Promise.all((d.players || []).map(pl => fetch('/api/coupe/capitanat/' + pl.id).then(r => r.ok).catch(() => false))))
            .then(l => {
                const cap = l.some(Boolean);
                try { sessionStorage.setItem('twm.rfCapitaine', JSON.stringify({ u: uid, t: Date.now(), v: cap })); } catch (e) {}
                appliquer(cap);
            })
            .catch(() => appliquer(false));
    })();
    $$('.rf-sortir').forEach(n => n.addEventListener('click', async e => {
        e.preventDefault();
        await fetch('/api/deconnexion', { method: 'POST' }).catch(() => {});
        localStorage.removeItem('currentUserId');
        location.href = './';
    }));
    // semaine en cours : a cote du logo dans le menu de gauche (ordinateur)
    fetch('/api/semaine').then(r => r.json()).then(d => {
        const f = d.phase || {}, n = f.type === 'presaison' ? 'Pré-saison' : 'Semaine ' + (f.type === 'tournoi' ? f.positionSemaine : 0);
        const h = d.saisonLancee && d.prochainAvancementAuto ? Math.round((new Date(d.prochainAvancementAuto) - Date.now()) / 36e5) : 0;
        const reste = h > 0 ? (h >= 24 ? Math.floor(h / 24) + ' j ' : '') + (h % 24) + ' h' : '';
        $$('.rf-sem').forEach(e => { e.innerHTML = `<b>${n} · Saison ${f.numeroSaison}</b>` + (reste ? `<span>Prochaine semaine dans ${reste}</span>` : ''); });
        $$('.rf-lat-sem').forEach(e => { e.innerHTML = `<b>Saison ${f.numeroSaison}</b><b>${n}</b>`; });
    }).catch(() => {});

    const jauge = (v, max, c) => {
        const t = nombre(v);
        const p = Math.max(0, Math.min(1, v / (max || 100))) * 188.5;
        return '<svg viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="30" fill="none" stroke="#ffffff24" stroke-width="7"/>' +
            (p ? `<circle cx="36" cy="36" r="30" fill="none" stroke="${c}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${p} 200" transform="rotate(-90 36 36)"/>` : '') +
            `<text x="36" y="${t.length > 4 ? 42 : 44}"${t.length > 4 ? ' class="long"' : ''}>${t}</text></svg>`;
    };
    // 2 chiffres apres la virgule (sauf pour un nombre entier, ex. l'energie)
    const nombre = v => Number(v).toLocaleString('fr-FR', Number.isInteger(Number(v)) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    // En-tete d'un joueur : drapeau de son pays en fond (2026-12-19, remplace le dessin de
    // terrain), affiche ENTIER sur la droite et fondu vers la gauche dans le bleu nuit.
    const drapeauHero = hero => {
        const img = hero.querySelector('img.flag-icon');
        const m = img && /flagcdn\.com\/[^/]+\/([a-z-]+)\.png/.exec(img.src);
        hero.classList.toggle('drapeau', !!m);
        if (m) hero.style.setProperty('--dr', `url(https://flagcdn.com/w640/${m[1]}.png)`);
        else hero.style.removeProperty('--dr');
    };
    // Fleches d'evolution sous les classements Live / Race de l'en-tete (2026-12-19), memes
    // valeurs que les classements (places gagnees ou perdues depuis la semaine derniere).
    const classementsBot = {};
    const lireClassement = (c, t) => (classementsBot[c + t] ??= fetch(`/api/bot/classement/${c}?type=${t}`).then(r => r.json()).then(d => d.classement || []).catch(() => []));
    const flecheHtml = j => !j ? '' : j.evolution > 0 ? `<i class="rf-evo up" title="${j.evolution} place(s) gagnée(s) depuis la semaine dernière">▲ +${j.evolution}</i>`
        : j.evolution < 0 ? `<i class="rf-evo down" title="${-j.evolution} place(s) perdue(s) depuis la semaine dernière">▼ ${j.evolution}</i>`
        : j.nouveau ? '<i class="rf-evo nv">NEW</i>' : '<i class="rf-evo eq" title="Même place que la semaine dernière">=</i>';
    async function flechesRangs(rangs, cle, circuits) {
        for (const t of ['live', 'race']) {
            let j;
            for (const c of circuits) { j = (await lireClassement(c, t)).find(x => x.id === cle); if (j) break; }
            const bloc = [...rangs.children].find(d => (d.querySelector('span') || {}).textContent === (t === 'live' ? 'Live' : 'Race'));
            if (!bloc) continue;
            bloc.querySelector('.rf-evo')?.remove();
            if (j) bloc.querySelector('b').insertAdjacentHTML('afterend', flecheHtml(j));
        }
    }
    let mesJoueursRf;
    const sansAcc = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    // ----- fiche de mes joueurs : la longue carte devient un hero, 4 jauges et des blocs -----
    function ranger(carte) {
        if (carte.dataset.rf) return;
        carte.dataset.rf = '1';
        const tete = [], blocs = [];
        let courant = tete;
        [...carte.children].forEach(n => { if (n.matches('.stats-header')) blocs.push(courant = []); courant.push(n); });
        const etat = blocs[0] || [];
        const val = t => { const n = tete.find(n => n.matches('.stat-row') && $('.stat-label', n).textContent === t); return n ? $('.stat-value', n).innerHTML : ''; };
        const bar = t => { const n = etat.find(n => n.matches('.bar-row') && $('.bar-label', n).textContent === t); return n ? Number($('.bar-value', n).textContent) || 0 : 0; };
        const hero = el('rf-hero'), id = el('');
        const photo = tete.find(n => n.matches('.player-avatar-photo'));
        if (photo) hero.append(photo);
        id.append(...tete.filter(n => n.matches('.player-summary-name,.status-badge')));
        id.append(el('rf-faits', ['Nationalité', 'Âge', 'Taille', 'Main forte'].map(t => `<span>${val(t)}</span>`).join('')));
        id.append(...etat.filter(n => n.matches('.kine-status')), ...tete.filter(n => n.matches('.avatar-actions')));
        const rang = t => { const v = val(t); return `<div><b${/^\d+$/.test(v) ? '' : ' class="long"'}>${v}</b><span>${t.replace('Classement ', '')}</span></div>`; };
        hero.append(id, el('rf-rangs', rang('Classement Live') + rang('Classement Race')));
        // couleur de la forme (2026-12-19) : vert fonce a 100, jaune-vert de 80 a 99,99,
        // orange de 60 a 79,99, rouge en dessous de 60
        const forme = bar('Forme');
        const couleurForme = forme >= 100 ? '#1e9e48' : forme >= 80 ? '#d4f000' : forme >= 60 ? '#ff8a1f' : '#e5484d';
        const jauges = el('rf-jauges', [
            ['Forme', forme, 100, couleurForme, 'sur 100'],
            ['Mental', bar('Mental courant'), bar('Mental max'), '#b79bff', 'maximum ' + nombre(bar('Mental max'))],
            ['Énergie', bar('Énergie'), 100, '#62b0ff', 'sur 100'],
            ['Usure', bar('Usure'), 100, '#ff9a62', ''] // pas de « sur 100 » pour l'usure (2026-12-28)
        ].map(([n, v, m, c, s]) => `<div>${jauge(v, m, c)}<span><b>${n}</b>${s ? `<small>${s}</small>` : ''}</span></div>`).join(''));
        // niveau par surface + automatismes, discret sous les jauges (2026-12-24, demande utilisateur)
        const bandeNiv = el('rf-niv-bande');
        $('#rf-hero').replaceChildren(hero, jauges, bandeNiv);
        drapeauHero(hero);
        const nomHero = sansAcc((hero.querySelector('.player-summary-name') || {}).textContent);
        if (uid) (mesJoueursRf ??= fetch('/api/joueurs/' + uid).then(r => r.json()).then(d => d.players || []).catch(() => [])).then(l => {
            const p = l.find(x => sansAcc(x.prenom + ' ' + x.nom) === nomHero);
            const r = hero.querySelector('.rf-rangs');
            if (p && r) flechesRangs(r, 'joueur:' + p.id, [p.type === 'joueuse' ? 'WTA' : 'ATP']);
            if (p && p.surface_dur_niveau != null) bandeNiv.innerHTML = [['dur', 'Dur'], ['terre', 'Terre battue'], ['herbe', 'Herbe']].map(([k, t]) => {
                const a = Math.max(0, Math.min(30, Math.round(p['surface_' + k + '_automatismes'] || 0)));
                return `<div class="s-${k}" title="Niveau de jeu sur ${t.toLowerCase()} (points ordinaires). Automatismes : ${a} sur 30 (+3 par match, +15 par entraînement sur la surface, -5 par semaine sans y jouer).">`
                    + `<span class="rf-nb-t"><small>${t}</small><b>${Number(p['surface_' + k + '_niveau'])}</b></span>`
                    + `<span class="rf-nb-a"><small>Automatismes <strong>${a}</strong></small><i><u style="width:${(a / 30 * 100).toFixed(1)}%"></u></i></span></div>`;
            }).join('');
        });

        const niveaux = $('#rf-niveaux'), capitaine = tete.find(n => n.id === 'capitaine-zone');
        niveaux.replaceChildren();
        blocs.slice(1).forEach(l => { const s = el('rf-bloc'); s.append(...l); (l.some(n => n.matches('.surface-grid')) ? niveaux : carte).append(s); });
        // simple et double reunis (2026-12-19) : les 3 surfaces cote a cote, et dans chaque
        // carte le simple a cote du double (niveau + points importants)
        const grilles = [...niveaux.querySelectorAll('.surface-grid')];
        if (grilles.length === 2) {
            const lire = (g, k) => { const c = g.querySelector('.surface-card.' + k); const v = c ? [...c.querySelectorAll('.stat-row-mini span:last-child')].map(x => x.textContent.trim()) : []; return { n: v[0] || '—', m: v[1] || '—' }; };
            const col = (t, x) => `<div class="rf-sd"><small>${t}</small><b>${x.n}</b><span>Points importants <strong>${x.m}</strong></span></div>`;
            const cartes = [['dur', 'Dur'], ['terre', 'Terre battue'], ['herbe', 'Herbe']]
                .map(([k, t]) => `<div class="surface-card ${k} rf-surf"><div class="surface-name">${t}</div><div class="rf-sd2">${col('Simple', lire(grilles[0], k))}${col('Double', lire(grilles[1], k))}</div></div>`).join('');
            const reunis = el('rf-bloc rf-niveaux-reunis', `<div class="stats-header">Niveau de jeu par surface</div><p class="match-hint rf-niv-note">« Niveau » = points ordinaires. « Points importants » = balle de break/set/match, tie-break, jeu décisif. Le double ne compte pour l'instant qu'en Coupe Davis / BJK Cup.</p><div class="rf-surfaces">${cartes}</div>`);
            // place demandee (2026-12-19) : juste au-dessus des dispositions
            const dispo = [...carte.children].find(n => n.matches('.rf-bloc') && /disposition/i.test((n.querySelector('.stats-header') || {}).textContent || ''));
            if (dispo) { niveaux.replaceChildren(); dispo.before(reunis); } else niveaux.replaceChildren(reunis);
        }
        // ce qui est deja montre ailleurs (lignes d'etat civil, barres d'etat) reste dans la page, cache
        const reste = el('');
        reste.hidden = true;
        reste.append(...[...tete, ...etat].filter(n => n.parentNode === carte && n !== capitaine));
        carte.append(reste);
        if (capitaine) carte.append(capitaine);
    }
    // Historique des matchs d'un joueur (onglet Historique de « Mes joueurs », 2026-12-19) :
    // saison au choix, matchs ranges par tournoi, chaque tournoi se replie d'un clic.
    function historiqueMatchs(zone, pid, saison) {
        const echap = t => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
        const nomComplet = n => { const x = String(n || '').trim().split(/\s+/); return x.length < 2 ? (n || '') : x[0] + ' ' + x.slice(1).join(' ').toUpperCase(); };
        const SURF = { dur: 'Dur', terre: 'Terre battue', herbe: 'Herbe' };
        // style joue a chaque match (renvoye par le serveur au seul coach du joueur, 2026-12-26)
        const STYLE = { sprinter: 'Sprinter', prudence: 'Prudence', en_avant: 'En avant', marathonien: 'Marathonien', mental_acier: "Mental d'acier", reperage: 'Repérage' };
        const styleDe = m => m.style === undefined ? '' : `<span class="rf-hm-style">${m.style ? 'Style : ' + echap(STYLE[m.style] || m.style) : 'Sans style'}</span>`;
        zone.dataset.pid = pid;
        Promise.all([
            fetch('/api/adversaire/reel/' + pid + (saison ? '?saison=' + saison : '')).then(r => r.json()),
            fetch('/api/tournois/historique/' + pid).then(r => r.json()).catch(() => ({}))
        ]).then(([d, h]) => {
            if (zone.dataset.pid !== String(pid)) return; // un autre joueur a ete choisi entre-temps
            // un bloc par tournoi : resultat (tour atteint, points) + ses matchs (2026-12-19)
            const groupes = [];
            const cle = (cal, sem, nom) => (cal || nom) + '-' + sem;
            (d.derniersMatchs || []).forEach(m => {
                const k = cle(m.tournoiCalendrierId, m.semaine, m.tournoiNom);
                let g = groupes.find(x => x.k === k);
                if (!g) groupes.push(g = { k, sem: m.semaine, pos: m.positionSemaine || m.semaine, nom: m.tournoiNom || 'Match', cal: m.tournoiCalendrierId, surface: m.surface, l: [] });
                g.l.push(m);
            });
            (h.historique || []).filter(r => r.numeroSaison === d.saisonAffichee).forEach(r => {
                const k = cle(r.calendrier_id, r.semaine, r.nom);
                let g = groupes.find(x => x.k === k);
                if (!g) groupes.push(g = { k, sem: r.semaine, pos: r.positionSemaine, nom: r.nom, cal: r.calendrier_id, surface: r.surface, l: [] });
                g.res = r;
            });
            groupes.sort((x, y) => y.sem - x.sem);
            const total = groupes.reduce((t, g) => t + ((g.res && g.res.points_gagnes) || 0), 0);
            const saisons = d.saisonsDisponibles || [];
            const choix = saisons.length > 1 ? `<select class="rf-hm-saison" aria-label="Saison">${saisons.map(x => `<option value="${x}"${x === d.saisonAffichee ? ' selected' : ''}>Saison ${x}</option>`).join('')}</select>` : '';
            const lienAdv = m => {
                const nom = echap(nomComplet(m.adversaireNom));
                if (m.adversairePlayerId) return `<a href="adversaire.html?type=reel&id=${m.adversairePlayerId}">${nom}</a>`;
                if (m.adversaireRivalId) return `<a href="adversaire.html?type=rival&id=${m.adversaireRivalId}">${nom}</a>`;
                return nom || '—';
            };
            const blocs = groupes.map(g => {
                const v = g.l.filter(m => m.victoire).length;
                const r = g.res;
                const indoor = r ? r.indoor : false;
                const classe = g.surface ? 'tournoi-card tournoi-card-' + g.surface + (g.surface === 'dur' && indoor ? '-indoor' : '') : 'tournoi-card';
                const lienT = g.cal ? `tournoi-detail.html?calendrierId=${encodeURIComponent(g.cal)}&semaine=${g.sem}&playerId=${pid}&onglet=tableau` : '';
                const resultat = r ? (r.tour_elimine === 'Vainqueur' ? 'Vainqueur' : 'Éliminé : ' + echap(r.tour_elimine)) + ' · ' + (r.points_gagnes || 0) + ' points' : (g.cal ? 'En cours' : '');
                const kine = r && r.kineIntervenu ? '<span class="status-badge kine-badge">Kiné</span>'.repeat(Math.max(1, r.kineAlertes || 1)) : '';
                const infos = [`Semaine ${g.pos}`, resultat, g.l.length ? `${v} V – ${g.l.length - v} D` : ''].filter(Boolean).join(' · ');
                const lignes = g.l.map(m => `<li class="${m.victoire ? 'v' : 'd'}"><b>${m.victoire ? 'Victoire' : 'Défaite'} ${echap(m.score)}</b><span>${lienAdv(m)}${m.adversaireClassement ? ` <small>#${m.adversaireClassement}</small>` : ''}${m.adversaireCoach ? ` <small>(${echap(m.adversaireCoach)})</small>` : ''}</span><em>${echap(m.numeroTour || '')}${styleDe(m)}</em></li>`).join('');
                const nom = lienT ? `<a class="tournoi-card-name" href="${lienT}">${echap(g.nom)}</a>` : `<span class="tournoi-card-name">${echap(g.nom)}</span>`;
                return `<details class="rf-hm-tournoi" open><summary class="${classe}"><span>${nom} ${kine}<small>${infos}</small></span></summary>${lignes ? `<ul>${lignes}</ul>` : '<p class="match-hint rf-hm-vide">Aucun match joué (forfait ou exempté).</p>'}</details>`;
            }).join('');
            zone.innerHTML = `<div class="rf-hm-tete"><h2>Historique des matchs</h2>${choix}${groupes.length > 1 ? '<button type="button" class="rf-hm-tout">Tout replier</button>' : ''}</div>`
                + (groupes.length ? `<p class="rf-hm-total">Total des points gagnés${saisons.length > 1 ? ' sur la saison' : ''} : <b>${total}</b></p>` : '')
                + (blocs || '<p class="match-hint">Aucun match joué pour le moment.</p>')
                + `<p class="rf-hm-pied"><a href="adversaire.html?type=reel&id=${pid}&onglet=matchs">Téletexte et statistiques de chaque match sur la fiche du joueur →</a></p>`;
            const sel = zone.querySelector('.rf-hm-saison');
            if (sel) sel.addEventListener('change', () => historiqueMatchs(zone, pid, sel.value));
            const tout = zone.querySelector('.rf-hm-tout');
            if (tout) tout.addEventListener('click', () => {
                const d2 = [...zone.querySelectorAll('.rf-hm-tournoi')];
                const ouvrir = d2.every(x => !x.open);
                d2.forEach(x => { x.open = ouvrir; });
                tout.textContent = ouvrir ? 'Tout replier' : 'Tout déplier';
            });
        }).catch(() => { zone.innerHTML = '<p class="match-hint">Historique des matchs indisponible pour le moment.</p>'; });
    }
    // « Prochain match » de mon joueur (2026-12-26) : au-dessus de la programmation des 5
    // semaines, une fiche par tableau tire ou il est encore en lice (route
    // /api/joueur/prochains-matchs). Rien n'est affiche s'il n'a pas de match a venir.
    function prochainMatch(zone, pid) {
        const echap = t => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
        const nomComplet = n => { const x = String(n || '').trim().split(/\s+/); return x.length < 2 ? (n || '') : x[0] + ' ' + x.slice(1).join(' ').toUpperCase(); };
        zone.dataset.pid = pid;
        fetch('/api/joueur/prochains-matchs/' + pid).then(r => r.json()).then(d => {
            if (zone.dataset.pid !== String(pid)) return;
            const l = (d && d.matchs) || [];
            if (!l.length) { zone.innerHTML = ''; zone.hidden = true; return; }
            zone.hidden = false;
            zone.innerHTML = '<div class="stats-header">Prochain match</div>' + l.map(m => {
                const lienT = `tournoi-detail.html?calendrierId=${encodeURIComponent(m.calendrierId)}&semaine=${m.semaine}&playerId=${pid}&onglet=tableau`;
                const tete = `<p class="rf-pm-tournoi"><a href="${lienT}">${echap(m.tournoiNom)}</a> · ${echap(m.tour)}${m.exempte ? ` <small>(exempté au ${echap(m.exempte)})</small>` : ''}</p>`;
                const a = m.adversaire;
                if (!a) return `<div class="rf-pm">${tete}<p class="rf-pm-info">${m.poules ? 'Masters : les adversaires de poule sont sur le tableau du tournoi.' : 'Adversaire à déterminer : il sortira d’un match pas encore joué.'}</p></div>`;
                const fiche = a.playerId ? `adversaire.html?type=reel&id=${a.playerId}&onglet=matchs` : a.rivalId ? `adversaire.html?type=rival&id=${a.rivalId}&onglet=matchs` : '';
                const fond = a.drapeau ? ` style="--pm-dr:url(https://flagcdn.com/w640/${a.drapeau}.png)"` : '';
                return `<div class="rf-pm"${fond}>${tete}<div class="rf-pm-carte">`
                    + (a.drapeau ? `<img class="rf-pm-dr" src="https://flagcdn.com/w160/${a.drapeau}.png" alt="${echap(a.nationalite)}">` : '')
                    + `<div class="rf-pm-id">${fiche ? `<a class="rf-pm-nom" href="${fiche}">${echap(nomComplet(a.nom))}</a>` : `<b class="rf-pm-nom">${echap(nomComplet(a.nom))}</b>`}`
                    + `<small>${a.classement ? a.classement + 'e mondial' : 'Non classé'}${a.coach ? ' · coach ' + echap(a.coach) : a.rivalId ? ' · joueur du circuit' : ''}${a.nationalite ? ' · ' + echap(a.nationalite) : ''}</small></div>`
                    + (fiche ? `<a class="rf-pm-voir" href="${fiche}">Voir sa fiche ›</a>` : '') + '</div></div>';
            }).join('');
        }).catch(() => { zone.innerHTML = ''; zone.hidden = true; });
    }
    // « Mes matchs » (2026-12-19) : en haut mes 2 joueurs cette semaine (sans resultat
    // affiche, pour ne pas gacher le Live), puis tous les matchs de la semaine en liste
    // compacte : un bloc par tournoi, choix du tour, recherche, un clic = Live/Teletexte/Stats.
    // Reutilise les fonctions et les donnees deja chargees par matchs.html.
    function pageMatchs(inner) {
        const vueListe = $('#vue-liste'), mien = $('#match-list'), autres = $('#autres-matchs-list');
        const tabs = $('#tabs-nav'), vues = $('#matchs-tabs-nav'), mx = $('#mx-filters');
        if (!vueListe || !mien || !autres || !tabs) return;
        const lire = f => { try { return f(); } catch (e) { return undefined; } };
        const titre = $('#page-title');
        if (titre) suivre(titre, () => { if (titre.textContent !== 'Résultats') titre.textContent = 'Résultats'; });

        const moi = el('rf-mm-moi', '<h2>Mes joueurs cette semaine</h2><div class="rf-mm-cartes"></div>');
        const tous = el('rf-mm-tous', '<div class="rf-mm-tete"><h2>Tous les matchs de la semaine</h2><input type="search" class="rf-mm-cherche" placeholder="Chercher un joueur…" aria-label="Chercher un joueur"></div><div class="rf-mm-blocs"></div>');
        const ancienTitre = autres.previousElementSibling;
        if (ancienTitre && ancienTitre.classList.contains('stats-header')) ancienTitre.hidden = true;
        mien.hidden = true; autres.hidden = true;
        vueListe.prepend(moi, tous);
        const tete = $('.rf-mm-tete', tous), blocs = $('.rf-mm-blocs', tous), cherche = $('.rf-mm-cherche', tous);
        // onglets ATP/WTA : dans « Tous les matchs » en liste, au-dessus des filtres en Multiplex
        const placerOnglets = () => {
            const multiplex = vues && $('.tab-btn.active', vues) && $('.tab-btn.active', vues).dataset.vue === 'multiplex';
            if (multiplex && mx) mx.before(tabs); else $('h2', tete).after(tabs);
        };
        placerOnglets();
        if (vues) vues.addEventListener('click', () => setTimeout(placerOnglets, 0));

        // --- mes joueurs ---
        let moiFait = false;
        const rendreMoi = () => {
            const cache = lire(() => matchsMiensCache);
            if (moiFait || !cache || !mien.childElementCount) return;
            moiFait = true;
            const cartes = $('.rf-mm-cartes', moi);
            (mesJoueursRf ??= fetch('/api/joueurs/' + uid).then(r => r.json()).then(d => d.players || []).catch(() => [])).then(liste => {
                const persos = ['joueur', 'joueuse'].map(t => liste.find(p => p.type === t && (!p.statut || p.statut === 'valide'))).filter(Boolean);
                // lien direct vers un match (?id=) : ce match et les tours d'avant comptent comme vus (anti-spoiler, 2026-12-25)
                const cibleVue = lire(() => matchIdCible);
                if (cibleVue) grouperMatchs(cache).forEach(g => { const i = g.matchs.findIndex(m => String(m.id) === String(cibleVue)); if (i >= 0) marquerMatchsVus(g.matchs.slice(0, i + 1).map(m => m.id)); });
                persos.forEach(p => {
                    const carte = el('rf-mm-carte');
                    const nom = formaterNom(p.prenom, p.nom), circuit = p.type === 'joueur' ? 'ATP' : 'WTA';
                    const groupes = grouperMatchs(cache.filter(m => m.type === p.type));
                    if (!groupes.length) {
                        carte.innerHTML = `<div class="rf-mm-carte-tete"><small>${circuit}</small><b>${nom}</b></div><p class="match-hint">Aucun match cette semaine.</p><a class="rf-mm-lien" href="joueur.html?type=${p.type}">Voir son programme →</a>`;
                    } else {
                        carte.innerHTML = `<div class="rf-mm-carte-tete"><small>${circuit}</small><b>${nom}</b></div>`;
                        groupes.forEach(g => {
                            const lien = g.tournoi_id
                                ? `<a href="tournoi-detail.html?calendrierId=${g.tournoi_calendrier_id}&semaine=${g.semaine}&playerId=${p.id}&onglet=tableau">${g.tournoi_nom}</a>`
                                : g.coupe_equipe_id ? `<a href="coupe.html?playerId=${p.id}&tieId=${g.coupe_equipe_id}">${g.coupe_nation_domicile} vs ${g.coupe_nation_exterieur}</a>` : '';
                            const meta = g.tournoi_id ? `Semaine ${g.positionSemaine} · ${LABELS_SURFACE[g.surface] || ''}` : g.coupe_equipe_id ? `${g.coupe_manche} · ${LABELS_SURFACE[g.surface] || ''}` : '';
                            if (lien) carte.append(el('tournoi-card tournoi-card-' + g.surface + ' rf-mm-bandeau', `<span class="tournoi-card-name">${lien}</span><small>${meta}</small>`));
                            const zone = el('rf-mm-siens');
                            zone.dataset.antiSpoiler = '1'; // tours suivants caches tant que le precedent n'est pas regarde (matchs.html)
                            g.matchs.forEach(m => zone.append(creerCarteMatch(m)));
                            carte.append(zone);
                            if (g.tournoi_id) carte.append(el('rf-mm-voir-tableau', `<a href="tournoi-detail.html?calendrierId=${g.tournoi_calendrier_id}&semaine=${g.semaine}&playerId=${p.id}&onglet=tableau">Voir le tableau du tournoi ›</a>`));
                        });
                    }
                    cartes.append(carte);
                });
                masquerSuites();
                // lien direct vers un match (?id=) : on l'ouvre ici, la liste d'origine est cachee
                const cible = lire(() => matchIdCible);
                const c = cible && $(`.rf-mm-moi .match-card[data-match-id="${cible}"]`);
                if (c) { c.classList.add('match-card-highlight'); c.scrollIntoView({ block: 'center' }); const b = $('.match-mode-btn[data-mode="resultat"]', c); if (b) b.click(); }
            });
        };
        suivre(mien, rendreMoi);

        // --- tous les matchs de la semaine ---
        const tourChoisi = {};
        const rendreTous = () => {
            const cache = lire(() => tournoisAutresCache), type = lire(() => typeCourant);
            if (!cache || !autres.childElementCount) return;
            const circuit = type === 'joueuse' ? 'WTA' : 'ATP';
            const liste = cache.filter(t => t.circuit === circuit);
            if (blocs.dataset.cle === circuit + liste.length) return;
            blocs.dataset.cle = circuit + liste.length;
            blocs.replaceChildren();
            if (!liste.length) { blocs.innerHTML = `<p class="match-hint">Aucun autre tournoi ${circuit} joué cette semaine.</p>`; return; }
            const court = t => String(t || '').replace(/^(\d+)e de finale$/, '$1è').replace(/^(\d\/\d) finale$/, '$1');
            const nomDe = (n, pid, rid) => { const h = lienVersAdversaireMatch(formaterNomComplet(n), pid, rid); return pid ? h : `<span class="rf-mm-bot">${h}</span>`; }; // bots en bleu
            liste.forEach(t => {
                const tours = [...new Set(t.matchs.map(m => m.numero_tour))].sort((a, b) => rangTour(a) - rangTour(b));
                const k = t.tournoiId;
                if (!tours.includes(tourChoisi[k])) tourChoisi[k] = tours[tours.length - 1];
                const reels = t.matchs.filter(m => m.joueur1_player_id || m.joueur2_player_id).length;
                const d = document.createElement('details');
                d.className = 'rf-hm-tournoi rf-mm-t'; d.open = true;
                d.innerHTML = `<summary class="tournoi-card tournoi-card-${t.surface}"><span><a class="tournoi-card-name" href="tournoi-detail.html?calendrierId=${t.calendrierId}&semaine=${t.semaine}&playerId=${t.playerId}&onglet=tableau">${t.nom}</a><small>${t.circuit} · Semaine ${t.positionSemaine} · ${LABELS_SURFACE[t.surface] || ''} · ${t.matchs.length} match${t.matchs.length > 1 ? 's' : ''}${reels ? ` · ${reels} avec un joueur de coach` : ''}</small></span></summary>`
                    + (tours.length > 1 ? `<div class="rf-mm-tours">${tours.map(x => `<button type="button" data-tour="${x}">${court(x)}</button>`).join('')}</div>` : '')
                    + '<ul class="rf-mm-liste"></ul>'
                    + `<p class="rf-mm-voir-tableau"><a href="tournoi-detail.html?calendrierId=${t.calendrierId}&semaine=${t.semaine}&playerId=${t.playerId}&onglet=tableau">Voir le tableau du tournoi ›</a></p>`;
                const ul = $('ul', d);
                // joueurs de coachs en premier, puis l'ordre du tableau
                [...t.matchs].sort((a, b) => rangTour(a.numero_tour) - rangTour(b.numero_tour) || (!!(b.joueur1_player_id || b.joueur2_player_id) - !!(a.joueur1_player_id || a.joueur2_player_id)) || a.ordre - b.ordre).forEach(m => {
                    const li = document.createElement('li');
                    const reel = !!(m.joueur1_player_id || m.joueur2_player_id);
                    li.className = 'rf-mm-ligne' + (reel ? ' reel' : '');
                    li.dataset.tour = m.numero_tour;
                    li.dataset.texte = [m.joueur1_nom, m.joueur2_nom, m.joueur1_coach, m.joueur2_coach].filter(Boolean).join(' ').toLowerCase();
                    const rang = r => r ? `<small>${r}</small>` : '';
                    const echapC = t => String(t || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
                    const coach = (pid, ps) => pid && ps ? `<b class="rf-mm-coach">${echapC(ps)}</b>` : '';
                    const fond = (c, cote) => c ? `<span class="rf-mm-fl ${cote}" style="background-image:url(https://flagcdn.com/w320/${c}.png)"></span>` : '';
                    li.innerHTML = `<div class="rf-mm-l" role="button" tabindex="0">${fond(m.joueur1_drapeau, 'g')}${m.joueur2_nom ? fond(m.joueur2_drapeau, 'd') : ''}<span class="j j1">${coach(m.joueur1_player_id, m.joueur1_coach)}${nomDe(m.joueur1_nom, m.joueur1_player_id, m.joueur1_rival_id)}${rang(m.joueur1_classement)}</span><span class="vs">–</span><span class="j j2">${m.joueur2_nom ? nomDe(m.joueur2_nom, m.joueur2_player_id, m.joueur2_rival_id) + rang(m.joueur2_classement) + coach(m.joueur2_player_id, m.joueur2_coach) : '—'}</span><em>${court(m.numero_tour)}</em><i></i></div><div class="rf-mm-detail" hidden></div>`;
                    const ligne = $('.rf-mm-l', li), detail = $('.rf-mm-detail', li);
                    const basculer = e => {
                        if (e.target.closest('a')) return;
                        if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
                        e.preventDefault();
                        if (!detail.childElementCount) detail.append(creerCarteBot(m, t));
                        detail.hidden = !detail.hidden;
                        li.classList.toggle('ouvert', !detail.hidden);
                    };
                    ligne.addEventListener('click', basculer);
                    ligne.addEventListener('keydown', basculer);
                    ul.append(li);
                });
                const boutons = $$('.rf-mm-tours button', d);
                boutons.forEach(b => b.addEventListener('click', () => { tourChoisi[k] = b.dataset.tour; filtrer(); }));
                d.rfTournoi = k;
                blocs.append(d);
            });
            filtrer();
        };
        const filtrer = () => {
            const q = cherche.value.trim().toLowerCase();
            $$('.rf-mm-t', blocs).forEach(d => {
                let n = 0;
                $$('.rf-mm-ligne', d).forEach(li => {
                    const ok = q ? li.dataset.texte.includes(q) : li.dataset.tour === tourChoisi[d.rfTournoi];
                    li.hidden = !ok; if (ok) n++;
                });
                $$('.rf-mm-tours button', d).forEach(b => b.classList.toggle('on', !q && b.dataset.tour === tourChoisi[d.rfTournoi]));
                const tr = $('.rf-mm-tours', d); if (tr) tr.hidden = !!q;
                d.hidden = !!q && !n;
                if (q && n) d.open = true;
            });
        };
        cherche.addEventListener('input', filtrer);
        suivre(autres, rendreTous);
    }
    // Tableau d'un tournoi (2026-12-19) : meme style que « Resultats » - drapeaux en
    // degrade, sets en colonnes facon tableau de score, tetes de serie en pastilles,
    // tours abreges ; sur mobile, un tour a la fois avec des pastilles pour changer.
    function tableauTournoi(p) {
        const br = $('.bracket', p);
        if (!br || br.dataset.rf) return;
        br.dataset.rf = '1';
        const court = t => String(t || '').replace(/^(\d+)e de finale$/, '$1è').replace(/^(\d\/\d) finale$/, '$1').replace(/^Demi-finale$/, '1/2');
        const codeDrapeau = n => { const img = n && $('img.flag-icon', n); const m = img && /flagcdn\.com\/[^/]+\/([a-z-]+)\.png/.exec(img.src); return m ? m[1] : ''; };
        const rounds = $$('.bracket-round', br);
        // drapeau du vainqueur, lu avant de transformer les lignes
        const derniere = rounds.filter(r => !r.classList.contains('bracket-round-vainqueur')).pop();
        const ligneChampion = derniere && $$('.bracket-match-row', derniere).find(r => $('.bracket-vainqueur', r));
        const drapeauChampion = codeDrapeau(ligneChampion);
        rounds.forEach(r => { const t = $('.bracket-round-title', r); if (t) t.textContent = court(t.textContent.trim()); });
        $$('.bracket-match', br).forEach(match => {
            if (match.classList.contains('bracket-match-final')) return;
            const rows = $$('.bracket-match-row', match);
            const sc = $('.bracket-score', match);
            let sets = null;
            if (sc && rows.length === 2) {
                const parsed = sc.textContent.split(',').map(x => /^(\d+)-(\d+)(?:\s*\(\d+\))?$/.exec(x.trim()));
                if (parsed.length && parsed.every(Boolean)) sets = parsed;
            }
            rows.forEach((row, i) => {
                const code = codeDrapeau(row);
                if (code) { $('img.flag-icon', row).remove(); row.insertAdjacentHTML('afterbegin', `<span class="rf-tb-fl" style="background-image:url(https://flagcdn.com/w160/${code}.png)"></span>`); }
                const jr = $('.bracket-joueur', row); if (jr) jr.title = jr.textContent.trim(); // nom complet au survol s'il est coupe
                const seed = $('.bracket-seed', row);
                if (seed) { seed.textContent = seed.textContent.replace(/[[\]]/g, '').trim(); seed.hidden = !seed.textContent; }
                if (sets) row.append(el('rf-tb-sets', sets.map(s => { const a = +s[1], b = +s[2], moi = i ? b : a, lui = i ? a : b; return `<span${moi > lui ? ' class="g"' : ''}>${moi}</span>`; }).join('')));
            });
            if (sc && sets) { sc.classList.add('rf-tb-lien'); sc.style.width = (sets.length * (matchMedia('(min-width:761px)').matches ? 15 : 20) + 16) + 'px'; }
            else if (sc) sc.classList.add('rf-tb-brut');
            if ($('.bracket-moi', match)) match.classList.add('rf-tb-moi');
        });
        const fin = $('.bracket-match-final', br);
        if (fin) {
            fin.insertAdjacentHTML('afterbegin', (drapeauChampion ? `<span class="rf-tb-fl" style="background-image:url(https://flagcdn.com/w320/${drapeauChampion}.png)"></span>` : '')
                + '<svg class="rf-tb-coupe" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v4a5 5 0 0 1-10 0V4zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 13v4M8 20h8M9 17h6"/></svg>');
        }
        // mobile : colonnes qu'on fait glisser a partir du tour choisi (2026-12-29, comme l'appli)
        const nav = el('rf-tb-tours', rounds.map((r, i) => `<button type="button" data-i="${i}">${($('.bracket-round-title', r) || {}).textContent || i + 1}</button>`).join(''));
        const voir = i => {
            rounds.forEach((r, j) => { r.classList.toggle('rf-on', j === i); r.classList.toggle('rf-avant', j < i); });
            br.scrollLeft = 0;
            $$('button', nav).forEach(b => b.classList.toggle('on', +b.dataset.i === i));
        };
        nav.addEventListener('click', e => { const b = e.target.closest('button'); if (b) voir(+b.dataset.i); });
        // mobile, comme l'appli : lettre A, B, C... sur chaque match du 1er tour ; aux tours
        // suivants, une place inconnue dit d'ou elle sort (« X ou Y » si le match qui la
        // donne a ses 2 joueurs, sinon « Vainqueur A a D ») (2026-12-20)
        const lettre = n => { let o = ''; do { o = String.fromCharCode(65 + (n % 26)) + o; n = Math.floor(n / 26) - 1; } while (n >= 0); return o; };
        const provenance = (tour, place) => {
            const taille = 2 ** (tour - 1), debut = place * taille, fin = debut + taille - 1;
            if (taille === 1) return lettre(debut);
            if (taille <= 4) return Array.from({ length: taille }, (_, i) => lettre(debut + i)).join(', ');
            return `${lettre(debut)} à ${lettre(fin)}`;
        };
        const echapT = t => String(t || '').replace(/[&<>"]/g, '');
        const classiques = rounds.filter(r => $('.bracket-match-wrap[data-round-index]', r));
        classiques.forEach((r, i) => {
            const wraps = $$(':scope > .bracket-match-wrap', r);
            r.classList.add('rf-tb-paires');
            wraps.forEach((w, k) => w.classList.add(k % 2 ? 'rf-p2' : 'rf-p1'));
            if (i === 0) {
                wraps.forEach((w, k) => { const m = $('.bracket-match', w); if (m && !$('.rf-tb-lettre', m)) m.insertAdjacentHTML('afterbegin', `<b class="rf-tb-lettre">${lettre(k)}</b>`); });
                return;
            }
            const avant = $$(':scope > .bracket-match-wrap', classiques[i - 1]);
            wraps.forEach((w, k) => {
                $$('.bracket-match-row', w).slice(0, 2).forEach((row, j) => {
                    const tbd = $('.bracket-tbd', row);
                    if (!tbd || $('.rf-tb-prov', tbd)) return;
                    const place = 2 * k + j, source = avant[place];
                    // adversaire « BYE » : le joueur est deja qualifie pour ce tour (2026-12-20)
                    const lignesSrc = source ? $$('.bracket-match-row', source).slice(0, 2) : [];
                    const exempt = lignesSrc.length === 2 && lignesSrc.some(l => $('.bracket-bye', l)) ? lignesSrc.find(l => { const jj = $('.bracket-joueur', l); return jj && !jj.classList.contains('bracket-bye') && !jj.classList.contains('bracket-tbd'); }) : null;
                    if (exempt) {
                        const copie = exempt.cloneNode(true);
                        $$('.rf-tb-sets,.bracket-check', copie).forEach(x => x.remove());
                        $$('.bracket-vainqueur', copie).forEach(x => x.classList.remove('bracket-vainqueur'));
                        row.innerHTML = copie.innerHTML;
                        row.classList.add('rf-tb-exempte');
                        row.title = 'Qualifié directement (adversaire BYE)';
                        return;
                    }
                    tbd.innerHTML = `<span class="rf-tb-q">?</span><span class="rf-tb-prov">À déterminer</span>`; // 2026-12-29 : plus de « A, B ou C »
                });
            });
        });
        let depart = rounds.map(r => !!$('.bracket-moi', r)).lastIndexOf(true);
        if (depart < 0) depart = rounds.map(r => !!$('.bracket-score', r)).lastIndexOf(true);
        br.before(nav);
        voir(Math.max(0, depart));
        // toucher un match : lui et tous les matchs qui peuvent y mener sont entoures en
        // jaune (comme le survol du tableau de base) ; retoucher le meme match enleve (2026-12-29)
        br.addEventListener('click', e => {
            if (e.target.closest('a,button')) return;
            const w = e.target.closest('.bracket-match-wrap[data-round-index]');
            const deja = w && w.classList.contains('rf-tb-choisi');
            $$('.rf-tb-sel', br).forEach(x => x.classList.remove('rf-tb-sel', 'rf-tb-choisi'));
            if (!w || deja) return;
            const r = +w.dataset.roundIndex, o = +w.dataset.ordre;
            w.classList.add('rf-tb-sel', 'rf-tb-choisi');
            for (let k = 1; r - k >= 0; k++) {
                const l = 2 ** k;
                for (let i = 0; i < l; i++) { const c = $(`.bracket-match-wrap[data-key="${r - k}-${o * l + i}"]`, br); if (c) c.classList.add('rf-tb-sel'); }
            }
        });
    }
    // Calendrier (2026-12-20) : frise de toute la saison (une barre par semaine, couleur de
    // la surface, hauteur selon la categorie, mes inscriptions reperees), filtres par
    // categorie / « mes tournois », semaines regroupees par saison de surface, cartes
    // avec pastille de categorie et jauge d'inscrits. Les cartes et leurs boutons restent
    // ceux de tournois.html (deplaces, jamais recrees).
    function pageCalendrier(inner) {
        const classique = $('#vue-classique'), cal = $('#calendrier-container'), passes = $('#tournois-passes-list'), vps = $('#vue-par-semaine');
        if (!classique || !cal || !passes) return;
        const racine = classique.parentElement;
        const lire = f => { try { return f(); } catch (e) { return undefined; } };
        const RANG = { slam: 5, finals: 4, 1000: 3, 500: 2, 250: 1, cd: 0 };
        const NOM_CAT = { slam: 'Grand Chelem', finals: 'Masters', 1000: '1000', 500: '500', 250: '250', cd: 'Coupe' };
        const SAISON = { dur: 'Saison sur dur', 'dur-indoor': 'Saison en salle', terre: 'Saison sur terre battue', herbe: 'Saison sur gazon', cd: 'Compétition par équipes' };
        const infoCarte = c => {
            const m = /tournoi-card-(dur-indoor|dur|terre|herbe)/.exec(c.className);
            const meta = ($('.tournoi-card-meta', c) || {}).textContent || '';
            const k = /Grand Chelem/.test(meta) ? 'slam' : /Masters \(fin/.test(meta) ? 'finals' : (/(?:ATP|WTA) (\d+)/.exec(meta) || [])[1] || 'cd';
            const moi = !!$('.tournoi-desinscription-btn', c) || /🎾/.test(c.textContent) || /Ton résultat|Vainqueur ·|Éliminé/.test(($('.tournoi-resultat', c) || {}).textContent || '');
            const coeur = !!$('.tournoi-coeur-btn.active', c);
            return { pos: Number(c.dataset.pos) || 0, surf: m ? m[1] : 'cd', cat: k, moi, coeur };
        };
        const barre = el('rf-ca-haut');
        barre.innerHTML = `<div class="rf-ca-frise" role="list" aria-label="Saison semaine par semaine"></div>
            <div class="rf-ca-legende"><span><i class="s-dur"></i>Dur</span><span><i class="s-dur-indoor"></i>Salle</span><span><i class="s-terre"></i>Terre</span><span><i class="s-herbe"></i>Gazon</span><span><i class="moi"></i>Mes tournois</span><span><i class="coeur"></i>Inscription auto</span><span><i class="ici"></i>Cette semaine</span></div>
            <div class="rf-ca-filtres"><button type="button" data-f="tous" class="on">Tous</button><button type="button" data-f="slam">Grand Chelem</button><button type="button" data-f="1000">1000</button><button type="button" data-f="500">500</button><button type="button" data-f="250">250</button><button type="button" data-f="moi" class="rf-ca-moi">Mes tournois</button></div>`;
        // au-dessus des deux vues (engrenage : « semaines futures » ou « par semaine »)
        classique.before(barre);
        let filtre = 'tous';
        $('.rf-ca-filtres', barre).addEventListener('click', e => {
            const b = e.target.closest('button'); if (!b) return;
            filtre = filtre === b.dataset.f && b.dataset.f !== 'tous' ? 'tous' : b.dataset.f;
            $$('button', e.currentTarget).forEach(x => x.classList.toggle('on', x.dataset.f === filtre));
            filtrer();
        });
        const cacher = (n, v) => { if (n.hidden !== v) n.hidden = v; };
        const filtrer = () => {
            $$('.tournoi-card[data-pos]', racine).forEach(c => {
                const i = c.rfInfo || (c.rfInfo = infoCarte(c));
                cacher(c, !(filtre === 'tous' || (filtre === 'moi' ? i.moi || i.coeur : filtre === 'slam' ? i.cat === 'slam' || i.cat === 'finals' : i.cat === filtre)));
            });
            $$('.rf-ca-sem', racine).forEach(r => { cacher(r, !$$('.tournoi-card', r).some(c => !c.hidden)); });
            $$('.rf-ca-saison', racine).forEach(s => { cacher(s, !$$('.rf-ca-sem', s).some(r => !r.hidden)); });
        };
        const habiller = c => {
            if (c.dataset.rfCa) return;
            const i = c.rfInfo = infoCarte(c);
            c.dataset.rfCa = '1';
            c.classList.add('rf-ca-carte');
            if (i.moi) c.classList.add('rf-ca-inscrit'); else if (i.coeur) c.classList.add('rf-ca-auto');
            const nom = $('.tournoi-card-name', c);
            if (nom && i.cat !== 'cd') {
                const etiq = i.moi ? '<span class="rf-ca-etiq moi">✓ Inscrit</span>' : i.coeur ? '<span class="rf-ca-etiq coeur">♥ Inscription auto</span>' : '';
                nom.insertAdjacentHTML('beforebegin', `<div class="rf-ca-pastilles"><span class="rf-ca-cat c-${i.cat}">${NOM_CAT[i.cat]}</span>${etiq}</div>`);
            }
            const meta = $('.tournoi-card-meta', c);
            if (!meta || i.cat === 'cd') return;
            const m = /(\d+)\/(\d+) inscrits/.exec(meta.textContent);
            meta.textContent = meta.textContent.replace(/^(?:Grand Chelem|Masters \(fin de saison\)|(?:ATP|WTA) \d+) · /, '').replace(/ · \d+\/\d+ inscrits/, '');
            if (m) {
                const pc = Math.min(100, Math.round(100 * m[1] / m[2]));
                meta.insertAdjacentHTML('afterend', `<div class="rf-ca-jauge" title="${m[1]} inscrits sur ${m[2]} places"><i style="width:${pc}%"></i><span>${m[1]}/${m[2]} inscrits</span></div>`);
            }
        };
        // une ligne par semaine, regroupees par saison de surface (surface majoritaire)
        const grouper = (cont, prefixe) => {
            const ent = $$(':scope > .tournoi-semaine-header', cont);
            if (!ent.length) return;
            let saison = null, cleSaison = '';
            ent.forEach(h => {
                const grille = h.nextElementSibling;
                if (!grille || !grille.classList.contains('tournoi-grid')) return;
                const infos = $$('.tournoi-card', grille).map(c => c.rfInfo || infoCarte(c));
                const poids = {};
                infos.forEach(i => { poids[i.surf] = (poids[i.surf] || 0) + 10 + RANG[i.cat]; });
                const top = infos.slice().sort((a, b) => poids[b.surf] - poids[a.surf] || RANG[b.cat] - RANG[a.cat])[0] || { surf: 'cd', pos: 0 };
                const pos = Number((/\d+/.exec(h.textContent) || [])[0]) || top.pos;
                const cs = top.surf === 'cd' && saison ? cleSaison : top.surf;
                if (!saison || cs !== cleSaison) {
                    saison = el('rf-ca-saison s-' + cs, `<h3><span>${SAISON[cs] || ''}</span><small></small></h3>`);
                    saison.debut = pos; cleSaison = cs;
                    h.before(saison);
                }
                saison.fin = pos;
                const regain = pos >= 5 && (pos - 5) % 4 === 0;
                const enCours = h.classList.contains('bande-semaine-en-cours');
                // date reelle de la semaine (remplie par tournois.html, poserDatesSemaines, 2026-12-25)
                // tournoi sur 2 semaines (7 tours : Grand Chelem, Masters 1000 a 96) : S36-37 et dates
                // des deux semaines (2026-12-26)
                const deux = $$('.tournoi-card-meta', grille).some(m => /\b7 tours\b/.test(m.textContent));
                const date = h.dataset.sem ? `<small class="rf-ca-date" data-sem="${h.dataset.sem}"${deux ? ` data-sem2="${Number(h.dataset.sem) + 1}"` : ''} style="background:none;border:0;padding:0;color:var(--doux)"></small>` : '';
                const ligne = el('rf-ca-sem' + (enCours ? ' ici' : ''), `<div class="rf-ca-num"><b>S${pos}${deux ? '-' + (pos + 1) : ''}</b>${enCours ? '<small class="ici">Cette semaine</small>' : ''}${regain ? '<small>+5 énergie</small>' : ''}${date}</div>`);
                ligne.id = prefixe + pos;
                saison.append(ligne);
                ligne.append(grille);
                h.remove();
            });
            $$('.rf-ca-saison', cont).forEach(s => { $('small', s).textContent = s.debut === s.fin ? `Semaine ${s.debut}` : `Semaines ${s.debut} à ${s.fin}`; });
        };
        let prevu = null, friseHtml = '';
        const construire = () => {
            prevu = null;
            const parSem = vps && !vps.hidden && vps.childElementCount;
            if (!parSem && !(passes.childElementCount && cal.childElementCount)) return;
            $$('.tournoi-card[data-pos]', racine).forEach(habiller);
            grouper(cal, 'rf-ca-s');
            if (vps) grouper(vps, 'rf-ca-v');
            // tournois passes : replies en bas
            if (!passes.closest('.rf-ca-passes')) {
                const titre = passes.previousElementSibling;
                const d = document.createElement('details');
                d.className = 'rf-ca-passes';
                d.innerHTML = '<summary><span>Tournois passés</span><small></small></summary>';
                passes.before(d);
                d.append(passes);
                if (titre && titre.classList.contains('stats-header')) titre.remove();
            }
            const nbPasses = `${$$('.tournoi-card', passes).length} tournoi(s) cette saison`;
            const sp = $('.rf-ca-passes small', classique);
            if (sp.textContent !== nbPasses) sp.textContent = nbPasses;
            // frise de la saison
            const parPos = {};
            $$('.tournoi-card[data-pos]', racine).forEach(c => {
                const i = c.rfInfo; if (!i || !i.pos) return;
                const p = parPos[i.pos] || (parPos[i.pos] = { top: null, moi: false, coeur: false, passe: false });
                if (!p.top || RANG[i.cat] > RANG[p.top.cat]) p.top = i;
                p.moi = p.moi || i.moi; p.coeur = p.coeur || i.coeur;
                p.passe = p.passe || c.dataset.source === 'passe';
            });
            const ph = lire(() => phaseCourante);
            const ici = ph && ph.type === 'tournoi' ? ph.positionSemaine : 0;
            const max = Math.max(49, ...Object.keys(parPos).map(Number));
            let html = '';
            for (let s = 1; s <= max; s++) {
                const p = parPos[s];
                const h = p ? { slam: 100, finals: 90, 1000: 74, 500: 56, 250: 40, cd: 30 }[p.top.cat] : 14;
                const titre = p ? `Semaine ${s}` + (p.moi ? ' · mon tournoi' : p.coeur ? ' · inscription programmée' : '') : `Semaine ${s} · pas de tournoi`;
                html += `<button type="button" role="listitem" class="${p ? 's-' + p.top.surf : 'vide'}${p && p.passe ? ' passe' : ''}${s === ici ? ' ici' : ''}" data-s="${s}" title="${titre}" style="--h:${h}%">${p && p.moi ? '<i class="moi"></i>' : p && p.coeur ? '<i class="coeur"></i>' : ''}</button>`;
            }
            if (html !== friseHtml) { friseHtml = html; $('.rf-ca-frise', barre).innerHTML = html; }
            filtrer();
        };
        $('.rf-ca-frise', barre).addEventListener('click', e => {
            const b = e.target.closest('button[data-s]'); if (!b) return;
            const s = b.dataset.s;
            const parSem = vps && !vps.hidden;
            let cible = document.getElementById((parSem ? 'rf-ca-v' : 'rf-ca-s') + s);
            if (!cible && !parSem) {
                const c = $(`#semaine-tournois-list .tournoi-card[data-pos="${s}"]`) || $(`#tournois-passes-list .tournoi-card[data-pos="${s}"]`);
                if (c && c.closest('.rf-ca-passes')) c.closest('.rf-ca-passes').open = true;
                cible = c;
            }
            if (cible) { cible.hidden = false; cible.scrollIntoView({ behavior: 'smooth', block: 'center' }); cible.classList.add('rf-ca-flash'); setTimeout(() => cible.classList.remove('rf-ca-flash'), 1400); }
        });
        new MutationObserver(() => { clearTimeout(prevu); prevu = setTimeout(construire, 120); }).observe(racine, { childList: true, subtree: true });
        construire();
    }
    // Classements (2026-12-20) : podium des 3 premiers, carte « ta position » (ecart avec
    // les voisins), drapeau fondu au bord gauche de chaque ligne, barre de points relative
    // au premier, lignes de coupure (Top 8 qualifies Masters en Race, Top 10 en Live).
    // Les lignes restent celles de classements.html (liens, boutons « ? », recherche).
    function pageClassements() {
        const corps = $('#classement-body'), wrap = $('#classement-table-wrap'), champ = $('#classement-recherche');
        if (!corps || !wrap) return;
        const lire = f => { try { return f(); } catch (e) { return undefined; } };
        const haut = el('rf-cl-haut');
        wrap.before(haut);
        const codeDrap = img => ((img && /flagcdn\.com\/[^/]+\/([a-z-]+)\.png/.exec(img.src)) || [])[1];
        const ROND = c => `https://hatscripts.github.io/circle-flags/flags/${c}.svg`;
        const rondir = img => {
            if (img.classList.contains('rf-rond')) return;
            const c = codeDrap(img); if (!c) return;
            const avant = img.src;
            img.classList.add('rf-rond');
            img.onerror = () => { img.onerror = null; img.classList.remove('rf-rond'); img.src = avant; };
            img.src = ROND(c);
        };
        const ordinal = n => n === 1 ? '1er' : n + 'e';
        const nombre = n => Number(n).toLocaleString('fr-FR');
        const habiller = () => {
            const lignes = $$(':scope > tr', corps).filter(tr => tr.querySelector('td.rang'));
            if (lignes.length && lignes[0].dataset.rfCl) return;
            $$('.rf-cl-coupe', corps).forEach(x => x.remove());
            const circuit = lire(() => circuitCourant), type = lire(() => typeCourant);
            const pts = tr => parseInt((($('td.pts', tr) || {}).textContent || '0').replace(/\D/g, ''), 10) || 0;
            const max = Math.max(1, ...lignes.slice(0, 1).map(pts));
            const infos = lignes.map(tr => {
                tr.dataset.rfCl = '1';
                const tds = tr.children;
                const rang = parseInt(($('td.rang', tr) || {}).textContent, 10) || 0;
                const cNom = $('.classement-joueur-cell > span:last-child', tr) || tds[1];
                const drapeaux = $$('img.flag-icon', cNom);
                const code = drapeaux.length === 1 && circuit !== 'coach' ? codeDrap(drapeaux[0]) : null;
                const p = pts(tr);
                // drapeaux ronds (pastilles) ; en vue detaillee, en badge sur la photo
                if (code) {
                    const td = cNom.closest('td');
                    td.classList.add('rf-cl-nomdrap');
                    td.insertAdjacentHTML('afterbegin', `<span class="rf-cl-ldrap" style="background-image:url(https://flagcdn.com/w320/${code}.png)"></span>`);
                } else drapeaux.forEach(rondir);
                const tdPts = $('td.pts', tr);
                if (tdPts && !$('.rf-cl-barre', tdPts)) tdPts.insertAdjacentHTML('beforeend', `<i class="rf-cl-barre" style="--p:${Math.round(100 * p / max)}%"></i>`);
                const avatar = $('.classement-avatar img', tr);
                let nomPodium = cNom.innerHTML;
                if (circuit === 'coach' && /\(/.test(cNom.textContent)) {
                    const a = $('a', cNom), t = cNom.textContent.split(' (')[0].trim().replace(/[&<>"]/g, '');
                    nomPodium = a ? `<a href="${a.getAttribute('href')}">${t}</a>` : t;
                }
                return { tr, rang, p, code, nom: cNom.innerHTML, nomPodium, avatar: avatar && !$('.classement-avatar-generique', tr) ? avatar.getAttribute('src') : null, moi: tr.classList.contains('classement-moi'), evol: ($('.classement-evol', tr) || {}).outerHTML || '' };
            });
            // lignes de coupure
            const coupes = circuit === 'coach' ? [] : type === 'race' ? [[8, 'Qualifiés pour les Masters'], [30, 'Top 30']] : type === 'live' ? [[10, 'Top 10']] : [];
            coupes.forEach(([n, texte]) => {
                if (infos[n - 1] && infos[n]) infos[n - 1].tr.insertAdjacentHTML('afterend', `<tr class="rf-cl-coupe"><td colspan="9"><span>▲ ${texte}</span></td></tr>`);
            });
            // podium + ta position
            haut.innerHTML = '';
            if (infos.length < 3) return;
            const podium = el('rf-cl-podium');
            [1, 0, 2].forEach(k => {
                const j = infos[k];
                const carte = el('rf-cl-marche m' + (k + 1) + (j.moi ? ' moi' : ''), `${j.code ? `<span class="rf-cl-pdrap" style="background-image:url(https://flagcdn.com/w640/${j.code}.png)"></span>` : ''}
                    <b class="rf-cl-prang">${j.rang}</b>
                    ${j.avatar ? `<span class="rf-cl-photo"><img src="${j.avatar}" alt=""></span>` : ''}
                    <div class="rf-cl-pnom">${j.nomPodium}</div>
                    <div class="rf-cl-ppts"><b>${nombre(j.p)}</b> pts ${j.evol}</div>`);
                podium.append(carte);
            });
            const moi = infos.find(j => j.moi);
            if (moi) {
                const dessus = infos[infos.indexOf(moi) - 1], dessous = infos[infos.indexOf(moi) + 1];
                let ecart = '';
                if (dessus) ecart += `<span>à <b>${nombre(dessus.p - moi.p)} pts</b> du ${ordinal(dessus.rang)}</span>`;
                if (dessous) ecart += `<span><b>${nombre(moi.p - dessous.p)} pts</b> d'avance sur le ${ordinal(dessous.rang)}</span>`;
                const carte = el('rf-cl-moi', `<div class="rf-cl-mrang"><small>Ta position</small><b>${ordinal(moi.rang)}</b></div><div class="rf-cl-mnom">${moi.nom}<div class="rf-cl-mecart">${ecart}</div></div><div class="rf-cl-mpts"><b>${nombre(moi.p)}</b><small>points</small></div>`);
                carte.title = 'Voir ma ligne dans le classement';
                carte.addEventListener('click', e => {
                    if (e.target.closest('a')) return;
                    moi.tr.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    moi.tr.classList.add('rf-ca-flash'); setTimeout(() => moi.tr.classList.remove('rf-ca-flash'), 1400);
                });
                haut.append(carte);
            }
            haut.append(podium);
            haut.hidden = !!(champ && champ.value.trim());
        };
        suivre(corps, habiller);
        if (champ) champ.addEventListener('input', () => { haut.hidden = !!champ.value.trim() || !haut.childElementCount; });
    }
    // Regles (2026-12-20) : chapitres numerotes, texte dans un panneau, titre de chapitre
    // en haut et « chapitre precedent / suivant » en bas. Le texte lui-meme ne change pas.
    function pageRegles() {
        const boutons = $$('.tabs-nav .tab-btn');
        const total = boutons.length;
        const num = i => String(i + 1).padStart(2, '0');
        boutons.forEach((b, i) => {
            b.dataset.titre = b.textContent.trim();
            b.insertAdjacentHTML('afterbegin', `<small class="rf-rg-num">${num(i)}</small>`);
        });
        const aller = i => {
            boutons[i].click();
            const nav = $('.tabs-nav');
            const haut = (nav && matchMedia('(max-width:760px)').matches ? nav : $('#tab-' + boutons[i].dataset.tab)).getBoundingClientRect().top + scrollY - 16;
            if (scrollY > haut) scrollTo({ top: haut, behavior: 'smooth' });
        };
        boutons.forEach((b, i) => {
            const p = $('#tab-' + b.dataset.tab);
            if (!p) return;
            p.insertAdjacentHTML('afterbegin', `<div class="rf-rg-tete"><small>Chapitre ${i + 1} sur ${total}</small><h2>${b.dataset.titre.replace(/</g, '&lt;')}</h2></div>`);
            const pied = el('rf-rg-pied');
            if (i > 0) pied.insertAdjacentHTML('beforeend', `<button type="button" class="rf-rg-prec" data-i="${i - 1}"><small>← Précédent</small>${boutons[i - 1].dataset.titre.replace(/</g, '&lt;')}</button>`);
            if (i < total - 1) pied.insertAdjacentHTML('beforeend', `<button type="button" class="rf-rg-suiv" data-i="${i + 1}"><small>Suivant →</small>${boutons[i + 1].dataset.titre.replace(/</g, '&lt;')}</button>`);
            pied.addEventListener('click', e => { const x = e.target.closest('button'); if (x) aller(+x.dataset.i); });
            p.append(pied);
        });
    }
    // Ma collection (2026-12-20) : resume par rarete en haut, progression par joueur,
    // les 4 cases toujours sur une ligne (aussi sur telephone).
    function pageCollection() {
        const album = $('#album');
        if (!album) return;
        const resume = el('rf-co-resume');
        album.before(resume);
        const RARETES = [['commune', 'Commune'], ['rare', 'Rare'], ['epique', 'Épique'], ['legendaire', 'Légendaire']];
        suivre(album, () => {
            const pages = $$('.page-joueur', album);
            pages.forEach(p => {
                const slots = $$('.slot', p), eus = slots.filter(s => !$('.case-vide', s)).length;
                const qui = $('.qui', p);
                if (!qui) return;
                let prog = $('.rf-co-prog', qui);
                const html = `<span><b>${eus}</b>/${slots.length} raretés</span><span class="barre"><i style="width:${slots.length ? Math.round(100 * eus / slots.length) : 0}%"></i></span>`;
                if (!prog) { prog = el('rf-co-prog'); qui.append(prog); }
                if (prog.innerHTML !== html) prog.innerHTML = html;
                p.classList.toggle('rf-co-complet', !!slots.length && eus === slots.length);
            });
            // nombre de pages qui ont chaque rarete (les cases sont dans l'ordre commune, rare, epique, legendaire)
            const html = pages.length ? RARETES.map(([r, nom], i) => {
                const n = pages.filter(p => { const s = $$('.slot', p)[i]; return s && !$('.case-vide', s); }).length;
                return `<div class="rf-co-tuile" style="--c:var(--r-${r})"><small>${nom}</small><b>${n}<span>/${pages.length}</span></b></div>`;
            }).join('') : '';
            if (resume.innerHTML !== html) resume.innerHTML = html;
        });
    }
    // Annuaire (2026-12-20) : cartes au lieu du tableau. Joueurs regroupes par nation
    // (bandeau avec le drapeau en fondu), coach en pastille ; onglet Coach en cartes avec
    // l'avatar du coach et ses 2 joueurs ; recherche instantanee (nom, coach, pays).
    function pageAnnuaire() {
        document.body.classList.add('rf-annuaire');
        const corps = $('#annuaire-body');
        if (!corps) return;
        const table = corps.closest('table');
        const esc = t => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const sansAccent = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        const code = n => { const img = n && $('img.flag-icon', n); const m = img && /flagcdn\.com\/[^/]+\/([a-z-]+)\.png/.exec(img.src); return m ? m[1] : ''; };
        const drap = (c, cls, w) => c ? `<span class="${cls}" style="background-image:url(https://flagcdn.com/${w}/${c}.png)"></span>` : '';
        const rech = el('rf-an-rech', '<input type="search" placeholder="Rechercher un joueur, un coach, un pays…" aria-label="Rechercher dans l\'annuaire">');
        const zone = el('rf-an');
        table.before(rech, zone);
        table.classList.add('rf-an-cache');
        const champ = $('input', rech);
        function filtrer() {
            const q = sansAccent(champ.value.trim());
            $$('.rf-an-carte', zone).forEach(c => { c.hidden = !!q && !c.dataset.q.includes(q); });
            $$('.rf-an-nat', zone).forEach(s => { s.hidden = !!q && !$$('.rf-an-carte', s).some(c => !c.hidden); });
            const vide = $('.rf-an-vide', zone);
            if (vide) vide.hidden = !q || $$('.rf-an-carte', zone).some(c => !c.hidden);
        }
        champ.addEventListener('input', filtrer);
        function construire() {
            const lignes = $$('tr', corps);
            const coachs = /Joueur ATP/.test(($('#annuaire-thead') || {}).textContent || '');
            const sig = (coachs ? 'c' : 'j') + lignes.length + ':' + corps.textContent.length;
            if (zone.dataset.sig === sig) return;
            zone.dataset.sig = sig;
            const hint = $('.match-hint', corps);
            if (hint) { zone.innerHTML = `<p class="match-hint">${esc(hint.textContent)}</p>`; return; }
            let html = '';
            if (!coachs) {
                let nation = null, ouvert = false;
                lignes.forEach(tr => {
                    if (tr.classList.contains('classement-separateur')) {
                        const lien = $('a', tr), nb = (/\((\d+)\)/.exec(tr.textContent) || [])[1] || '';
                        nation = { code: code(tr), nom: lien ? lien.textContent.trim() : '', href: lien ? lien.getAttribute('href') : '#' };
                        if (ouvert) html += '</div></section>';
                        html += `<section class="rf-an-nat"><a class="rf-an-ntete" href="${esc(nation.href)}">${drap(nation.code, 'rf-an-ndrap', 'w640')}<b>${esc(nation.nom)}</b><small>${nb} joueur${nb > 1 ? 's' : ''}</small></a><div class="rf-an-grille">`;
                        ouvert = true;
                        return;
                    }
                    const liens = $$('a', tr);
                    if (liens.length < 2) return;
                    const [j, c] = liens, cap = tr.textContent.includes('🎽');
                    const q = sansAccent([j.textContent, c.textContent, nation && nation.nom].join(' '));
                    // le drapeau est deja sur le bandeau du pays : la carte montre le classement Live
                    const rang = j.dataset.rang;
                    html += `<div class="rf-an-carte${tr.classList.contains('coach-absent') ? ' absent' : ''}" data-q="${esc(q)}"${tr.title ? ` title="${esc(tr.title)}"` : ''}>${rang ? `<span class="rf-an-rang" title="Classement Live"><small>N°</small>${esc(rang)}</span>` : ''}`
                        + `<a class="rf-an-nom" href="${esc(j.getAttribute('href'))}">${esc(j.textContent.trim())}</a>`
                        + `<span class="rf-an-pied"><a class="rf-an-coach" href="${esc(c.getAttribute('href'))}">${esc(c.textContent.trim())}</a>${cap ? '<span class="rf-an-cap" title="Capitaine de la Coupe Davis / BJK Cup">Capitaine</span>' : ''}</span></div>`;
                });
                if (ouvert) html += '</div></section>';
            } else {
                html += '<div class="rf-an-grille rf-an-coachs">';
                lignes.forEach(tr => {
                    const td = $$('td', tr);
                    if (td.length < 3) return;
                    const c = $('a', td[0]);
                    if (!c) return;
                    const pseudo = c.textContent.trim(), av = c.dataset.avatar;
                    const joueur = (cell, circ) => {
                        const a = $('a', cell);
                        return a ? `<a class="rf-an-j" href="${esc(a.getAttribute('href'))}"><small class="rf-pr-circ ${circ}">${circ.toUpperCase()}</small>${code(a) ? `<img src="https://flagcdn.com/w40/${code(a)}.png" alt="" loading="lazy" width="20" height="14">` : ''}<span>${esc(a.textContent.trim())}</span></a>`
                            : `<span class="rf-an-j vide"><small class="rf-pr-circ ${circ}">${circ.toUpperCase()}</small><span>—</span></span>`;
                    };
                    const q = sansAccent([pseudo, td[1].textContent, td[2].textContent].join(' '));
                    html += `<div class="rf-an-carte rf-an-c${tr.classList.contains('coach-absent') ? ' absent' : ''}" data-q="${esc(q)}"${tr.title ? ` title="${esc(tr.title)}"` : ''}>`
                        + `<a class="rf-an-av${av ? ' img' : ''}" href="${esc(c.getAttribute('href'))}"${av ? ` style="background-image:url('${esc(av)}')"` : ''} aria-hidden="true" tabindex="-1">${av ? '' : esc(pseudo.slice(0, 2).toUpperCase())}</a>`
                        + `<div class="rf-an-cinfo"><a class="rf-an-pseudo" href="${esc(c.getAttribute('href'))}">${esc(pseudo)}</a>${joueur(td[1], 'atp')}${joueur(td[2], 'wta')}</div></div>`;
                });
                html += '</div>';
            }
            zone.innerHTML = html + '<p class="match-hint rf-an-vide" hidden>Aucun résultat.</p>';
            filtrer();
        }
        suivre(corps, construire);
        const thead = $('#annuaire-thead');
        if (thead) new MutationObserver(construire).observe(thead, { childList: true, subtree: true });
    }
    // Pronostics (2026-12-20) : onglets avec pastille ATP/WTA et coche si prono pose,
    // progression tour par tour de la cascade, cartes choisies en surbrillance, et le
    // tableau du tournoi replie (il faisait plusieurs milliers de pixels de haut).
    function pagePronostics() {
        document.body.classList.add('rf-pronos');
        const nav = $('#tabs-nav'), panneaux = $('#tab-panels');
        if (nav) suivre(nav, () => $$('.tab-btn:not([data-rf])', nav).forEach(b => {
            b.dataset.rf = '1';
            const t = b.textContent, c = /\((ATP|WTA)\)/.exec(t), fait = /✓\s*$/.test(t);
            b.textContent = t.replace(/\s*\((ATP|WTA)\)/, '').replace(/\s*✓\s*$/, '');
            if (c) b.insertAdjacentHTML('afterbegin', `<small class="rf-pr-circ ${c[1].toLowerCase()}">${c[1]}</small>`);
            if (fait) { b.classList.add('rf-pr-fait'); b.insertAdjacentHTML('beforeend', '<i class="rf-pr-ok" title="Pronostic déjà posé">✓</i>'); }
        }));
        if (!panneaux) return;
        const TOURS = [['huitiemes', 'Huitièmes', 16], ['quarts', 'Quarts', 8], ['demies', 'Demies', 4], ['finale', 'Finale', 2], ['vainqueur-select', 'Vainqueur', 1]];
        suivre(panneaux, () => {
            // tableau du tournoi replie
            $$('.prono-tableau-zone:not([data-rf])', panneaux).forEach(z => {
                z.dataset.rf = '1';
                const d = document.createElement('details');
                d.className = 'rf-pr-tab';
                d.innerHTML = '<summary>Voir le tableau du tournoi<span aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></span></summary>';
                z.before(d);
                d.append(z);
            });
            // tableau au meme format que la fiche tournoi (drapeaux, sets, lettres sur mobile)
            $$('.prono-tableau-zone', panneaux).forEach(z => tableauTournoi(z));
            // cartes deja choisies
            $$('.style-tour-card', panneaux).forEach(c => {
                const s = $('select', c);
                if (s) c.classList.toggle('rf-pr-choisi', !!s.value);
            });
            $$('.prono-simple-select', panneaux).forEach(s => s.closest('.style-tour-grid').classList.add('rf-pr-simple'));
            // progression de la cascade
            $$('.prono-cascade-contenu', panneaux).forEach(c => {
                let etapes = c.previousElementSibling;
                if (!etapes || !etapes.classList.contains('rf-pr-etapes')) { etapes = el('rf-pr-etapes'); c.before(etapes); }
                let ouvert = true;
                const html = TOURS.map(([r, nom, n]) => {
                    const sel = $$(`select[data-round="${r}"]`, c), faits = sel.filter(s => s.value).length;
                    const etat = !sel.length ? 'verrou' : faits === n ? 'fini' : ouvert ? 'encours' : '';
                    if (sel.length && faits < n) ouvert = false;
                    return `<div class="rf-pr-etape ${etat}"><small>${nom}</small><b>${sel.length ? faits + '/' + n : '–'}</b><span class="barre"><i style="width:${Math.round(100 * faits / n)}%"></i></span></div>`;
                }).join('');
                if (etapes.innerHTML !== html) etapes.innerHTML = html;
            });
        });
    }
    // Statistiques (2026-12-20) : confrontations en lignes compactes (drapeaux fondus aux
    // bords, barre de domination), Pantheon avec podium et drapeaux comme Classements,
    // Records en grille de cartes (valeur en grand, drapeau du detenteur en fondu).
    // Badges en vraie forme d'ecusson (2026-12-20) : un ecusson colore selon le palier
    // (sombre, bronze, argent, or, platine, legende), etoiles = palier, barre de progression.
    const PALIERS_BADGE = {
        sombre: ['#4a5566', '#232b37', 0], bronze: ['#f0b27a', '#8a4f1f', 1], argent: ['#f4f6f9', '#7f8995', 2],
        or: ['#ffe27a', '#a87a08', 3], platine: ['#e3f6fd', '#5f93a8', 4], legende: ['#ffffff', '#8f7bff', 5]
    };
    function ecussonBadge(palier, id) {
        const [c1, c2, n] = PALIERS_BADGE[palier] || PALIERS_BADGE.sombre;
        const g = 'rfbg' + id;
        const etoile = (x, y, r) => { let d = ''; for (let i = 0; i < 10; i++) { const a = Math.PI / 5 * i - Math.PI / 2, rr = i % 2 ? r * 0.45 : r; d += (i ? 'L' : 'M') + (x + rr * Math.cos(a)).toFixed(1) + ' ' + (y + rr * Math.sin(a)).toFixed(1); } return `<path d="${d}Z"/>`; };
        let centre;
        if (!n) centre = '<path d="M41 50v-7a9 9 0 0 1 18 0v7" fill="none" stroke="#ffffff55" stroke-width="5"/><rect x="36" y="49" width="28" height="22" rx="4" fill="#ffffff40"/>';
        else if (n === 5) centre = `<g fill="#fff" filter="url(#${g}l)">${etoile(50, 56, 22)}</g>`;
        else {
            const xs = { 1: [50], 2: [40, 60], 3: [33, 50, 67], 4: [26, 42, 58, 74] }[n];
            centre = `<g fill="#ffffffe6">${xs.map(x => etoile(x, 58, n > 2 ? 9 : 12)).join('')}</g>`;
        }
        const encre = palier === 'argent' || palier === 'platine' || palier === 'or' || palier === 'legende' ? '#00000038' : '#ffffff30';
        return `<svg class="rf-bd-ecu" viewBox="0 0 100 112" aria-hidden="true"><defs>
            <linearGradient id="${g}" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
            <filter id="${g}l"><feGaussianBlur stdDeviation="2.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
            <path d="M50 3 92 17v36c0 29-19 47-42 56C27 100 8 82 8 53V17Z" fill="url(#${g})"/>
            <path d="M50 12 84 23v30c0 23-15 38-34 46C31 91 16 76 16 53V23Z" fill="none" stroke="${encre}" stroke-width="2.5"/>
            <path d="M50 3 92 17v36c0 4-.4 8-1.2 11.6L50 52 9.2 64.6C8.4 61 8 57 8 53V17Z" fill="#ffffff" opacity=".13"/>
            ${centre}</svg>`;
    }
    let numBadge = 0;
    function habillerBadges(zone) {
        $$('.badge-card:not([data-rf-bd])', zone).forEach(c => {
            c.dataset.rfBd = '1';
            const palier = ((/palier-(\w+)/.exec(c.className) || [])[1] || 'sombre');
            c.insertAdjacentHTML('afterbegin', ecussonBadge(palier, ++numBadge));
            const prog = $('.badge-card-progression', c);
            const m = prog && /(\d+)\s*\/\s*(\d+)/.exec(prog.textContent);
            if (m) prog.insertAdjacentHTML('afterend', `<div class="rf-bd-barre"><i style="width:${Math.min(100, Math.round(100 * m[1] / Math.max(1, m[2])))}%"></i></div>`);
        });
    }
    // Photo d'un joueur / avatar d'un coach : on le touche pour le voir en grand (2026-12-20)
    function photoEnGrand(src) {
        const f = el('rf-loupe', `<img src="${src}" alt=""><button type="button" aria-label="Fermer">×</button>`);
        const fermer = () => { f.remove(); document.removeEventListener('keydown', echap); };
        const echap = e => { if (e.key === 'Escape') fermer(); };
        f.addEventListener('click', fermer);
        document.addEventListener('keydown', echap);
        document.body.append(f);
    }
    document.addEventListener('click', e => {
        const img = e.target.closest && e.target.closest('.rf-hero :is(.player-avatar-photo,.fiche-adversaire-photo).avatar-personnalise img, .rf-hero .fiche-adversaire-photo img:not([src*="icone-"]), #coach-titre img, .rf-an-av img');
        if (!img || !img.getAttribute('src')) return;
        e.preventDefault(); e.stopPropagation();
        photoEnGrand(img.src);
    }, true);
    function pageStatistiques() {
        const codeDe = img => ((img && /flagcdn\.com\/[^/]+\/([a-z-]+)\.png/.exec(img.src)) || [])[1];
        const fond = (code, cls) => code ? `<span class="${cls}" style="background-image:url(https://flagcdn.com/w320/${code}.png)"></span>` : '';
        // Confrontations
        const liste = $('#tab-confrontations');
        if (liste) suivre(liste, () => {
            // ATP a gauche, WTA a droite (2026-12-20)
            const lc = $('#liste-confrontations', liste);
            if (lc && $('.tournoi-card', lc) && !$('.rf-cf-tete', lc)) lc.insertAdjacentHTML('afterbegin', '<div class="rf-cf-tete atp">ATP</div><div class="rf-cf-tete wta">WTA</div>');
            $$('.tournoi-card:not([data-rf-cf])', liste).forEach(c => {
                const row = $('.confrontation-row', c); if (!row) return;
                c.dataset.rfCf = '1';
                c.classList.add('rf-cf', $('.tournoi-name-wta', row) ? 'wta' : 'atp');
                const [a, b] = $$('a.confrontation-joueur', row);
                const sc = $('.confrontation-score', row);
                const m = sc && /(\d+)\s*-\s*(\d+)/.exec(sc.textContent);
                if (!a || !b || !m) return;
                const va = +m[1], vb = +m[2];
                c.insertAdjacentHTML('afterbegin', fond(codeDe($('img', a)), 'rf-cf-fl g') + fond(codeDe($('img', b)), 'rf-cf-fl d'));
                if (va > vb) a.classList.add('rf-cf-gagne'); else if (vb > va) b.classList.add('rf-cf-gagne');
                sc.innerHTML = `<b>${va}</b><i>–</i><b>${vb}</b><span class="rf-cf-barre"><span style="width:${Math.round(100 * va / Math.max(1, va + vb))}%"></span></span>`;
            });
        });
        // Pantheon
        const pan = $('#pantheon-liste');
        if (pan) suivre(pan, () => {
            const table = $('table.classement-table', pan);
            if (!table || table.dataset.rf) return;
            table.dataset.rf = '1';
            const lignes = $$('tbody tr', table);
            const infos = lignes.map(tr => {
                const td = tr.children[1], a = td && $('a', td), code = codeDe(a && $('img', a));
                if (code) { td.classList.add('rf-cl-nomdrap'); td.insertAdjacentHTML('afterbegin', `<span class="rf-cl-ldrap" style="background-image:url(https://flagcdn.com/w320/${code}.png)"></span>`); }
                return { rang: tr.children[0].textContent.trim(), code, nom: a ? a.outerHTML : '', pts: (tr.children[2] || {}).textContent || '', meta: (($('.tournoi-card-meta', td) || {}).textContent || '') };
            });
            if (infos.length < 3) return;
            const podium = el('rf-cl-podium rf-pan-podium');
            [1, 0, 2].forEach(k => {
                const j = infos[k];
                podium.append(el('rf-cl-marche m' + (k + 1), `${j.code ? `<span class="rf-cl-pdrap" style="background-image:url(https://flagcdn.com/w640/${j.code}.png)"></span>` : ''}<b class="rf-cl-prang">${j.rang}</b><div class="rf-cl-pnom">${j.nom}</div><div class="rf-cl-ppts"><b>${j.pts.trim()}</b> pts</div>${j.meta ? `<small class="rf-pan-meta">${j.meta}</small>` : ''}`));
            });
            table.before(podium);
        });
        // Records
        const rec = $('#records-liste');
        if (rec) suivre(rec, () => {
            $$(':scope > div:not([data-rf-rec])', rec).forEach(c => {
                if (!$('.stats-header', c)) return;
                c.dataset.rfRec = '1';
                c.classList.add('rf-rec');
                if ($('.confrontation-row', c)) c.classList.add('rf-rec-riv');
                const ligne = $(':scope > .stat-row', c);
                if (ligne) {
                    const qui = $('.stat-label', ligne), val = $('.stat-value', ligne);
                    const code = codeDe($('img', qui));
                    if (code) c.insertAdjacentHTML('afterbegin', `<span class="rf-cl-pdrap rf-rec-drap" style="background-image:url(https://flagcdn.com/w640/${code}.png)"></span>`);
                    if (val) val.classList.add('rf-rec-val');
                    if (qui) qui.classList.add('rf-rec-qui');
                }
                if (!$('.stat-row,.confrontation-row', c)) c.classList.add('rf-rec-vide');
            });
        });
    }
    // Drapeau du pays fondu a droite des bandeaux de tournoi : en-tete de la fiche tournoi,
    // cartes du Calendrier, blocs de Resultats (2026-12-19)
    function drapeauxBandeaux() {
        let table = null, prevu = false;
        const CARTES = '.tournoi-card-dur,.tournoi-card-dur-indoor,.tournoi-card-terre,.tournoi-card-herbe';
        const poser = () => {
            prevu = false;
            const cibles = [];
            $$('.tournoi-card-name').forEach(n => { const c = n.closest(CARTES); if (c) cibles.push([n, c]); });
            $$('.rf-ps-t:not(.s-cd)').forEach(c => { const n = $('a b', c); if (n) cibles.push([n, c]); }); // frise « Planifier la saison »
            const tete = $('.rf-tete.surface'), h = tete && $('.dashboard-title', tete);
            if (h) cibles.push([h, tete]);
            const a = cibles.filter(([n, c]) => n.textContent.trim() && c.dataset.drapNom !== n.textContent.trim());
            if (!a.length) return;
            (table ??= fetch('/api/public/tournois-drapeaux').then(r => r.json()).then(d => d.drapeaux || {}).catch(() => ({}))).then(t => a.forEach(([n, c]) => {
                const nom = n.textContent.trim(), d = t[nom];
                c.dataset.drapNom = nom;
                const ancien = $(':scope > .rf-tete-drap', c);
                if (!d) { if (ancien) ancien.remove(); c.classList.remove('rf-tete-avec-drap'); return; }
                const f = ancien || el('rf-tete-drap');
                f.style.backgroundImage = `url(https://flagcdn.com/w640/${d.code}.png)`;
                // proportions reelles du drapeau (Qatar 28:11, Suisse carre...) : jamais recadre
                const img = new Image();
                img.onload = () => { if (!img.naturalWidth) return; f.style.aspectRatio = img.naturalWidth + ' / ' + img.naturalHeight; f.classList.toggle('rf-drap-long', img.naturalWidth / img.naturalHeight > 1.9); };
                img.src = `https://flagcdn.com/w640/${d.code}.png`;
                if (!ancien) c.prepend(f);
                c.classList.add('rf-tete-avec-drap'); // pas de dessin du court sous le drapeau
            }));
        };
        poser();
        new MutationObserver(() => { if (!prevu) { prevu = true; requestAnimationFrame(poser); } }).observe(document.body, { childList: true, subtree: true });
    }
    // « Planifier la saison » en frise (2026-12-19) : une ligne par semaine (numéro, ordre en
    // pastilles, tournois de la semaine aux couleurs de leur surface), blocs de 4 semaines
    // calés sur les regains d'énergie, bilan en haut, barre d'enregistrement fixe en bas.
    // Les <select> d'origine restent dans la page (cachés) : l'enregistrement du site
    // continue de les lire tels quels.
    function frisePlanification(zone) {
        const grille = $('.planning-grid', zone);
        if (!grille || grille.dataset.rf) return;
        grille.dataset.rf = '1';
        // ordres pas encore enregistres, gardes pendant le rechargement apres une inscription
        const enAttente = zone.rfOrdresEnAttente || {};
        zone.rfOrdresEnAttente = null;
        $$('select.planning-select', grille).forEach(s => { if (s.dataset.semaine in enAttente) s.value = enAttente[s.dataset.semaine]; });
        const ORDRES = [['repos', 'Repos'], ['generique', 'Générique'], ['surface_dur', 'Dur'], ['surface_terre', 'Terre'], ['surface_herbe', 'Herbe'], ['coaching_mental', 'Mental']];
        const surfaceDe = t => /Terre battue/.test(t) ? 'terre' : /Herbe/.test(t) ? 'herbe' : /\bDur\b/.test(t) ? 'dur' : '';
        const frise = el('rf-ps-frise');
        let bloc = null;
        const lignes = [];
        [...grille.children].forEach(carte => {
            const lab = ($('label', carte) || {}).textContent || '';
            const m = lab.match(/Semaine\s+(\d+)\s*\(Saison\s+(\d+)\)/);
            const pos = m ? Number(m[1]) : null;
            const regain = pos != null && pos >= 5 && (pos - 5) % 4 === 0;
            if (!bloc || regain) {
                bloc = el('rf-ps-bloc');
                bloc.innerHTML = `<div class="rf-ps-bloc-tete"><b></b>${regain ? '<span class="rf-ps-pe">+5 énergie au début du bloc</span>' : ''}</div>`;
                bloc.debut = pos;
                frise.append(bloc);
            }
            bloc.fin = pos;
            const select = $('select.planning-select', carte), verrou = $('.planning-tournoi-lock', carte);
            const tournois = el('rf-ps-tournois'), notes = el('rf-ps-notes');
            let surfaceVerrou = '';
            $$('.planning-week-hint', carte).forEach(h => {
                const a = $('a.planning-tournoi-lien', h);
                const txt = h.textContent;
                if (!a && /^\s*2ᵉ semaine de|Inscription automatique/.test(txt)) { h.textContent = txt.replace('Retire le cœur depuis Tournois', 'Décoche « Inscription auto »'); notes.append(h); return; }
                const sf = surfaceDe(txt);
                const reste = a ? txt.replace(a.textContent, '').split('·').map(x => x.trim()).filter(Boolean) : [];
                const cat = reste.filter(x => !/^(Dur|Terre battue|Herbe)/.test(x)).join(' · ');
                const deux = /2ᵉ sem/.test(txt) ? '<em>2ᵉ sem.</em>' : '';
                const chip = document.createElement('div');
                chip.className = 'rf-ps-t' + (sf ? ' s-' + sf : ' s-cd');
                chip.innerHTML = a ? `<a href="${a.href}"><b>${a.textContent}</b></a><small>${cat}${deux}</small>` : `<b>${txt.trim()}</b>`;
                // case d'inscription : seulement sur la semaine de DEPART du tournoi
                if (a && !deux) {
                    const q = new URL(a.href).searchParams;
                    chip.dataset.cal = q.get('calendrierId'); chip.dataset.sem = q.get('semaine'); chip.dataset.pid = q.get('playerId');
                }
                if (verrou && a && verrou.textContent.includes(a.textContent)) surfaceVerrou = sf;
                tournois.append(chip);
            });
            const ligne = el('rf-ps-ligne');
            const sem = el('rf-ps-sem', m ? `<b>S${pos}</b><small>Saison ${m[2]}</small>` : `<b>${lab}</b>`);
            const ordre = el('rf-ps-ordre');
            if (verrou) {
                ligne.classList.add('rf-ps-verrou');
                if (surfaceVerrou) ligne.classList.add('s-' + surfaceVerrou);
                ordre.append(verrou);
            } else if (select) {
                const pastilles = el('rf-ps-pastilles', ORDRES.map(([v, t]) => `<button type="button" data-v="${v}" class="o-${v}">${t}</button>`).join(''));
                pastilles.addEventListener('click', e => {
                    const b = e.target.closest('button');
                    if (!b) return;
                    select.value = select.value === b.dataset.v ? '' : b.dataset.v; // 2e clic = non défini
                    synchro();
                });
                select.hidden = true;
                ordre.append(pastilles, select);
                ligne.pastilles = pastilles; ligne.select = select;
            }
            if (notes.childElementCount) ordre.append(notes);
            ligne.append(sem, ordre, tournois);
            bloc.append(ligne);
            lignes.push(ligne);
        });
        $$('.rf-ps-bloc', frise).forEach(b => { $('.rf-ps-bloc-tete b', b).textContent = b.debut == null ? '' : b.debut === b.fin ? `Semaine ${b.debut}` : `Semaines ${b.debut} à ${b.fin}`; });
        grille.hidden = true;
        grille.after(frise);

        // bilan de la saison, en haut
        const bilan = el('rf-ps-bilan');
        const bulk = $('.planning-bulk', zone);
        (bulk || grille).before(bilan);
        // barre d'enregistrement fixe en bas (le bouton d'origine fait l'enregistrement)
        const btn = $('#enregistrer-saison', zone), fb = $('#saison-feedback', zone);
        const barre = el('rf-ps-barre', '<span></span><button type="button" class="cta cta-primary">Enregistrer la planification</button>');
        if (btn) { btn.parentNode.hidden = true; barre.querySelector('button').addEventListener('click', () => { btn.click(); setTimeout(synchro, 300); }); }
        if (fb) barre.prepend(fb);
        frise.after(barre);
        function synchro() {
            let modifs = 0;
            const n = { tournoi: 0, entrainement: 0, repos: 0, mental: 0, vide: 0 };
            lignes.forEach(l => {
                if (!l.select) { if (l.classList.contains('rf-ps-verrou')) n.tournoi++; return; }
                const v = l.select.value;
                $$('button', l.pastilles).forEach(b => b.classList.toggle('on', b.dataset.v === v));
                l.classList.toggle('rf-ps-vide', v === '');
                if (v !== (l.select.getAttribute('data-initial') || '')) { modifs++; l.classList.add('rf-ps-modif'); } else l.classList.remove('rf-ps-modif');
                if (v === '') n.vide++; else if (v === 'repos') n.repos++; else if (v === 'coaching_mental') n.mental++; else n.entrainement++;
            });
            bilan.innerHTML = [['Tournois', n.tournoi, 't'], ['Entraînements', n.entrainement, 'e'], ['Repos', n.repos, 'r'], ['Coaching mental', n.mental, 'm'], ['Non définies', n.vide, 'v']]
                .map(([t, x, c]) => `<div class="b-${c}"><b>${x}</b><span>${t}</span></div>`).join('');
            barre.querySelector('span:not(.match-hint)').textContent = modifs ? `${modifs} changement${modifs > 1 ? 's' : ''} non enregistré${modifs > 1 ? 's' : ''}` : 'Tout est enregistré';
            barre.classList.toggle('a-faire', modifs > 0);
        }
        // « Remplir d'un coup » change les listes sans événement : on resynchronise après
        if (bulk) bulk.addEventListener('click', () => setTimeout(synchro, 0));
        synchro();
        casesInscription(zone, frise);
    }
    // Inscription directe depuis la frise (2026-12-19) : dans les 5 prochaines semaines
    // = vraie inscription ; au-dela = coeur « inscription automatique » a l'ouverture.
    async function casesInscription(zone, frise) {
        const chips = $$('.rf-ps-t[data-cal]', frise);
        if (!chips.length) return;
        const pid = chips[0].dataset.pid;
        let cal;
        try { cal = await (await fetch('/api/tournois/calendrier/' + pid)).json(); } catch (e) { return; }
        const parCle = {};
        (cal.tournois || []).forEach(t => { if (!t.estCoupe) parCle[t.id + '|' + t.semaine] = t; });
        const appel = async (url, corps) => {
            const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.error || 'Action impossible.');
        };
        // semaines ou le joueur est deja inscrit : pas de case sur les autres tournois
        const semInscrit = new Set((cal.tournois || []).filter(t => t.inscrit).map(t => String(t.semaine)));
        chips.forEach(chip => {
            const t = parCle[chip.dataset.cal + '|' + chip.dataset.sem];
            if (!t || (!t.inscrit && semInscrit.has(String(t.semaine)))) return;
            let etat, texte;
            if (t.inscrit) { etat = 'inscrit'; texte = t.inscriptionFermee ? (t.inscritConfirme ? 'Inscrit · tableau tiré' : 'Liste d\'attente · tableau tiré') : (t.inscritConfirme ? 'Inscrit' : 'Inscrit (liste d\'attente)'); }
            else if (t.favori) { etat = 'favori'; texte = 'Inscription auto'; }
            else if (t.inscriptionFermee) return; // tableau deja tire, trop tard
            else if (t.ouvert) { etat = 'libre'; texte = 'S\'inscrire'; }
            else { etat = 'programmer'; texte = 'Inscription auto'; }
            const coche = etat === 'inscrit' || etat === 'favori';
            const bouton = document.createElement('button');
            bouton.type = 'button';
            bouton.className = 'rf-ps-coche' + (coche ? ' on' : '');
            bouton.setAttribute('aria-pressed', coche);
            bouton.innerHTML = `<i></i>${texte}`;
            bouton.title = etat === 'programmer' || etat === 'favori'
                ? 'Inscriptions pas encore ouvertes : ton joueur sera inscrit automatiquement à leur ouverture (5 semaines avant).'
                : etat === 'libre' ? 'Inscription immédiate à ce tournoi.' : 'Décocher pour se désinscrire.';
            if (etat === 'inscrit' && t.inscriptionFermee) bouton.disabled = true;
            bouton.addEventListener('click', async () => {
                try {
                    if (etat === 'inscrit') {
                        if (!t.tournoiId) throw new Error('Désinscription impossible ici : passe par la page Tournois.');
                        if (!confirm('Se désinscrire de ' + t.nom + ' ?')) return;
                    }
                    bouton.disabled = true;
                    if (etat === 'inscrit') await appel('/api/tournois/desinscription', { playerId: Number(pid), tournoiId: t.tournoiId });
                    else if (etat === 'libre') await appel('/api/tournois/inscription', { playerId: Number(pid), calendrierId: t.id, semaine: t.semaine });
                    else await appel('/api/tournois/favori', { playerId: Number(pid), calendrierId: t.id, semaine: t.semaine });
                } catch (e) { alert(e.message); bouton.disabled = false; return; }
                // on recharge la planification (la semaine se verrouille / se libere)
                // sans perdre les ordres pas encore enregistres
                const attente = {};
                $$('select.planning-select', zone).forEach(s => { if (s.value !== (s.getAttribute('data-initial') || '')) attente[s.dataset.semaine] = s.value; });
                zone.rfOrdresEnAttente = attente;
                if (typeof window.afficherJoueurCourant === 'function') window.afficherJoueurCourant(); else location.reload();
            });
            chip.append(bouton);
        });
    }
    function semaine(zone) {
        const p = zone.firstElementChild;
        if (!p || $('.rf-semaine', zone)) return;
        const m = p.innerHTML.match(/^\s*Semaine en cours\s*:\s*([\s\S]*?)\s*·\s*Semaine prochaine\s*:\s*([\s\S]*)$/);
        if (m) zone.replaceChildren(el('rf-semaine', `<div><small>Cette semaine</small><b>${m[1]}</b></div><div><small>Semaine prochaine</small><b>${m[2]}</b></div>`));
    }
    const suivre = (n, f) => { f(); new MutationObserver(f).observe(n, { childList: true, subtree: true }); };

    function init() {
        // cloche et bouton retour : crees par cloche.js / retour.js, ranges a leur nouvelle place
        const cloche = $('.cloche-zone'), place = $('.rf-cloche'), inner = $('.dashboard-inner');
        if (cloche && place) place.append(cloche);
        if (!inner) return;

        // ligne de titre : retour, titre, semaine en cours
        let h = $('.dashboard-title', inner);
        const b = $('.week-badge', inner), retour = $('.btn-retour-entete'), tete = el('rf-tete');
        if (page === 'joueur') { h = document.createElement('h1'); h.className = 'dashboard-title'; h.textContent = 'Mes joueurs'; }
        inner.prepend(tete);
        if (retour) tete.append(retour, el('rf-saut'));
        if (h) tete.append(h);
        // Forum : lien Discord juste a cote du titre (2026-12-20, retire du menu)
        const discordLien = page === 'forum' && $('.fo-discord-lien');
        if (discordLien && h) { const ligne = el('rf-titre-ligne'); h.before(ligne); ligne.append(h, discordLien); }
        if (b) { const p = b.parentNode; tete.append(b); if (p !== inner && !p.childElementCount) p.remove(); }

        if (page === 'joueur') {
            // 3 onglets sous l'en-tete et les jauges (2026-12-19, page jugee « fourre-tout ») :
            // Ma semaine (ordres, XP, programmation, styles) / Profil (competences,
            // dispositions, automatismes, niveaux par surface) / Historique.
            const hero = el(''), niv = el(''), nav = el('tabs-nav rf-onglets-joueur');
            hero.id = 'rf-hero'; niv.id = 'rf-niveaux';
            const info = $('#semaine-info-container'), carte = $('#player-card-container'), style = $('#style-container');
            const titreStyle = style.previousElementSibling;
            const ONGLETS = [['semaine', 'Ma semaine'], ['profil', 'Profil'], ['historique', 'Historique']];
            const panneaux = {};
            ONGLETS.forEach(([k]) => { panneaux[k] = el('rf-onglet rf-onglet-' + k); });
            nav.setAttribute('role', 'tablist');
            nav.innerHTML = ONGLETS.map(([k, t]) => `<button type="button" class="tab-btn" role="tab" data-onglet="${k}">${t}</button>`).join('');
            info.before(hero, nav, panneaux.semaine, panneaux.profil, panneaux.historique);
            // ordre demande (2026-12-19) : cette semaine / semaine prochaine, XP en reserve
            // (et dispositions a placer), style de jeu et mise d'energie, puis les 5 semaines
            const planning = $('#planning-container'), zoneXp = el('rf-zone-xp');
            const prochain = el('rf-prochain-match');
            prochain.hidden = true;
            panneaux.semaine.append(info, zoneXp, titreStyle, style, prochain, planning);
            suivre(planning, () => {
                const grille = planning.querySelector('.planning-grid');
                if (!grille || grille.dataset.rf) return;
                grille.dataset.rf = '1';
                // nouveau rendu de la planification : ses panneaux XP / dispositions remontent
                zoneXp.replaceChildren(...[...planning.children].filter(n => n.matches('.xp-pool-panel')));
            });
            panneaux.profil.append(carte, niv);
            const lien = $('#historique-matchs-link');
            const repliables = [...inner.querySelectorAll('.section-repliable')];
            const histo = el('rf-histo-matchs');
            panneaux.historique.append(histo, ...repliables.flatMap(b => [b, document.getElementById(b.dataset.cible)]));
            // « Résultats en tournoi » : fusionne dans l'historique des matchs (2026-12-19)
            repliables.filter(b => b.dataset.cible === 'historique-container').forEach(b => { b.hidden = true; document.getElementById(b.dataset.cible).hidden = true; });
            if (lien) lien.parentNode.hidden = true; // remplace par la liste des matchs juste au-dessus
            // joueur affiche : onglet actif de la page (joueur.html change de joueur SANS changer
            // l'adresse) - avant le 2026-12-26 on ne lisait que ?type=, d'ou l'historique du
            // joueur ATP affiche sous la joueuse apres un clic sur son onglet
            const chargerHisto = () => {
                const actif = document.querySelector('#tabs-nav .tab-btn.active[data-type]');
                const typePerso = actif ? actif.dataset.type : (new URLSearchParams(location.search).get('type') === 'joueuse' ? 'joueuse' : 'joueur');
                if (uid) (mesJoueursRf ??= fetch('/api/joueurs/' + uid).then(r => r.json()).then(d => d.players || []).catch(() => [])).then(l => {
                    const moi = l.find(x => x.type === typePerso) || (!actif && l[0]);
                    if (moi && histo.dataset.pid !== String(moi.id)) { histo.innerHTML = '<p class="match-hint">Chargement de l\'historique…</p>'; historiqueMatchs(histo, moi.id); }
                    if (moi && prochain.dataset.pid !== String(moi.id)) prochainMatch(prochain, moi.id);
                });
            };
            chargerHisto();
            document.addEventListener('click', e => { if (e.target.closest('#tabs-nav .tab-btn[data-type]')) setTimeout(chargerHisto, 0); });
            const montrer = k => {
                if (!panneaux[k]) k = 'semaine';
                ONGLETS.forEach(([x]) => { panneaux[x].hidden = x !== k; });
                nav.querySelectorAll('.tab-btn').forEach(b => { const ok = b.dataset.onglet === k; b.classList.toggle('active', ok); b.setAttribute('aria-selected', ok); });
                // historique : resultats et journal deplies d'office
                if (k === 'historique') repliables.forEach(b => { if (!b.hidden && b.getAttribute('aria-expanded') === 'false') b.click(); });
                try { sessionStorage.setItem('rf-onglet-joueur', k); } catch (e) {}
            };
            nav.addEventListener('click', e => { const b = e.target.closest('[data-onglet]'); if (b) { montrer(b.dataset.onglet); history.replaceState(null, '', '#' + b.dataset.onglet); } });
            const voulu = location.hash.slice(1);
            let depart = voulu === 'planifier' ? 'semaine' : panneaux[voulu] ? voulu : '';
            if (!depart) { try { depart = sessionStorage.getItem('rf-onglet-joueur') || 'semaine'; } catch (e) { depart = 'semaine'; } }
            montrer(depart);
            suivre(carte, () => { const c = $('.player-summary', carte); if (c) ranger(c); else { hero.replaceChildren(); niv.replaceChildren(); } });
            suivre(info, () => semaine(info));
            // arrivee depuis « Planifier la semaine » de l'accueil : on descend directement
            // a la planification (XP a placer, ordre de la semaine, styles des tournois)
            if (voulu === 'planifier') {
                let fait = false;
                suivre($('#planning-container'), () => {
                    if (fait || !$('#planning-container').children.length) return;
                    fait = true;
                    setTimeout(() => info.scrollIntoView({ behavior: 'smooth', block: 'start' }), 400);
                });
            }
        }
        if (['tournoi-detail', 'tournois', 'matchs', 'planification-saison'].includes(page)) drapeauxBandeaux();
        if (page === 'matchs') pageMatchs(inner);
        if (page === 'tournois') pageCalendrier(inner);
        if (page === 'classements') pageClassements();
        if (page === 'statistiques') pageStatistiques();
        if (page === 'pronostics') pagePronostics();
        if (page === 'annuaire') pageAnnuaire();
        if (page === 'regles') pageRegles();
        if (page === 'collection') pageCollection();
        if (page === 'planification-saison') {
            const zone = $('#saison-container');
            if (zone) suivre(zone, () => frisePlanification(zone));
        }
        if (page === 'adversaire' || page === 'coach') {
            const zb = $('#tab-badges');
            if (zb) suivre(zb, () => habillerBadges(zb));
        }
        if (page === 'adversaire') {
            const hero = el('rf-hero'), id = el(''), faits = el('rf-faits'), rangs = el('rf-rangs'), infos = $('#tab-infos');
            $('#tabs-nav').before(hero);
            hero.append($('#adversaire-photo-zone'), id, rangs);
            id.append(h, faits);
            suivre(infos, () => {
                const L = {};
                $$('.stat-row', infos).forEach(r => { const a = $('.stat-label', r), v = $('.stat-value', r); if (a && v && !(a.textContent.trim() in L)) L[a.textContent.trim()] = v.innerHTML; });
                const f = ['Nationalité', 'Âge', 'Taille', 'Main forte', 'Coach'].filter(k => L[k]).map(k => `<span>${k === 'Coach' ? 'Coach : ' : ''}${L[k]}</span>`).join('');
                const r = Object.keys(L).filter(k => /^Classement/.test(k) && /\d/.test(L[k])).slice(0, 2)
                    .map(k => `<div><b>${L[k].replace(/<[^>]*>/g, '').match(/\d+/)[0]}</b><span>${k.replace('Classement ', '')}</span></div>`).join('');
                if (faits.dataset.v !== f) { faits.dataset.v = f; faits.innerHTML = f; }
                drapeauHero(hero);
                if (rangs.dataset.v !== r) {
                    rangs.dataset.v = r; rangs.innerHTML = r;
                    const q = new URLSearchParams(location.search), id = q.get('id');
                    if (/^\d+$/.test(id || '')) flechesRangs(rangs, (q.get('type') === 'rival' ? 'rival:' : 'joueur:') + id, ['ATP', 'WTA']);
                }
            });
        }
        if (page === 'coach') { // fiche d'un autre coach : lui ecrire en message prive sur le forum
            const autre = new URLSearchParams(location.search).get('id');
            if (uid && /^\d+$/.test(autre || '') && autre !== String(uid)) {
                const a = document.createElement('a');
                a.className = 'cta cta-primary rf-ecrire';
                a.href = 'forum.html#mp/' + autre;
                a.textContent = 'Envoyer un message';
                tete.append(a);
            }
        }
        if (page === 'pronostics') {
            // « Pronos des autres coachs » a la DA abcef (2026-12-29) : drapeaux en fondu
            // comme le tableau des tournois (la fenetre est creee au clic, on la guette)
            const habiller = () => $$('#autres-contenu .bracket:not([data-rf])').forEach(br => {
                br.dataset.rf = '1';
                $$('img.flag-icon', br).forEach(img => {
                    const m = /flagcdn\.com\/[^/]+\/([a-z-]+)\.png/.exec(img.src);
                    const cible = img.closest('.bracket-match-final') || img.closest('.bracket-match-row');
                    if (m && cible) cible.insertAdjacentHTML('afterbegin', `<span class="rf-tb-fl" style="background-image:url(https://flagcdn.com/w160/${m[1]}.png)"></span>`);
                    img.remove();
                });
            });
            new MutationObserver(habiller).observe(document.body, { childList: true, subtree: true });
        }
        if (page === 'tournoi-detail') {
            // a l'ouverture : directement l'onglet Tableau (2026-12-29), sauf onglet demande dans l'adresse
            if (!new URLSearchParams(location.search).get('onglet')) { const b = $('.tab-btn[data-tab="tableau"]'); if (b) b.click(); }
            const tab = $('#tab-tableau');
            if (tab) suivre(tab, () => tableauTournoi(tab));
            const info = $('#tab-info');
            const poser = () => {
                const n = $('[class*="tournoi-card-dur"],[class*="tournoi-card-terre"],[class*="tournoi-card-herbe"]', info);
                if (!n) return false;
                tete.style.setProperty('--s', { 'dur-indoor': 'var(--indoor)', dur: 'var(--dur)', terre: 'var(--terre)', herbe: 'var(--herbe)' }[/tournoi-card-(dur-indoor|dur|terre|herbe)/.exec(n.className)[1]]);
                tete.classList.add('surface');
                return true;
            };
            if (!poser()) { const o = new MutationObserver(() => { if (poser()) o.disconnect(); }); o.observe(info, { childList: true, subtree: true }); }
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
