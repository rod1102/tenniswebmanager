// « Tenue et style » (refonte /abcef/, 2026-12-22, demande utilisateur) : le coach choisit
// l'apparence 3D de son joueur et de sa joueuse (peau, cheveux, tenue, accessoires...).
// Aperçu en direct avec le générateur refonte/perso3d.js ; enregistrement en JSON dans
// players.apparence (POST /api/joueur/apparence/:id, contrôlé côté serveur).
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
    const YEUX = ['#2A1A10', '#4A3020', '#6B4A2A', '#4C5A3C', '#3F6B8C', '#7A8C9A'];
    const CHEVEUX = ['#120C0A', '#2A1A12', '#4A2E1C', '#6E4A2E', '#8E3B1C', '#B4521F', '#9C7A4C', '#C9A15A', '#E3CD95', '#9A9A9A', '#E8E4DC'];
    const TISSUS = ['#F6F6F4', '#111827', '#1E3A8A', '#74ACDF', '#0E7C66', '#2F8F5B', '#D4F000', '#F6C445', '#F08A24', '#E0403A', '#B8123E', '#E2689A', '#7B2CBF', '#7A1F2B'];
    const COIFFURES = [['court', 'Courts'], ['ondules', 'Mi-longs'], ['longs', 'Longs'], ['queue', 'Queue de cheval'], ['dreads', 'Dreadlocks'], ['aucun', 'Rasés']];

    const DEFAUT = {
        joueur: { peau: '#D09A72', yeux: '#2A1A10', taches: false, barbe: 'aucune', carrure: 1, cheveux: 'court', longueur: 0.5, couleurCheveux: '#2A1A12', pointes: '',
            tenue: 'short', manches: true, c1: '#F6F6F4', motif: 'uni', c2: '#1E3A8A', avecLisere: false, lisere: '#1E3A8A', bas: '#F6F6F4', chaussettes: '#F6F6F4',
            chaussures: '#F6F6F4', semelle: '#C9CED6', coiffe: 'aucun', couleurCoiffe: '#F6F6F4', chouchou: '#F6F6F4', poignets: 'aucun', couleurPoignets: '#F6F6F4' },
        joueuse: { peau: '#E0B08A', yeux: '#2A1A10', taches: false, barbe: 'aucune', carrure: 0.92, cheveux: 'queue', longueur: 0.55, couleurCheveux: '#4A2E1C', pointes: '',
            tenue: 'robe', manches: false, c1: '#F6F6F4', motif: 'uni', c2: '#E2689A', avecLisere: true, lisere: '#E2689A', bas: '#F6F6F4', chaussettes: '#F6F6F4',
            chaussures: '#F6F6F4', semelle: '#C9CED6', coiffe: 'aucun', couleurCoiffe: '#F6F6F4', chouchou: '#E2689A', poignets: 'aucun', couleurPoignets: '#F6F6F4' }
    };

    let joueurs = [], courant = null, app = null, enregistre = null;

    // réglages (à plat) -> profil du générateur 3D
    function versProfil(a, p) {
        const F = p.type === 'joueuse';
        const taille = Math.min(2.1, Math.max(1.5, (Number(p.taille) || (F ? 172 : 185)) / 100));
        const pg = a.poignets, cp = a.couleurPoignets;
        return {
            femme: F, taille, carrure: a.carrure, peau: a.peau, yeux: a.yeux, taches: a.taches,
            barbe: F ? 'aucune' : a.barbe, couleurBarbe: a.couleurCheveux,
            cheveux: a.cheveux, longueur: a.longueur, couleurCheveux: a.couleurCheveux, pointes: a.pointes || a.couleurCheveux,
            maillot: { c1: a.c1, c2: a.c2, motif: a.motif, lisere: a.avecLisere ? a.lisere : null, manches: !F && a.manches },
            tenue: F ? a.tenue : 'short', short: a.bas, jupe: { bas: a.tenue === 'robe' ? 0.72 : 0.74, largeur: 0.255, plis: 0.006 },
            chaussettes: a.chaussettes, chaussures: a.chaussures, semelle: a.semelle,
            visiere: a.coiffe === 'visiere' ? a.couleurCoiffe : null, bandeau: a.coiffe === 'bandeau' ? a.couleurCoiffe : null,
            chouchou: a.cheveux === 'queue' ? a.chouchou : null,
            poignets: { D: pg === 'D' || pg === 'deux' ? cp : null, G: pg === 'G' || pg === 'deux' ? cp : null }
        };
    }
    // ce qui change la forme (il faut refabriquer) ; le reste n'est que de la couleur
    const forme = (a, p) => JSON.stringify([p.type, a.carrure, a.cheveux, a.cheveux === 'longs' || a.cheveux === 'queue' ? a.longueur : 0, p.type === 'joueuse' ? a.tenue : a.manches,
        a.barbe === 'pleine' && p.type !== 'joueuse', a.coiffe, a.poignets]);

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
    let minuteur = null;
    function majApercu(immediat) {
        if (!vue3d.ok || !courant) return;
        const P = versProfil(app, courant), sig = forme(app, courant);
        if (vue3d.perso && sig === vue3d.sig) { colorerPerso(vue3d.perso, P); return; }
        clearTimeout(minuteur);
        $('#te-fabrique').hidden = false;
        // laisser l'indicateur s'afficher avant le calcul (environ une seconde)
        minuteur = setTimeout(() => {
            try {
                const h = construirePerso(P);
                if (vue3d.perso) { vue3d.plateau.remove(vue3d.perso.racine); vue3d.perso.corps.geometry.dispose(); }
                if (!vue3d.raq) { vue3d.raq = creerRaquette(courant.type === 'joueuse' ? '#F2F0F1' : '#2A3B66'); vue3d.scene.add(vue3d.raq); } // raquette dans la scène, pas sur le plateau tournant : animerPerso la place en coordonnées du monde
                h.raq = vue3d.raq; vue3d.plateau.add(h.racine);
                vue3d.perso = h; vue3d.sig = sig;
            } catch (e) { console.error(e); }
            $('#te-fabrique').hidden = true;
        }, immediat ? 30 : 220);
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

    function rendreReglages() {
        const F = courant.type === 'joueuse', a = app;
        const longueurVisible = a.cheveux === 'longs' || a.cheveux === 'queue';
        const bas = F ? (a.tenue === 'jupe' ? 'Couleur de la jupe' : a.tenue === 'short' ? 'Couleur du short' : '') : 'Couleur du short';
        $('#te-reglages').innerHTML = `
        <details class="te-bloc" open><summary>Peau et visage</summary>
            ${ligne('Teint', pastilles('peau', PEAUX))}
            ${ligne('Yeux', pastilles('yeux', YEUX))}
            ${ligne('Taches de rousseur', choix('taches', [[false, 'Non'], [true, 'Oui']]))}
            ${ligne('Barbe', choix('barbe', [['aucune', 'Aucune'], ['courte', 'De quelques jours'], ['pleine', 'Pleine']]), F)}
            ${ligne('Carrure', `<div class="te-curseur"><small>Fine</small><input type="range" min="0.85" max="1.15" step="0.01" value="${a.carrure}" data-cle="carrure" aria-label="Carrure"><small>Athlétique</small></div>`)}
        </details>
        <details class="te-bloc" open><summary>Cheveux</summary>
            ${ligne('Coiffure', choix('cheveux', COIFFURES))}
            ${ligne('Longueur', `<div class="te-curseur"><small>Courts</small><input type="range" min="0" max="1" step="0.05" value="${a.longueur}" data-cle="longueur" aria-label="Longueur des cheveux"><small>Très longs</small></div>`, !longueurVisible)}
            ${ligne(F ? 'Couleur' : 'Couleur (cheveux et barbe)', pastilles('couleurCheveux', CHEVEUX))}
            ${ligne('Reflets aux pointes', `<div class="te-nuancier" data-cle="pointes"><button type="button" class="te-past te-pareil" data-val="" aria-pressed="${!a.pointes}" aria-label="Comme les cheveux">=</button>${CHEVEUX.map(c => `<button type="button" class="te-past" style="--c:${c}" data-val="${c}" aria-label="Couleur ${c}" aria-pressed="${a.pointes === c}"></button>`).join('')}</div>`, a.cheveux === 'aucun')}
        </details>
        <details class="te-bloc" open><summary>Tenue</summary>
            ${ligne('Type', F ? choix('tenue', [['robe', 'Robe'], ['jupe', 'Jupe et haut'], ['short', 'Short et haut']]) : choix('manches', [[true, 'Maillot à manches'], [false, 'Débardeur']]))}
            ${ligne(F && a.tenue === 'robe' ? 'Couleur de la robe' : 'Couleur du haut', pastilles('c1', TISSUS))}
            ${ligne('Motif', choix('motif', [['uni', 'Uni'], ['rayures', 'Rayures'], ['fleurs', 'Fleurs'], ['pois', 'Pois']]))}
            ${ligne('Couleur du motif', pastilles('c2', TISSUS), a.motif === 'uni')}
            ${ligne('Liseré', choix('avecLisere', [[false, 'Sans'], [true, 'Avec']]))}
            ${ligne('Couleur du liseré', pastilles('lisere', TISSUS), !a.avecLisere)}
            ${ligne(bas, pastilles('bas', TISSUS), !bas)}
            ${ligne('Chaussettes', pastilles('chaussettes', TISSUS))}
        </details>
        <details class="te-bloc"><summary>Accessoires</summary>
            ${ligne('Sur la tête', choix('coiffe', [['aucun', 'Rien'], ['visiere', 'Visière'], ['bandeau', 'Bandeau']]))}
            ${ligne('Couleur', pastilles('couleurCoiffe', TISSUS), a.coiffe === 'aucun')}
            ${ligne('Chouchou', pastilles('chouchou', TISSUS), a.cheveux !== 'queue')}
            ${ligne('Poignets éponge', choix('poignets', [['aucun', 'Aucun'], ['D', 'Bras droit'], ['G', 'Bras gauche'], ['deux', 'Les deux']]))}
            ${ligne('Couleur des poignets', pastilles('couleurPoignets', TISSUS), a.poignets === 'aucun')}
        </details>
        <details class="te-bloc"><summary>Chaussures</summary>
            ${ligne('Chaussures', pastilles('chaussures', TISSUS))}
            ${ligne('Semelle', pastilles('semelle', ['#C9CED6', '#F6F6F4', '#111827', '#E2689A', '#D4F000', '#74ACDF', '#B8643E']))}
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
    const STRUCTURE = ['cheveux', 'tenue', 'motif', 'avecLisere', 'coiffe', 'poignets', 'manches'];
    function changer(cle, v, clic) {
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
        app = Object.assign({}, DEFAUT[p.type === 'joueuse' ? 'joueuse' : 'joueur'], lu);
        enregistre = JSON.parse(JSON.stringify(app));
        document.querySelectorAll('#te-onglets .tab-btn').forEach(b => { const a = Number(b.dataset.id) === p.id; b.classList.toggle('active', a); b.setAttribute('aria-selected', a); });
        if (vue3d.raq) { vue3d.scene.remove(vue3d.raq); vue3d.raq = null; }
        vue3d.sig = '';
        rendreReglages(); majApercu(true);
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
