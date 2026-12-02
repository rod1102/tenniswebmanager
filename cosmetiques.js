/*
 * Cadeaux cosmetiques du calendrier de l'Avent affiches sur le site (2026-11-26) :
 *  - emoji a cote du pseudo d'un coach : tous les liens vers coach.html?id=N, et
 *    tout element [data-emoji-coach="N"] (titre de la fiche coach) ;
 *  - cadre autour d'un avatar rond : elements [data-cadre-coach="N"] ;
 *  - fond de fiche (neige / guirlandes) : elements [data-fiche-coach="N"].
 * N = id du coach. Les pages rendues dynamiquement sont suivies (MutationObserver).
 * Necessite cadeaux.js (dessins). Aucun effet si le coach n'a rien equipe.
 */
(function () {
    const C = window.TWMCadeaux;
    if (!C) return;
    const cache = new Map();
    const EMOJI = { 'emoji:boule': C.emojiBoule, 'emoji:raquette': C.emojiRaquette, 'emoji:etoile': C.emojiEtoile };
    const CADRE = { 'cadre:balle': 'balle', 'cadre:flocons': 'flocons', 'cadre:guirlande': 'dore' };
    const decoFiche = {};
    function svgFiche(code) {
        if (!decoFiche[code]) {
            const html = code === 'fiche:neige' ? C.ficheNeige() : C.ficheFestive();
            const m = html.match(/<svg[\s\S]*?<\/svg>/);
            decoFiche[code] = m ? m[0].replace('<svg ', '<svg class="fiche-deco-svg" ') : '';
        }
        return decoFiche[code];
    }
    const idDe = function (href) { const m = /coach\.html\?id=(\d+)/.exec(href || ''); return m ? Number(m[1]) : 0; };

    async function charger(ids) {
        const manquants = ids.filter(function (id) { return id && !cache.has(id); });
        if (!manquants.length) return;
        manquants.forEach(function (id) { cache.set(id, {}); });
        try {
            const r = await fetch('/api/cosmetiques/equipes?ids=' + manquants.join(','));
            if (!r.ok) return;
            const d = await r.json();
            manquants.forEach(function (id) { cache.set(id, (d.equipes || {})[id] || {}); });
        } catch (e) { /* reseau : rien d'affiche */ }
    }

    let enCours = false, encore = false;
    async function appliquer() {
        if (enCours) { encore = true; return; }
        enCours = true;
        try {
            const liens = Array.prototype.slice.call(document.querySelectorAll('a[href*="coach.html?id="]:not([data-emoji-fait])'));
            const emojis = Array.prototype.slice.call(document.querySelectorAll('[data-emoji-coach]:not([data-emoji-fait])'));
            const cadres = Array.prototype.slice.call(document.querySelectorAll('[data-cadre-coach]:not([data-cadre-fait])'));
            const fiches = Array.prototype.slice.call(document.querySelectorAll('[data-fiche-coach]:not([data-fiche-fait])'));
            if (!liens.length && !emojis.length && !cadres.length && !fiches.length) { await poserStylos(); return; }
            const ids = new Set();
            liens.forEach(function (a) { ids.add(idDe(a.getAttribute('href'))); });
            emojis.forEach(function (e) { ids.add(Number(e.dataset.emojiCoach)); });
            cadres.forEach(function (e) { ids.add(Number(e.dataset.cadreCoach)); });
            fiches.forEach(function (e) { ids.add(Number(e.dataset.ficheCoach)); });
            await charger(Array.from(ids));
            const poserEmoji = function (el, id) {
                el.setAttribute('data-emoji-fait', '1');
                const code = (cache.get(id) || {}).emoji;
                if (code && EMOJI[code] && !el.querySelector('.pseudo-emoji')) el.insertAdjacentHTML('beforeend', '<span class="pseudo-emoji" aria-hidden="true">' + EMOJI[code](18) + '</span>');
            };
            liens.forEach(function (a) { poserEmoji(a, idDe(a.getAttribute('href'))); });
            emojis.forEach(function (e) { poserEmoji(e, Number(e.dataset.emojiCoach)); });
            cadres.forEach(function (e) {
                e.setAttribute('data-cadre-fait', '1');
                const code = (cache.get(Number(e.dataset.cadreCoach)) || {}).cadre;
                if (code && CADRE[code]) {
                    e.classList.add('avec-cadre');
                    e.insertAdjacentHTML('beforeend', '<span class="cadre-avatar" aria-hidden="true">' + C.cadreSeul(CADRE[code], 150) + '</span>');
                }
            });
            fiches.forEach(function (e) {
                e.setAttribute('data-fiche-fait', '1');
                const code = (cache.get(Number(e.dataset.ficheCoach)) || {}).fiche;
                if (code === 'fiche:neige' || code === 'fiche:festive') {
                    e.classList.add('fiche-deco');
                    e.insertAdjacentHTML('afterbegin', svgFiche(code));
                }
            });
            await poserStylos();
        } finally {
            enCours = false;
            if (encore) { encore = false; setTimeout(appliquer, 50); }
        }
    }

    /* ---------- Bouton stylo : changer ses propres cadeaux (2026-12-02) ----------
       Sur MES elements uniquement (id = coach connecte) et seulement pour un type
       dont j'ai debloque au moins un cadeau : cadre de l'avatar, emoji du pseudo,
       fond de fiche. Ouvre un petit choix (cadeaux debloques + « Aucun »). */
    const NOMS = {
        'cadre:balle': 'Balle de tennis', 'cadre:flocons': 'Cristaux de givre', 'cadre:guirlande': 'Guirlande de sapin',
        'emoji:boule': 'Boule de Noël', 'emoji:raquette': 'Raquette', 'emoji:etoile': 'Étoile de Noël',
        'fiche:neige': 'Neige', 'fiche:festive': 'Guirlandes festives'
    };
    const TITRES = { cadre: "Cadre autour de l'avatar", emoji: 'Emoji à côté du pseudo', fiche: 'Fond de la fiche' };
    let moi = 0;
    try { moi = Number(localStorage.getItem('currentUserId')) || 0; } catch (e) { moi = 0; }
    let mesCadeaux = null; // { possedes: [codes], equipes: {type: code} }
    async function chargerMesCadeaux() {
        if (!moi) return null;
        if (mesCadeaux) return mesCadeaux;
        try {
            const r = await fetch('/api/cosmetiques');
            if (!r.ok) return null;
            const d = await r.json();
            mesCadeaux = { possedes: (d.possedes || []).map(function (p) { return p.code; }), equipes: d.equipes || {} };
        } catch (e) { return null; }
        return mesCadeaux;
    }
    const disponibles = function (type) { return (mesCadeaux ? mesCadeaux.possedes : []).filter(function (c) { return c.split(':')[0] === type && NOMS[c]; }); };
    const STYLO_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M13.5 6.5l4 4" stroke="currentColor" stroke-width="2"/></svg>';
    async function poserStylos() {
        if (!moi) return;
        const cibles = [
            ['cadre', '[data-cadre-coach="' + moi + '"]:not([data-stylo-fait])'],
            ['emoji', '[data-emoji-coach="' + moi + '"]:not([data-stylo-fait])'],
            ['fiche', '[data-fiche-coach="' + moi + '"]:not([data-stylo-fait])']
        ];
        const trouves = cibles.map(function (c) { return [c[0], Array.prototype.slice.call(document.querySelectorAll(c[1]))]; }).filter(function (c) { return c[1].length; });
        if (!trouves.length) return;
        if (!(await chargerMesCadeaux())) return;
        trouves.forEach(function (c) {
            const type = c[0];
            c[1].forEach(function (el) {
                el.setAttribute('data-stylo-fait', '1');
                if (!disponibles(type).length) return;
                el.classList.add('stylo-hote-' + type);
                el.insertAdjacentHTML('beforeend', '<button type="button" class="stylo-cosm stylo-' + type + '" data-stylo="' + type + '" title="Modifier : ' + TITRES[type] + '" aria-label="Modifier : ' + TITRES[type] + '">' + STYLO_SVG + '</button>');
            });
        });
    }
    function apercu(type, code) {
        if (!code) return '<span class="stylo-apercu-vide">—</span>';
        if (type === 'cadre') return C.cadreSeul(CADRE[code], 44);
        if (type === 'emoji') return EMOJI[code](26);
        return '<span class="stylo-apercu-fiche">' + (code === 'fiche:neige' ? '❄' : '✦') + '</span>';
    }
    function ouvrirChoix(type) {
        const actuel = (mesCadeaux.equipes || {})[type] || null;
        const options = [null].concat(disponibles(type));
        const fond = document.createElement('div');
        fond.className = 'stylo-voile';
        fond.innerHTML = '<div class="stylo-boite" role="dialog" aria-modal="true" aria-label="' + TITRES[type] + '">' +
            '<div class="stylo-tete"><b>' + TITRES[type] + '</b><button type="button" class="stylo-fermer" aria-label="Fermer">✕</button></div>' +
            '<div class="stylo-options">' + options.map(function (code) {
                return '<button type="button" class="stylo-option' + (code === actuel ? ' choisi' : '') + '" data-code="' + (code || '') + '" aria-pressed="' + (code === actuel) + '">' +
                    '<span class="stylo-apercu">' + apercu(type, code) + '</span><span>' + (code ? NOMS[code] : 'Aucun') + '</span></button>';
            }).join('') + '</div><div class="stylo-erreur" aria-live="polite"></div></div>';
        document.body.appendChild(fond);
        const clavier = function (e) { if (e.key === 'Escape') fermer(); };
        const fermer = function () { fond.remove(); document.removeEventListener('keydown', clavier); };
        document.addEventListener('keydown', clavier);
        fond.addEventListener('click', async function (e) {
            e.stopPropagation();
            if (e.target === fond || e.target.closest('.stylo-fermer')) return fermer();
            const opt = e.target.closest('.stylo-option');
            if (!opt) return;
            const code = opt.dataset.code || null;
            if (code === actuel) return fermer();
            try {
                const r = await fetch('/api/cosmetiques/equiper', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: type, code: code }) });
                const d = await r.json().catch(function () { return {}; });
                if (!r.ok) { fond.querySelector('.stylo-erreur').textContent = d.error || 'Impossible de modifier.'; return; }
            } catch (err) { fond.querySelector('.stylo-erreur').textContent = 'Erreur réseau, réessaie.'; return; }
            fermer();
            mesCadeaux = null;
            window.TWMCosmetiques.rafraichir();
        });
        const premier = fond.querySelector('.stylo-option.choisi') || fond.querySelector('.stylo-option');
        if (premier) premier.focus();
    }
    document.addEventListener('click', function (e) {
        const b = e.target.closest && e.target.closest('.stylo-cosm');
        if (!b) return;
        e.preventDefault();
        e.stopPropagation();
        if (mesCadeaux) ouvrirChoix(b.dataset.stylo);
    }, true);
    const style = document.createElement('style');
    style.textContent =
        '.stylo-hote-cadre,.stylo-hote-fiche{position:relative}.stylo-hote-cadre{overflow:visible!important}' +
        '.stylo-cosm{display:inline-grid;place-items:center;width:28px;height:28px;padding:0;border-radius:50%;border:1.5px solid rgba(255,255,255,.35);background:rgba(10,22,40,.85);color:#fff;cursor:pointer;z-index:5;line-height:0;vertical-align:middle}' +
        '.stylo-cosm svg{width:15px;height:15px}.stylo-cosm:hover,.stylo-cosm:focus-visible{border-color:#D4F000;color:#D4F000;outline:none}' +
        '.player-avatar .stylo-cosm{width:28px;height:28px}' +
        '.stylo-cadre{position:absolute;right:-18px;bottom:-10px}.stylo-fiche{position:absolute;top:8px;right:8px}' +
        '.stylo-emoji{margin-left:8px;width:26px;height:26px;vertical-align:.25em}' +
        '.stylo-voile{position:fixed;inset:0;z-index:2000;background:rgba(5,12,22,.72);display:grid;place-items:center;padding:16px}' +
        '.stylo-boite{background:#10243A;color:#F5F7FA;border:1px solid rgba(255,255,255,.14);border-radius:16px;padding:18px;width:min(380px,100%);font-family:"IBM Plex Sans",system-ui,sans-serif;box-shadow:0 20px 50px rgba(0,0,0,.5);text-align:left;text-transform:none;letter-spacing:normal}' +
        '.stylo-tete{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px}.stylo-tete b{font-size:15px}' +
        '.stylo-fermer{background:none;border:0;color:#C4CDD6;font-size:18px;cursor:pointer}' +
        '.stylo-options{display:grid;gap:8px}' +
        '.stylo-option{display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:8px 12px;border-radius:12px;border:1.5px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);color:inherit;font-family:inherit;font-weight:600;font-size:14px;cursor:pointer}' +
        '.stylo-option:hover,.stylo-option:focus-visible{border-color:rgba(212,240,0,.6);outline:none}.stylo-option.choisi{border-color:#D4F000;background:rgba(212,240,0,.08)}' +
        '.stylo-apercu{width:48px;height:48px;display:grid;place-items:center;flex:none}.stylo-apercu svg{max-width:100%;max-height:100%}' +
        '.stylo-apercu-vide,.stylo-apercu-fiche{font-size:22px;color:#8B98A5}.stylo-erreur{color:#FF8A80;font-size:13px;margin-top:8px;min-height:1em}';
    document.head.appendChild(style);

    let minuteur = null;
    const planifier = function () { clearTimeout(minuteur); minuteur = setTimeout(appliquer, 250); };
    function init() {
        appliquer();
        new MutationObserver(planifier).observe(document.body, { childList: true, subtree: true });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
    window.TWMCosmetiques = { rafraichir: function () { cache.clear(); document.querySelectorAll('[data-emoji-fait],[data-cadre-fait],[data-fiche-fait],[data-stylo-fait]').forEach(function (e) { e.removeAttribute('data-emoji-fait'); e.removeAttribute('data-cadre-fait'); e.removeAttribute('data-fiche-fait'); e.removeAttribute('data-stylo-fait'); e.classList.remove('avec-cadre', 'fiche-deco'); }); document.querySelectorAll('.pseudo-emoji,.cadre-avatar,.fiche-deco-svg,.stylo-cosm').forEach(function (e) { e.remove(); }); appliquer(); } };
})();
