// « Tenue et style » (refonte /abcef/, 2026-12-22, demande utilisateur) : le coach choisit
// l'apparence 3D de son joueur et de sa joueuse : un modèle (coiffure et type de tenue, parmi les
// modèles Seed3D de refonte/seed3d.js) puis les couleurs de chaque zone (peau, cheveux, haut...).
// Animation : animerPerso de refonte/perso3d.js. Enregistrement en JSON dans players.apparence
// (POST /api/joueur/apparence/:id, contrôlé côté serveur).
// Variables globales lues par l'animation du personnage (perso3d.js).
var horloge = 0, pause = false, vitesse = 1;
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
    // Mode démo (page publique « proposition point par point ») : 2 personnages fictifs, rien n'est enregistré.
    const DEMO = !!window.TENUE_DEMO;
    const userId = localStorage.getItem('currentUserId');
    if (!userId && !DEMO) { location.href = 'connexion.html'; return; }

    // ---------- choix proposés ----------
    const PEAUX = ['#F3D5BE', '#E9C0A3', '#E0B08A', '#D09A72', '#B97E56', '#99643F', '#7A4E32', '#5A3824', '#3E2617'];
    const CHEVEUX = ['#120C0A', '#2A1A12', '#4A2E1C', '#6E4A2E', '#8E3B1C', '#B4521F', '#9C7A4C', '#C9A15A', '#E3CD95', '#9A9A9A', '#E8E4DC'];
    const TISSUS = ['#F6F6F4', '#111827', '#1E3A8A', '#74ACDF', '#0E7C66', '#2F8F5B', '#D4F000', '#F6C445', '#F08A24', '#E0403A', '#B8123E', '#E2689A', '#7B2CBF', '#7A1F2B'];
    // réglage enregistré (à plat) -> zone du modèle 3D
    const CLES = { peau: 'peau', couleurCheveux: 'cheveux', c1: 'c1', c2: 'c2', bas: 'bas', chaussettes: 'chaussettes', chaussures: 'chaussures', couleurCoiffe: 'bandeau', couleurPoignets: 'poignets' };
    const M3D = window.SEED3D;
    const modeles = p => M3D.PAR_TYPE[p.type === 'joueuse' ? 'joueuse' : 'joueur'];
    function defautModele(id) {
        const d = M3D.MODELES[id].defaut, a = { modele: id };
        for (const [k, z] of Object.entries(CLES)) a[k] = d[z].toUpperCase();
        return a;
    }
    const versCouleurs = a => { const c = {}; for (const [k, z] of Object.entries(CLES)) c[z] = a[k]; return c; };

    let joueurs = [], courant = null, app = null, enregistre = null;

    // ---------- 3D ----------
    const vue3d = { ok: false };
    function init3D() {
        const canvas = $('#te-canvas');
        let r;
        try { r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); } catch (e) { r = null; }
        if (!r || !r.getContext()) { $('#te-erreur').hidden = false; return; }
        r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
        r.outputEncoding = THREE.sRGBEncoding; r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 0.95;
        r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
        const scene = new THREE.Scene();
        scene.add(new THREE.HemisphereLight(0xe4ecff, 0x4a3a30, 0.75));
        const sol = new THREE.DirectionalLight(0xfff2e0, 2.1); sol.position.set(-2.5, 5, 4); sol.castShadow = true;
        sol.shadow.mapSize.set(1024, 1024); Object.assign(sol.shadow.camera, { left: -1.5, right: 1.5, top: 2.5, bottom: -0.5, near: 0.5, far: 12 });
        sol.shadow.bias = -0.0005; sol.shadow.normalBias = 0.02; scene.add(sol);
        const contre = new THREE.DirectionalLight(0x9fc4ff, 0.8); contre.position.set(3, 3, -4); scene.add(contre);
        const disque = new THREE.Mesh(new THREE.CircleGeometry(1.1, 48), new THREE.MeshStandardMaterial({ color: new THREE.Color('#B8643E').convertSRGBToLinear(), roughness: 0.95 }));
        disque.rotation.x = -Math.PI / 2; disque.receiveShadow = true; scene.add(disque);
        const ligne = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.05), new THREE.MeshStandardMaterial({ color: new THREE.Color('#F2EEE6').convertSRGBToLinear(), roughness: 0.9 }));
        ligne.rotation.x = -Math.PI / 2; ligne.position.set(0, 0.002, 0.55); ligne.receiveShadow = true; scene.add(ligne);
        const camera = new THREE.PerspectiveCamera(32, 3 / 4, 0.1, 40);
        const plateau = new THREE.Group(); scene.add(plateau);
        Object.assign(vue3d, { ok: true, r, scene, camera, plateau, angle: 0.5, auto: true, pose: 'repos', perso: null, raq: null, sig: '', dernierCoup: -10,
            j: { phase: 0, split: -10, frappe: null, celeb: null, prete: false, rebond: false } });
        // tourner en faisant glisser
        let glisse = null;
        canvas.addEventListener('pointerdown', e => { glisse = { x: e.clientX, a: vue3d.angle }; vue3d.auto = false; canvas.setPointerCapture(e.pointerId); });
        canvas.addEventListener('pointermove', e => { if (glisse) vue3d.angle = glisse.a + (e.clientX - glisse.x) * 0.012; });
        const fin = () => { glisse = null; };
        canvas.addEventListener('pointerup', fin); canvas.addEventListener('pointercancel', fin);
        const redim = () => {
            const b = $('#te-vue').getBoundingClientRect();
            r.setSize(b.width, b.height, false); camera.aspect = b.width / Math.max(1, b.height); camera.updateProjectionMatrix();
        };
        new ResizeObserver(redim).observe($('#te-vue')); redim();
        let avant = performance.now();
        const DUREE = { coup: 0.5, revers: 0.55, service: 1.25 };
        const boucle = t => {
            requestAnimationFrame(boucle);
            const dt = Math.min(0.05, (t - avant) / 1000); avant = t; horloge += dt;
            if (vue3d.auto) vue3d.angle += dt * 0.35;
            plateau.rotation.y = vue3d.angle;
            const h = vue3d.perso;
            if (h) {
                const j = vue3d.j, course = vue3d.pose === 'course' ? 1 : 0;
                j.phase += dt * (6 + 8 * course);
                if (DUREE[vue3d.pose] && horloge - vue3d.dernierCoup > DUREE[vue3d.pose] + 1.1) { j.frappe = { t: horloge, d: DUREE[vue3d.pose], type: vue3d.pose }; vue3d.dernierCoup = horloge; }
                animerPerso(h, j, course, dt, 0);
                const k = h.repos.teteFin[1];
                camera.position.set(0, k * 0.72, k * 2.75); camera.lookAt(0, k * 0.62, 0);
            }
            r.render(scene, camera);
        };
        requestAnimationFrame(boucle);
    }
    let demande = 0;
    async function majApercu() {
        if (!vue3d.ok || !courant) return;
        const id = app.modele, couleurs = versCouleurs(app);
        if (vue3d.perso && id === vue3d.sig) { vue3d.perso.colorer(couleurs); return; }
        const n = ++demande;
        $('#te-fabrique').hidden = false;
        try {
            const h = await M3D.construireSeed(id, couleurs);
            if (n !== demande) return; // un autre modèle a été choisi entre-temps
            h.colorer(versCouleurs(app));
            if (vue3d.perso) vue3d.plateau.remove(vue3d.perso.racine);
            if (!vue3d.raq) { vue3d.raq = creerRaquette(courant.type === 'joueuse' ? '#F2F0F1' : '#2A3B66'); vue3d.scene.add(vue3d.raq); } // raquette dans la scène, pas sur le plateau tournant : animerPerso la place en coordonnées du monde
            h.raq = vue3d.raq; vue3d.plateau.add(h.racine);
            vue3d.perso = h; vue3d.sig = id;
        } catch (e) { console.error(e); $('#te-erreur').hidden = false; }
        if (n === demande) $('#te-fabrique').hidden = true;
    }
    document.querySelectorAll('.te-poses button').forEach(b => b.addEventListener('click', () => {
        document.querySelectorAll('.te-poses button').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
        vue3d.pose = b.dataset.pose; vue3d.dernierCoup = -10; if (vue3d.j) vue3d.j.frappe = null;
    }));

    // ---------- réglages ----------
    const pastilles = (cle, liste, libre) => `<div class="te-nuancier" data-cle="${cle}">${liste.map(c => `<button type="button" class="te-past" style="--c:${c}" data-val="${c}" aria-label="Couleur ${c}" aria-pressed="${app[cle] === c}"></button>`).join('')}`
        + (libre !== false ? `<label class="te-libre${liste.includes(app[cle]) ? '' : ' actif'}" title="Toutes les couleurs"><input type="color" data-cle="${cle}" value="${app[cle] || '#ffffff'}"><span>Autre</span></label>` : '') + '</div>';
    const choix = (cle, liste) => `<div class="te-choix" data-cle="${cle}">${liste.map(([v, t]) => `<button type="button" data-val="${v}" aria-pressed="${String(app[cle]) === String(v)}">${t}</button>`).join('')}</div>`;
    const ligne = (titre, contenu, cache) => cache ? '' : `<div class="te-ligne"><span class="te-titre">${titre}</span>${contenu}</div>`;

    // la couleur d'origine du modèle est toujours proposée en premier
    const avecOrigine = (liste, cle) => { const o = defautModele(app.modele)[cle]; return liste.includes(o) ? liste : [o].concat(liste); };
    function rendreReglages() {
        const zones = M3D.zonesDe(app.modele), a = app, M = M3D.MODELES[a.modele];
        const jupe = a.modele === 'joueuse-classique';
        const l = (titre, cle, liste) => zones.includes(CLES[cle]) ? ligne(titre, pastilles(cle, avecOrigine(liste, cle))) : '';
        $('#te-reglages').innerHTML = `
        <details class="te-bloc" open><summary>Modèle</summary>
            ${ligne('Coiffure et tenue', choix('modele', modeles(courant).map(id => [id, M3D.MODELES[id].nom])))}
            <p class="te-note">La couleur d'origine de chaque zone est proposée en premier.</p>
        </details>
        <details class="te-bloc" open><summary>Peau et cheveux</summary>
            ${l('Teint', 'peau', PEAUX)}
            ${l('Cheveux', 'couleurCheveux', CHEVEUX)}
        </details>
        <details class="te-bloc" open><summary>Tenue</summary>
            ${l(M.blancHaut ? (/t-shirt/i.test(M.nom) ? 'T-shirt' : 'Débardeur') : 'Couleur du haut', 'c1', TISSUS)}
            ${l('Détails du haut', 'c2', TISSUS)}
            ${l(jupe ? 'Jupe' : 'Short', 'bas', TISSUS)}
            ${l('Chaussettes', 'chaussettes', TISSUS)}
            ${l('Chaussures', 'chaussures', TISSUS)}
        </details>
        <details class="te-bloc" open><summary>Accessoires</summary>
            ${l('Bandeau', 'couleurCoiffe', TISSUS)}
            ${l('Poignets éponge', 'couleurPoignets', TISSUS)}
        </details>`;
    }
    // un seul écouteur pour tous les réglages
    $('#te-reglages').addEventListener('click', e => {
        const b = e.target.closest('button[data-val]'); if (!b) return;
        const cle = b.parentElement.dataset.cle; let v = b.dataset.val;
        if (v === 'true' || v === 'false') v = v === 'true';
        changer(cle, v, true);
    });
    $('#te-reglages').addEventListener('input', e => {
        const el = e.target, cle = el.dataset.cle; if (!cle) return;
        if (el.type === 'color') changer(cle, el.value.toUpperCase(), false);
        else if (el.type === 'range') changer(cle, Number(el.value), false);
    });
    $('#te-reglages').addEventListener('change', e => { if (e.target.type === 'color') rendreGarde(); });
    // redessine les réglages en gardant les blocs ouverts/fermés
    function rendreGarde() {
        const ouverts = [...document.querySelectorAll('.te-bloc')].map(d => d.open);
        rendreReglages();
        document.querySelectorAll('.te-bloc').forEach((d, i) => { if (ouverts[i] !== undefined) d.open = ouverts[i]; });
    }
    const STRUCTURE = ['modele'];
    function changer(cle, v, clic) {
        if (cle === 'modele') {
            // les couleurs laissées d'origine suivent le nouveau modèle, celles choisies sont gardées
            const avant = defautModele(app.modele), apres = defautModele(v);
            for (const k of Object.keys(CLES)) if (app[k] === avant[k]) app[k] = apres[k];
        }
        app[cle] = v;
        if (clic || STRUCTURE.includes(cle)) rendreGarde();
        majApercu();
        majBarre();
    }
    function majBarre() {
        const modifie = JSON.stringify(app) !== JSON.stringify(enregistre);
        if (DEMO) { $('#te-barre').hidden = !modifie; return; }
        $('#te-barre').hidden = false;
        $('#te-enregistrer').disabled = !modifie; $('#te-annuler').disabled = !modifie;
        const e = $('#te-etat');
        if (modifie) { e.textContent = 'Changements non enregistrés'; e.className = 'te-etat'; }
        else if (!e.classList.contains('ok')) e.textContent = '';
    }
    $('#te-annuler').addEventListener('click', () => { app = JSON.parse(JSON.stringify(enregistre)); rendreGarde(); majApercu(); majBarre(); });
    $('#te-enregistrer').addEventListener('click', async () => {
        const e = $('#te-etat'), b = $('#te-enregistrer');
        b.disabled = true;
        try {
            const d = await api('joueur/apparence/' + courant.id, { apparence: app });
            courant.apparence = JSON.stringify(d.apparence);
            enregistre = JSON.parse(JSON.stringify(app));
            e.textContent = 'Enregistré'; e.className = 'te-etat ok';
            majBarre();
        } catch (err) { e.textContent = err.message; e.className = 'te-etat ko'; b.disabled = false; }
    });

    function choisir(p) {
        if (!DEMO && app && JSON.stringify(app) !== JSON.stringify(enregistre) && !confirm('Tes changements ne sont pas enregistrés. Les abandonner ?')) return;
        courant = p;
        let lu = {};
        try { lu = JSON.parse(p.apparence || '{}') || {}; } catch (e) { lu = {}; }
        const id = modeles(p).includes(lu.modele) ? lu.modele : modeles(p)[0];
        app = defautModele(id);
        for (const k of Object.keys(CLES)) if (typeof lu[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(lu[k])) app[k] = lu[k].toUpperCase();
        enregistre = JSON.parse(JSON.stringify(app));
        document.querySelectorAll('#te-onglets .tab-btn').forEach(b => { const a = Number(b.dataset.id) === p.id; b.classList.toggle('active', a); b.setAttribute('aria-selected', a); });
        if (vue3d.raq) { vue3d.scene.remove(vue3d.raq); vue3d.raq = null; }
        vue3d.sig = '';
        rendreReglages(); majApercu();
        $('#te-etat').textContent = ''; majBarre();
    }

    (async function () {
        init3D();
        if (DEMO) joueurs = [{ id: 1, type: 'joueur', prenom: 'Ton', nom: 'joueur', taille: 185 }, { id: 2, type: 'joueuse', prenom: 'Ta', nom: 'joueuse', taille: 172 }];
        else try {
            const d = await api('joueurs/' + userId);
            joueurs = (Array.isArray(d) ? d : d.players || d.joueurs || []).filter(p => p.statut !== 'refuse')
                .sort((a, b) => (a.type === 'joueur' ? 0 : 1) - (b.type === 'joueur' ? 0 : 1));
        } catch (e) { $('#te-reglages').innerHTML = '<p class="ko">' + esc(e.message) + '</p>'; return; }
        if (!joueurs.length) { $('#te').innerHTML = '<p class="match-hint">Crée d\'abord tes personnages pour choisir leur tenue.</p>'; return; }
        $('#te-onglets').innerHTML = joueurs.map(p => `<button type="button" class="tab-btn" role="tab" data-id="${p.id}">${esc(DEMO ? p.prenom + ' ' + p.nom : nomJ(p))}<small>${p.type === 'joueuse' ? 'WTA' : 'ATP'}</small></button>`).join('');
        $('#te-onglets').addEventListener('click', e => { const b = e.target.closest('.tab-btn'); if (b) { const p = joueurs.find(x => x.id === Number(b.dataset.id)); if (p && p !== courant) choisir(p); } });
        const voulu = new URLSearchParams(location.search).get('type');
        choisir(joueurs.find(p => p.type === voulu) || joueurs[0]);
    })();
    if (!DEMO) window.addEventListener('beforeunload', e => { if (app && JSON.stringify(app) !== JSON.stringify(enregistre)) { e.preventDefault(); e.returnValue = ''; } });
})();
