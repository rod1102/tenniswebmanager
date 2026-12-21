// « Ma semaine » (refonte /abcef/, 2026-12-18, demande utilisateur) : le strict minimum
// pour gerer la semaine, accessible seulement depuis le bouton « Planifier la semaine »
// de l'accueil. Pour chaque personnage : XP a placer, ordre des 2 prochaines semaines,
// styles et mise d'energie des tournois deja tires. Memes API que joueur.html.
(function () {
    const $ = s => document.querySelector(s);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
    const nomJ = p => p.prenom.trim().toLowerCase().replace(/(^|[\s'-])\p{L}/gu, c => c.toUpperCase()) + ' ' + p.nom.trim().toUpperCase();
    async function api(url, corps) {
        const r = await fetch('/api/' + url, corps ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) } : undefined);
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Erreur ' + r.status);
        return d;
    }

    const COMP = { service: 'Service', retour: 'Retour', coup_droit_revers: 'Coup droit / Revers', effet: 'Effet', volee: 'Volée', deplacement: 'Déplacement', puissance: 'Puissance', resistance: 'Résistance' };
    const ORDRES = { '': '— À choisir —', repos: 'Repos', generique: 'Entraînement générique (+8 XP)', surface_dur: 'Entraînement Dur', surface_terre: 'Entraînement Terre battue', surface_herbe: 'Entraînement Herbe', coaching_mental: 'Coaching mental' };
    const STYLES = { aucun: 'Aucun', sprinter: 'Sprinter', prudence: 'Prudence', en_avant: 'En Avant', marathonien: 'Marathonien', mental_acier: "Mental d'acier", reperage: 'Repérage' };

    const userId = localStorage.getItem('currentUserId');
    if (!userId) { location.href = 'connexion.html'; return; }

    // petit message sous un bouton : « Enregistré », ou l'erreur en rouge
    const etat = (n, texte, ok) => { n.textContent = texte; n.className = 'ms-etat ' + (ok ? 'ok' : 'ko'); };

    function blocXp(p) {
        if (!(p.points_experience > 0)) return '';
        let attente = {};
        try { attente = JSON.parse(p.xp_repartition_en_attente || '{}') || {}; } catch (e) { attente = {}; }
        const programme = Object.values(attente).some(v => v > 0);
        return `<section class="ms-bloc" data-bloc="xp"><h3>XP à placer <span class="ms-pastille" data-reste>${p.points_experience}</span></h3>
            <p class="ms-aide">${programme ? 'Une répartition est déjà programmée, tu peux la modifier.' : 'À programmer avant le prochain changement de semaine, sinon ils sont perdus.'}</p>
            <div class="ms-xp">${Object.keys(COMP).map(k => `<label><span>${COMP[k]} <small>${p[k]}</small></span><input type="number" min="0" max="${Math.max(0, 103 - p[k])}" inputmode="numeric" value="${attente[k] || 0}" data-cle="${k}"></label>`).join('')}</div>
            <div class="ms-action"><button class="cta cta-primary" data-xp>Programmer les XP</button><span class="ms-etat"></span></div></section>`;
    }

    function blocOrdres(plan, info) {
        const tournois = Object.fromEntries(plan.tournois.map(t => [t.semaine, t]));
        const coupes = Object.fromEntries((plan.coupes || []).map(c => [c.semaine, c.nom]));
        const ordres = Object.fromEntries(plan.ordres.map(o => [o.semaine, o.action]));
        const cond = plan.tournoisConditionnels || {};
        const ligne = (s, titre) => {
            const ph = plan.phases && plan.phases[s];
            const nomS = ph && ph.type === 'tournoi' ? 'Semaine ' + ph.positionSemaine : ph && ph.type === 'presaison' ? 'Pré-saison' : 'Semaine 0';
            let droite;
            if (tournois[s]) droite = `<b class="ms-fixe ms-tournoi">${esc(tournois[s].nom)}</b>`;
            else if (coupes[s]) droite = `<b class="ms-fixe ms-tournoi">${esc(coupes[s])}</b>`;
            else if (ph && ph.type !== 'tournoi') droite = '<b class="ms-fixe">Rien à planifier</b>';
            else if (ph && ph.finDeSaison) droite = '<b class="ms-fixe">Fin de saison : moulinette</b>';
            else droite = `<select data-semaine="${s}" class="${ordres[s] ? '' : 'vide'}">${Object.keys(ORDRES).map(v => `<option value="${v}"${v === (ordres[s] || '') ? ' selected' : ''}>${ORDRES[v]}</option>`).join('')}</select>`
                + (cond[s] ? `<small class="ms-note">Appliqué seulement en cas d'élimination avant la 2ᵉ semaine de ${esc(cond[s])}</small>` : '');
            return `<div class="ms-ligne"><span><b>${titre}</b><small>${nomS}</small></span><div>${droite}</div></div>`;
        };
        const encours = info && info.semaineActuelle ? (info.semaineActuelle.tournoi ? 'Tournoi : ' + info.semaineActuelle.tournoi.nom : info.semaineActuelle.libelle) : '';
        return `<section class="ms-bloc" data-bloc="ordres"><h3>Programme</h3>
            ${encours ? `<div class="ms-ligne ms-passee"><span><b>En ce moment</b></span><div><b class="ms-fixe">${esc(encours)}</b></div></div>` : ''}
            ${ligne(plan.debut, 'Semaine prochaine')}${ligne(plan.debut + 1, 'Dans 2 semaines')}
            <div class="ms-action"><span class="ms-etat" data-etat-ordres></span></div></section>`;
    }

    function blocTournois(st, p) {
        if (!st || !st.tournois) return '';
        const ouverts = st.tournois.filter(b => !b.verrouille);
        if (!ouverts.length) return '';
        if (p.condition === 'blesse') return `<section class="ms-bloc"><h3>Tournoi</h3><p class="ms-aide ko">Blessé(e) : forfait au prochain tournoi, sauf repos planifié avant.</p></section>`;
        return ouverts.map(b => {
            const interdits = b.stylesInterdits || [], bye = b.toursBye || [];
            const max = Math.min(b.plafondMiseEnergie || 0, st.pointsEnergieDisponibles || 0);
            const tours = b.labelsTours.map((label, i) => bye.includes(i)
                ? `<label class="bye"><span>${esc(label)}</span><select data-index="${i}" disabled><option value="aucun">Exempté</option></select></label>`
                : `<label><span>${esc(label)}</span><select data-index="${i}">${Object.keys(STYLES).map(k => `<option value="${k}"${k === (b.stylesActuels[i] || 'aucun') ? ' selected' : ''}${interdits.includes(k) ? ' disabled' : ''}>${STYLES[k]}${interdits.includes(k) ? ' (interdit)' : ''}</option>`).join('')}</select></label>`).join('');
            return `<section class="ms-bloc" data-tournoi="${b.tournoi.id}"><h3>${esc(b.tournoi.nom)} <small>semaine ${b.tournoi.positionSemaine}</small></h3>
                ${interdits.length ? `<p class="ms-aide">Interdit car joué au tournoi précédent : ${interdits.map(s => STYLES[s] || s).join(', ')}.</p>` : ''}
                <div class="ms-styles">${tours}</div>
                ${b.plafondMiseEnergie > 0 ? `<label class="ms-mise"><span>Mise d'énergie <small>max ${max} · ${st.pointsEnergieDisponibles} disponibles · +5 de niveau par point</small></span><input type="number" min="0" max="${max}" inputmode="numeric" value="${b.energieMiseeActuelle || 0}" data-mise></label>` : ''}
                <div class="ms-action"><button class="cta cta-primary" data-valider>Valider styles${b.plafondMiseEnergie > 0 ? ' et mise' : ''}</button><span class="ms-etat"></span></div></section>`;
        }).join('');
    }

    function blocCoupe(cp) {
        if (!cp || !cp.rencontres || !cp.rencontres.length) return '';
        return cp.rencontres.map(r => {
            const interdits = r.stylesInterdits || [];
            return `<section class="ms-bloc" data-tie="${r.tieId}"><h3>${esc(r.manche)} <small>contre ${esc(r.opposant)}</small></h3>
                <div class="ms-styles">${r.simples.map(s => `<label><span>${esc(s.label)}</span><select data-numero="${s.numero}">${Object.keys(STYLES).map(k => `<option value="${k}"${k === s.styleActuel ? ' selected' : ''}${interdits.includes(k) ? ' disabled' : ''}>${STYLES[k]}</option>`).join('')}</select></label>`).join('')}</div>
                <p class="ms-aide">Pas de style en double.</p>
                <div class="ms-action"><button class="cta cta-primary" data-coupe>Valider les styles</button><span class="ms-etat"></span></div></section>`;
        }).join('');
    }

    async function carte(p, zone) {
        const [plan, info, st, cp] = await Promise.all([
            api('planification/' + p.id), api('joueur/semaine-info/' + p.id).catch(() => null),
            api('tournois/style-en-attente/' + p.id).catch(() => null), api('coupe/style-en-attente/' + p.id).catch(() => null)
        ]);
        const dispo = (p.points_dispositions_a_gagner > 0 || p.points_dispositions_a_deplacer > 0)
            ? `<section class="ms-bloc"><h3>Points de disposition</h3><p class="ms-aide">Tu as des points de disposition à placer cette semaine.</p><a class="ms-lien" href="joueur.html?type=${p.type}#planifier">Les placer sur la fiche</a></section>` : '';
        zone.innerHTML = `<header class="ms-tete"><img src="icone-${p.type}.png" alt=""><div><h2><a class="ms-nom" href="adversaire.html?type=reel&id=${p.id}">${esc(nomJ(p))}</a></h2><small>${p.type === 'joueur' ? 'ATP' : 'WTA'}${p.condition === 'blesse' ? ' · <b class="ko">blessé(e)</b>' : ''}</small></div><a href="joueur.html?type=${p.type}">Fiche complète</a></header>
            ${blocOrdres(plan, info)}${blocXp(p)}${dispo}${blocTournois(st, p)}${blocCoupe(cp)}`;
        brancher(p, zone);
    }

    function brancher(p, zone) {
        // XP : compteur de points restants en direct
        const xp = zone.querySelector('[data-bloc="xp"]');
        if (xp) {
            const champs = [...xp.querySelectorAll('input')], reste = xp.querySelector('[data-reste]');
            const maj = () => { const r = p.points_experience - champs.reduce((t, c) => t + (Number(c.value) || 0), 0); reste.textContent = r; reste.classList.toggle('ko', r < 0); };
            champs.forEach(c => c.addEventListener('input', maj)); maj();
            xp.querySelector('[data-xp]').addEventListener('click', async () => {
                const repartition = Object.fromEntries(champs.map(c => [c.dataset.cle, Number(c.value) || 0]));
                const total = Object.values(repartition).reduce((a, b) => a + b, 0), e = xp.querySelector('.ms-etat');
                if (!total) return etat(e, 'Indique au moins un point.', false);
                if (total > p.points_experience) return etat(e, 'Pas plus de ' + p.points_experience + ' points.', false);
                try { await api('repartir-xp', { userId, playerId: p.id, repartition }); etat(e, 'Programmé : appliqué au changement de semaine.', true); } catch (err) { etat(e, err.message, false); }
            });
        }
        // ordres : enregistres des qu'on change le menu
        zone.querySelectorAll('select[data-semaine]').forEach(sel => sel.addEventListener('change', async () => {
            const e = zone.querySelector('[data-etat-ordres]');
            if (!sel.value) return;
            try {
                const d = await api('planification', { userId, playerId: p.id, semaine: Number(sel.dataset.semaine), action: sel.value });
                sel.classList.remove('vide');
                etat(e, (d.desinscriptions || []).length ? 'Enregistré. Blessé sans repos avant : désinscrit de ' + d.desinscriptions.join(', ') + '.' : 'Enregistré.', !(d.desinscriptions || []).length);
            } catch (err) { etat(e, err.message, false); }
        }));
        // tournois : styles puis mise
        zone.querySelectorAll('[data-tournoi]').forEach(b => b.querySelector('[data-valider]').addEventListener('click', async () => {
            const e = b.querySelector('.ms-etat'), tournoiId = Number(b.dataset.tournoi);
            try {
                await api('tournois/style', { userId, playerId: p.id, tournoiId, styles: [...b.querySelectorAll('select[data-index]')].map(s => s.value) });
                const mise = b.querySelector('[data-mise]');
                if (mise) await api('tournois/mise-energie', { userId, playerId: p.id, tournoiId, energieMisee: Math.floor(Number(mise.value) || 0) });
                etat(e, 'Enregistré.', true);
            } catch (err) { etat(e, err.message, false); }
        }));
        zone.querySelectorAll('[data-tie]').forEach(b => b.querySelector('[data-coupe]').addEventListener('click', async () => {
            const e = b.querySelector('.ms-etat');
            try {
                for (const s of b.querySelectorAll('select[data-numero]')) await api('coupe/style', { tieId: Number(b.dataset.tie), playerId: p.id, style: s.value, numero: Number(s.dataset.numero) });
                etat(e, 'Enregistré.', true);
            } catch (err) { etat(e, err.message, false); }
        }));
    }

    (async () => {
        try {
            const [d, sem] = await Promise.all([api('joueurs/' + userId), api('semaine').catch(() => null)]);
            const joueurs = d.players.filter(p => p.statut === 'valide').sort((a, b) => a.type.localeCompare(b.type));
            if (sem && sem.phase) {
                const f = sem.phase, h = sem.saisonLancee && sem.prochainAvancementAuto ? new Date(sem.prochainAvancementAuto) : null;
                $('#ms-intro').textContent = (f.type === 'tournoi' ? 'Semaine ' + f.positionSemaine : f.type === 'presaison' ? 'Pré-saison' : 'Semaine 0') + ' · Saison ' + f.numeroSaison
                    + (h ? ' · prochain changement de semaine ' + h.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Paris' }) + ' à 8 h' : '');
            }
            if (!joueurs.length) { $('#ms').innerHTML = '<p class="match-hint">Aucun personnage validé pour le moment.</p>'; return; }
            $('#ms').innerHTML = joueurs.map(p => `<article class="ms-carte" id="ms-${p.type}"><p class="match-hint">Chargement...</p></article>`).join('');
            await Promise.all(joueurs.map(p => carte(p, $('#ms-' + p.type)).catch(err => { $('#ms-' + p.type).innerHTML = `<p class="ms-aide ko">${esc(err.message)}</p>`; })));
        } catch (err) {
            $('#ms').innerHTML = `<p class="ms-aide ko">${esc(err.message)}</p>`;
        }
    })();
})();
