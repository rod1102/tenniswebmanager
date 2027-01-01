// Ecran de victoire en tournoi. Sur la page Resultats de /abcef/ il part une seule fois par
// titre, et seulement APRES que le coach a vu le resultat de la finale (jamais de spoil).
(function () {
    const W = window.WXYZ, esc = W.esc;
    W.fete = function (o) {
        const s = o.t, z = document.createElement('div');
        z.innerHTML = `<div class="fete s-${esc(s.surface)}" role="dialog" aria-modal="true" aria-label="Victoire" style="--s:var(--${esc(s.surface)})"><div class="ray"></div><div class="z"><div class="cp">${W.trophee(s, 250)}${o.portrait || ''}</div><h1>${esc(o.nom)}</h1><p class="ou">remporte ${esc(s.nom)}</p>
<div class="gain"><div><b>${s.cat === 'slam' ? 'Grand Chelem' : s.cat === 'finals' ? 'Masters' : esc(s.cat)}</b>${s.cat === 'slam' || s.cat === 'finals' ? 'au palmarès' : 'titre ' + esc(s.circuit)}</div>${o.points ? `<div><b>+${W.nb(o.points)}</b>points</div>` : ''}<div><b>+${o.packs}</b>packs de cartes</div></div>
<div class="bt"><a href="/abcef/musee.html?coach=${Number(o.coach)}">Aller au musée</a><button type="button">Fermer</button></div></div></div>`;
        document.body.append(z); document.body.style.overflow = 'hidden';
        const b = z.querySelector('button'), touche = e => { if (e.key === 'Escape') fermer(); };
        const fermer = () => { z.remove(); document.body.style.overflow = ''; document.removeEventListener('keydown', touche); if (o.fin) o.fin(); };
        b.onclick = fermer; document.addEventListener('keydown', touche); b.focus({ preventScroll: true });
        setTimeout(() => window.lancerConfettis && lancerConfettis(6000), 700);
    };
    if (document.body.dataset.page !== 'matchs') return;

    const CLE = 'twm.victoiresVues', vues = () => { try { return JSON.parse(localStorage.getItem(CLE)) || []; } catch (e) { return []; } };
    async function annoncer(id) {
        if (vues().includes(id) || document.querySelector('.fete')) return;
        const v = (await (await fetch('/api/nouveautes/victoire/' + id)).json()).victoire;
        if (vues().includes(id)) return;
        localStorage.setItem(CLE, JSON.stringify([...vues(), id].slice(-300)));
        if (v) W.fete({ ...v, portrait: v.photo ? `<span class="por" style="width:104px;height:104px"><img src="${esc(v.photo)}" alt=""></span>` : '' });
    }
    const lancer = (id, ms) => setTimeout(() => annoncer(id).catch(() => {}), ms);
    document.addEventListener('click', e => {
        const b = e.target.closest('.match-card[data-match-id] .match-mode-btn[data-mode]');
        if (!b || b.disabled) return;
        const carte = b.closest('.match-card'), id = carte.dataset.matchId, zone = carte.querySelector('.match-viewer'), mode = b.dataset.mode;
        // seule une finale peut declencher la fete (le tour est deja ecrit sur la carte)
        if (!/^\s*Finale/i.test((carte.querySelector('.match-card-meta') || {}).textContent || '')) return;
        if (carte.suiviFete) carte.suiviFete.disconnect();
        let fini = false; const dire = ms => { if (!fini) { fini = true; carte.suiviFete.disconnect(); lancer(id, ms); } };
        carte.suiviFete = new MutationObserver(() => {
            if (mode === 'resultat' && zone.querySelector('.match-result')) dire(1300);
            else if (mode === 'stats' && zone.textContent.trim() && !zone.querySelector('.match-viewer-loading')) dire(2500);
            else if (mode === 'live' && zone.querySelector('.live-log-match_fin')) dire(1800);
            else if (mode === 'teletexte') {
                // le coach lit a son rythme : on attend que la derniere ligne soit a l'ecran
                const l = zone.querySelector('.match-journal'), d = l && l.lastElementChild;
                if (d) { carte.suiviFete.disconnect(); const io = new IntersectionObserver(r => { if (r.some(x => x.isIntersecting) && !fini) { fini = true; io.disconnect(); lancer(id, 1300); } }, { threshold: 1 }); io.observe(d); }
            }
        });
        carte.suiviFete.observe(zone, { childList: true, subtree: true });
    }, true);
})();
