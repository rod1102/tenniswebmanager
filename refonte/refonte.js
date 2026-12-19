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
            if (d.user.role === 'admin') $$('.rf-admin').forEach(n => { n.hidden = false; });
        }).catch(() => {});
        const j = new Date();
        if (j.getMonth() === 11 && j.getDate() <= 26) $$('.rf-avent').forEach(n => { n.hidden = false; });
    }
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
            ['Usure', bar('Usure'), 100, '#ff9a62', 'sur 100']
        ].map(([n, v, m, c, s]) => `<div>${jauge(v, m, c)}<span><b>${n}</b><small>${s}</small></span></div>`).join(''));
        $('#rf-hero').replaceChildren(hero, jauges);
        drapeauHero(hero);
        const nomHero = sansAcc((hero.querySelector('.player-summary-name') || {}).textContent);
        if (uid) (mesJoueursRf ??= fetch('/api/joueurs/' + uid).then(r => r.json()).then(d => d.players || []).catch(() => [])).then(l => {
            const p = l.find(x => sansAcc(x.prenom + ' ' + x.nom) === nomHero);
            const r = hero.querySelector('.rf-rangs');
            if (p && r) flechesRangs(r, 'joueur:' + p.id, [p.type === 'joueuse' ? 'WTA' : 'ATP']);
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
        Promise.all([
            fetch('/api/adversaire/reel/' + pid + (saison ? '?saison=' + saison : '')).then(r => r.json()),
            fetch('/api/tournois/historique/' + pid).then(r => r.json()).catch(() => ({}))
        ]).then(([d, h]) => {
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
                const lignes = g.l.map(m => `<li class="${m.victoire ? 'v' : 'd'}"><b>${m.victoire ? 'Victoire' : 'Défaite'} ${echap(m.score)}</b><span>${lienAdv(m)}${m.adversaireClassement ? ` <small>#${m.adversaireClassement}</small>` : ''}${m.adversaireCoach ? ` <small>(${echap(m.adversaireCoach)})</small>` : ''}</span><em>${echap(m.numeroTour || '')}</em></li>`).join('');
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
            panneaux.semaine.append(info, zoneXp, titreStyle, style, planning);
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
            const typePerso = new URLSearchParams(location.search).get('type') === 'joueuse' ? 'joueuse' : 'joueur';
            if (uid) (mesJoueursRf ??= fetch('/api/joueurs/' + uid).then(r => r.json()).then(d => d.players || []).catch(() => [])).then(l => {
                const moi = l.find(x => x.type === typePerso);
                if (moi) historiqueMatchs(histo, moi.id);
            });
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
        if (page === 'planification-saison') {
            const zone = $('#saison-container');
            if (zone) suivre(zone, () => frisePlanification(zone));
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
        if (page === 'tournoi-detail') {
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
