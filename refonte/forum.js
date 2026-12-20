// Page Forum de la refonte : les conversations viennent de Discord (forum-discord.js).
(function () {
    const uid = localStorage.getItem('currentUserId');
    if (!uid) { location.href = 'connexion.html'; return; }
    const racine = document.getElementById('forum');
    const $ = (s, r = racine) => r.querySelector(s);
    const esc = t => String(t ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
    const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
    const ICONE = { texte: svg('M9 4 7 20M17 4l-2 16M4.500 9h16M3.500 15h16'), forum: svg('M4 5h16v11h-8l-4.500 4v-4H4zM8 9h8M8 12.500h5'), reglages: svg('M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4'),
        groupe: svg('M5 21V4M5 4h12l-2 4 2 4H5'), mp: svg('M3 6h18v12H3zM3 7l9 6 9-6'), nouveau: svg('M12 5v14M5 12h14'), compte: svg('M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.700 21a2 2 0 0 1-3.400 0') };
    const PALETTE = ['👍', '❤️', '😂', '😮', '😢', '😡', '🔥', '👏', '🎾', '🏆', '💪', '🙏', '😎', '🤔', '👀', '🎉', '✅', '❌', '💯', '😅', '🤣', '😍', '🫡', '🥲'];

    let etat = null, vue = { type: '', id: '' }, donnees = null, messages = [], reponse = null, minuteur = 0, tour = 0;

    async function api(chemin, options) {
        const o = options && options.corps ? { method: options.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.corps) } : options;
        let r, d;
        try { r = await fetch('/api/' + chemin, o); d = await r.json(); } catch (e) { throw new Error('Le site ne répond pas, réessaie dans un instant.'); }
        if (r.status === 401) { localStorage.removeItem('currentUserId'); location.href = 'connexion.html'; }
        if (!r.ok) throw new Error(d.error || 'Une erreur est survenue.');
        return d;
    }

    // ----- dates -----
    const heure = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    function jour(t) {
        const d = new Date(t), n = new Date(), ecart = Math.round((new Date(n).setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
        if (ecart === 0) return 'Aujourd’hui';
        if (ecart === 1) return 'Hier';
        return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === n.getFullYear() ? undefined : 'numeric' });
    }

    // ----- mise en forme de Discord : tout est d'abord echappe, puis quelques balises sures -----
    function enligne(t) {
        const gardes = [];
        const garder = h => '\u0001' + (gardes.push(h) - 1) + '\u0002';
        t = t.replace(/`([^`\n]+)`/g, (x, c) => garder(`<code>${esc(c)}</code>`));
        t = t.replace(/<(a?):(\w+):(\d+)>/g, (x, a, n, id) => garder(`<img class="emo" src="https://cdn.discordapp.com/emojis/${id}.${a ? 'gif' : 'webp'}?size=48" alt=":${esc(n)}:" title=":${esc(n)}:">`));
        const lien = (u, texte) => garder(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${esc(texte)}</a>`);
        t = t.replace(/\[([^\]\n]+)\]\(<?(https?:\/\/[^\s)>]+)>?\)/g, (x, n, u) => lien(u, n));
        t = t.replace(/<?(https?:\/\/[^\s<>\u0001]*[^\s<>\u0001.,;:!?)'"])>?/g, (x, u) => lien(u, u));
        t = esc(t).replace(/\|\|([\s\S]+?)\|\|/g, '<button type="button" class="spoil" title="Afficher">$1</button>')
            .replace(/\*\*([\s\S]+?)\*\*/g, '<b>$1</b>').replace(/__([\s\S]+?)__/g, '<u>$1</u>').replace(/~~([\s\S]+?)~~/g, '<s>$1</s>')
            .replace(/(^|[^*\w])\*([^*\s][^*\n]*)\*/g, '$1<i>$2</i>').replace(/(^|[^_\w])_([^_\s][^_\n]*)_(?!\w)/g, '$1<i>$2</i>');
        for (let i = 0; i < 3; i++) t = t.replace(/\u0001(\d+)\u0002/g, (x, n) => gardes[n]);
        return t;
    }
    function formater(texte) {
        return texte.split(/(```[\s\S]*?```)/g).map(p => {
            if (/^```[\s\S]*```$/.test(p)) return `<pre>${esc(p.slice(3, -3).replace(/^\w+\n/, '').trim())}</pre>`;
            const blocs = [];
            p.split('\n').forEach(l => {
                const cite = /^> ?/.test(l), titre = /^(#{1,3}|-#) +/.exec(l);
                const h = titre && titre[1] !== '-#' ? `<b>${enligne(l.slice(titre[0].length))}</b>` : enligne(l.replace(/^> ?|^-# +/, '').replace(/^(\s*)[-*] /, '$1• '));
                const d = blocs[blocs.length - 1];
                if (d && d.cite === cite) d.l.push(h); else blocs.push({ cite, l: [h] });
            });
            return blocs.map(b => b.cite ? `<blockquote>${b.l.join('\n')}</blockquote>` : b.l.join('\n')).join('');
        }).join('');
    }

    // ----- cadre -----
    function dessinerCadre() {
        if (!etat.ouvert && !etat.admin) {
            racine.innerHTML = '<p class="match-hint">Le forum n’est pas encore ouvert. Reviens bientôt !</p>';
            return false;
        }
        racine.innerHTML = '<div class="fo"><div class="fo-salons" role="navigation" aria-label="Salons"></div><section class="fo-zone" aria-live="off"></section></div>';
        dessinerSalons();
        ajuster();
        setTimeout(ajuster, 400);
        if (document.fonts) document.fonts.ready.then(ajuster);
        return true;
    }
    // Categories comme sur Discord : une categorie repliee ne montre que les salons
    // qui ont de nouveaux messages (et celui ou l'on est).
    const CLE_REPLIS = 'twm.forum.replies.' + uid;
    let replies = new Set();
    try { replies = new Set(JSON.parse(localStorage.getItem(CLE_REPLIS) || '[]')); } catch (e) { /* rien de garde */ }
    const CHEVRON = svg('M6 9l6 6 6-6');
    function dessinerSalons() {
        const ici = vue.type === 'sujet' && donnees ? donnees.salon : vue.id;
        const drap = s => s.drapeau ? `<i class="fo-drap" style="background-image:url(https://flagcdn.com/w160/${esc(s.drapeau)}.png)"></i>` : '';
        const bouton = s => `<button type="button" data-aller="salon/${s.id}" class="g-${s.genre}${s.drapeau ? ' avec-drap' : ''}"${s.id === ici ? ' aria-current="true"' : ''}>${drap(s)}<b class="fo-ic">${ICONE[s.genre]}</b><span>${esc(s.nom)}</span>${s.nouveau ? '<i class="fo-neuf" role="img" aria-label="Nouveaux messages"></i>' : ''}</button>`;
        let html = etat.salons.some(s => s.nouveau) ? '<button type="button" class="fo-toutlu" id="fo-toutlu">✓ Tout marquer comme vu</button>' : '', cat = null;
        // « Nouveau message » a la fin des messages prives (la categorie existe meme sans conversation)
        const liste = [...etat.salons];
        if (!etat.refus) {
            let i = -1;
            liste.forEach((s, k) => { if (s.genre === 'groupe' || s.genre === 'mp') i = k; });
            liste.splice(i + 1, 0, { id: '', genre: 'nouveau', nom: 'Nouveau message', categorie: 'Messages privés' });
        }
        liste.forEach(s => {
            if (s.genre === 'nouveau') {
                if (s.categorie !== cat) { cat = s.categorie; html += `<button type="button" class="fo-cat" data-cat="${esc(cat)}" aria-expanded="${!replies.has(cat)}">${CHEVRON}<span>${esc(cat)}</span></button>`; }
                if (!replies.has(cat)) html += `<button type="button" class="fo-plus" data-aller="nouveau/"${vue.type === 'nouveau' ? ' aria-current="true"' : ''}>${ICONE.nouveau}<span>Nouveau message</span></button>`;
                return;
            }
            if (s.categorie !== cat) {
                cat = s.categorie;
                if (cat) html += `<button type="button" class="fo-cat" data-cat="${esc(cat)}" aria-expanded="${!replies.has(cat)}">${CHEVRON}<span>${esc(cat)}</span></button>`;
            }
            if (!cat || !replies.has(cat) || s.nouveau || s.id === ici) html += bouton(s);
        });
        if (etat.discord && etat.discord.possible) html += `<button type="button" class="fo-regler" data-aller="compte/"${vue.type === 'compte' ? ' aria-current="true"' : ''}>${ICONE.compte}<span>${etat.discord.relie ? 'Alertes Discord activées' : 'Alertes de MP sur Discord'}</span></button>`;
        html += etat.admin ? `<button type="button" class="fo-regler" data-aller="reglages/"${vue.type === 'reglages' ? ' aria-current="true"' : ''}>${ICONE.reglages}<span>Réglages du forum</span></button>` : '';
        const boite = $('.fo-salons');
        if (boite.dataset.v !== html) { const haut = boite.scrollTop; boite.dataset.v = html; boite.innerHTML = html; boite.scrollTop = haut; }
    }
    // Le forum prend toute la hauteur de l'ecran, sous le titre de la page.
    function ajuster() {
        const fo = $('.fo');
        if (!fo) return;
        const barre = document.querySelector('.rf-onglets'), bas = barre && getComputedStyle(barre).display !== 'none' ? barre.offsetHeight : 0;
        fo.style.setProperty('--fo-h', Math.max(380, innerHeight - (fo.getBoundingClientRect().top + scrollY) - bas - 16) + 'px');
    }
    addEventListener('resize', ajuster);
    const salon = id => etat.salons.find(s => s.id === id);

    async function ouvrir() {
        const n = ++tour;
        clearTimeout(minuteur);
        let [type, id = ''] = location.hash.slice(1).split('/');
        const dedans = !!type;
        if (!type && etat.salons.length && matchMedia('(max-width:820px)').matches) { // telephone : d'abord la liste, sans rien marquer comme lu
            vue = { type: '', id: '' };
            $('.fo').classList.remove('dans');
            $('.fo-zone').innerHTML = '';
            dessinerSalons();
            return programmer(n);
        }
        if (type === 'mp' && /^\d+$/.test(id)) { // lien « Envoyer un message » depuis la fiche d'un coach
            try { const d = await api('forum/mp', { method: 'POST', corps: { userId: Number(id) } }); etat = Object.assign(etat, await api('forum')); history.replaceState(null, '', '#salon/' + d.conversation); return ouvrir(); } catch (e) { type = ''; }
        }
        if (!['salon', 'sujet', 'reglages', 'nouveau', 'compte'].includes(type) || (type === 'reglages' && !etat.admin) || (type === 'salon' && !salon(id))) {
            [type, id] = etat.salons.length ? ['salon', etat.salons[0].id] : ['reglages', ''];
        }
        vue = { type, id };
        donnees = null; messages = []; reponse = null;
        $('.fo').classList.toggle('dans', dedans || type === 'reglages' && !etat.salons.length);
        dessinerSalons();
        const zone = $('.fo-zone');
        zone.innerHTML = '<p class="fo-vide">Chargement...</p>';
        try {
            if (type === 'reglages') await reglages(n);
            else if (type === 'nouveau') nouveauMp();
            else if (type === 'compte') compteDiscord(id);
            else if (type === 'salon' && salon(id).genre === 'forum') await listeSujets(n);
            else await filMessages(n);
        } catch (e) {
            if (n === tour) zone.innerHTML = `<p class="fo-vide fo-err" role="alert">${esc(e.message)}</p>`;
        }
        if (n === tour && !['reglages', 'nouveau', 'compte'].includes(type)) programmer(n);
    }
    function programmer(n) {
        clearTimeout(minuteur);
        minuteur = setTimeout(async () => {
            if (n !== tour) return;
            if (!document.hidden) {
                try {
                    if (vue.type === 'salon' && salon(vue.id).genre === 'forum') await listeSujets(n, true); else if (vue.type === 'salon' || vue.type === 'sujet') await filMessages(n, true);
                    const e = await api('forum');
                    if (n === tour) { etat.salons = e.salons; etat.refus = e.refus; dessinerSalons(); }
                } catch (e) { /* prochaine tentative dans 5 s */ }
            }
            if (n === tour) programmer(n);
        }, 5000);
    }
    // une piece jointe : image, video lisible sur place, GIF qui tourne en boucle, sinon un lien
    function piece(p) {
        const u = esc(p.url);
        if (p.gif) return `<video src="${u}" autoplay loop muted playsinline preload="auto" aria-label="GIF"></video>`;
        if (p.video) return `<video src="${u}" controls playsinline preload="metadata" aria-label="${esc(p.nom)}"></video>`;
        return `<a href="${u}" target="_blank" rel="noopener">${p.image ? `<img src="${u}" alt="${esc(p.nom)}" loading="lazy">` : esc(p.nom)}</a>`;
    }
    const retour = (texte, vers) => `<button type="button" class="fo-lien${vers ? '' : ' fo-retour'}" data-aller="${vers || ''}">← ${esc(texte)}</button>`;

    // ----- salon « forum » : la liste des sujets -----
    async function listeSujets(n, suite) {
        const d = await api('forum/sujets/' + vue.id);
        if (n !== tour) return;
        const html = d.sujets.map(s => `<button type="button" class="fo-sujet" data-aller="sujet/${s.id}"><b>${s.nouveau ? '<i class="fo-neuf" role="img" aria-label="Nouveau"></i>' : ''}${esc(s.titre)}</b><small>${s.reponses} réponse${s.reponses > 1 ? 's' : ''}</small>
            <small>${[s.epingle && 'Épinglé', s.verrouille && 'Fermé', s.auteur && 'par ' + esc(s.auteur)].filter(Boolean).join(' · ')}</small><small>${jour(s.date)}, ${heure(s.date)}</small></button>`).join('') || '<p class="fo-vide">Aucun sujet pour le moment. Lance le premier !</p>';
        if (!suite) {
            $('.fo-zone').innerHTML = `<div class="fo-tete">${retour('Salons')}<h2>${esc(salon(vue.id).nom)}</h2>${etat.refus ? '' : '<button type="button" class="cta cta-primary" id="fo-creer">Nouveau sujet</button>'}</div>
                <form class="fo-nouveau" hidden><label>Titre<input id="fo-titre" maxlength="100" required></label><label>Message<textarea id="fo-premier" rows="4" maxlength="${etat.max}" required></textarea></label>
                <p class="fo-err" role="alert" hidden></p><div><button class="cta cta-primary">Publier</button></div></form>
                ${etat.refus ? `<p class="fo-vide">${esc(etat.refus)}</p>` : ''}<div id="fo-liste"></div>`;
        }
        const liste = $('#fo-liste');
        if (liste && liste.dataset.v !== html) { liste.dataset.v = html; liste.innerHTML = html; }
    }

    // ----- une conversation -----
    function htmlMessages() {
        let h = '', avant = null;
        messages.forEach(m => {
            if (!avant || jour(avant.date) !== jour(m.date)) { h += `<div class="fo-jour">${jour(m.date)}</div>`; avant = null; }
            const debut = !avant || avant.auteur !== m.auteur || avant.avatar !== m.avatar || m.date - avant.date > 3e5 || m.reponse;
            h += `<div class="fo-msg${debut ? ' debut' : ''}${m.coach && String(m.coach) === uid ? ' moi' : ''}" data-id="${m.id}">` +
                (debut ? `<img src="${esc(m.avatar)}" alt="" loading="lazy">` : '') + '<div>' +
                (debut ? `<div class="fo-qui">${m.coach ? `<a class="fo-coach" href="coach.html?id=${m.coach}">${esc(m.auteur)}</a>` : `<b>${esc(m.auteur)}</b><em class="fo-discord">Discord</em>`}<small>${heure(m.date)}</small></div>` : '') +
                (m.reponse ? `<button type="button" class="fo-cite"${m.reponse.id ? ` data-voir="${m.reponse.id}"` : ''}>${m.reponse.auteur ? `<b>${esc(m.reponse.auteur)}</b> ` : ''}${esc(m.reponse.texte)}</button>` : '') +
                (m.texte ? `<div class="fo-txt">${formater(m.texte)}${m.modifie ? ' <span class="fo-mod">(modifié)</span>' : ''}</div>` : '') +
                (m.pieces.length ? `<div class="fo-pj">${m.pieces.map(piece).join('')}</div>` : '') +
                (m.reactions.length ? `<div class="fo-reacs">${m.reactions.map(r => `<button type="button" class="fo-reac${r.moi ? ' moi' : ''}" data-reac="${esc(r.e)}" title="${esc(r.qui)}" aria-pressed="${r.moi}"${etat.refus ? ' disabled' : ''}>${r.img ? `<img src="${esc(r.img)}" alt="${esc(r.e.split(':')[0])}">` : esc(r.e)}<span>${r.n}</span></button>`).join('')}${etat.refus ? '' : '<button type="button" class="fo-reac fo-reac-plus" data-choisir aria-label="Ajouter une réaction">+</button>'}</div>` : '') +
                '</div><div class="fo-act">' + (etat.refus ? '' : '<button type="button" data-choisir>Réagir</button>') + (etat.refus || donnees.verrouille ? '' : '<button type="button" data-repondre>Répondre</button>') + (m.supprimable ? '<button type="button" data-supprimer>Supprimer</button>' : '') +
                (etat.admin && m.coach && String(m.coach) !== uid ? '<button type="button" data-bloquer>Bloquer</button>' : '') + '</div></div>';
            avant = m;
        });
        return h || '<p class="fo-vide">Aucun message pour le moment. Écris le premier !</p>';
    }
    function afficher(bas) {
        const fil = $('.fo-fil');
        if (!fil) return;
        const html = (donnees.encore ? '<p style="text-align:center;margin:0 0 10px"><button type="button" class="fo-lien" id="fo-avant">Voir les messages précédents</button></p>' : '') + htmlMessages();
        if (fil.dataset.v === html) return;
        const colle = bas || fil.scrollHeight - fil.scrollTop - fil.clientHeight < 80;
        fil.dataset.v = html;
        // les videos deja affichees sont gardees telles quelles : une lecture en cours ne repart pas de zero
        const lecteurs = new Map([...fil.querySelectorAll('.fo-pj video')].map(v => [v.getAttribute('src'), v]));
        fil.innerHTML = html;
        fil.querySelectorAll('.fo-pj video').forEach(v => { const l = lecteurs.get(v.getAttribute('src')); if (l) { v.replaceWith(l); lecteurs.delete(v.getAttribute('src')); } });
        if (colle) {
            const descendre = () => { fil.scrollTop = fil.scrollHeight; };
            descendre();
            fil.querySelectorAll('.fo-pj :is(img,video)').forEach(i => i.addEventListener(i.tagName === 'VIDEO' ? 'loadedmetadata' : 'load', () => { if (fil.scrollHeight - fil.scrollTop - fil.clientHeight < 400) descendre(); }, { once: true }));
        }
    }
    async function filMessages(n, suite, frais) {
        const d = await api('forum/messages/' + vue.id + (frais ? '?frais=1' : ''));
        if (n !== tour) return;
        // on garde les messages plus anciens deja affiches, la fin est remplacee
        const premier = d.messages[0], anciens = premier ? messages.filter(m => BigInt(m.id) < BigInt(premier.id)) : [];
        const encore = anciens.length && donnees ? donnees.encore : d.encore;
        donnees = Object.assign(d, { encore });
        messages = [...anciens, ...d.messages];
        if (!suite) {
            const ferme = etat.refus || (d.verrouille && 'Ce sujet est fermé.');
            const aussi = d.local === 'mp' ? `Message privé : seul ${esc(d.titre)} peut le lire.` : d.local === 'groupe' ? 'Visible seulement par les coachs de cette équipe nationale, pas sur Discord.' : 'Ton message sera aussi publié sur le Discord du jeu.';
            const membres = d.membres ? `<p class="fo-membres">${d.membres.length} coach${d.membres.length > 1 ? 's' : ''} : ${d.membres.map(esc).join(', ')}</p>` : '';
            const sa = vue.type === 'salon' ? salon(vue.id) : null;
            const bandeau = sa && sa.drapeau ? ` fo-bandeau c-${esc(sa.circuit || 'atp')}"><i class="fo-tdrap" style="background-image:url(https://flagcdn.com/w640/${esc(sa.drapeau)}.png)"></i` : sa && sa.genre === 'mp' ? ' fo-bandeau c-mp"' : '"';
            $('.fo-zone').innerHTML = `<div class="fo-tete${bandeau}>${vue.type === 'sujet' ? retour(salon(d.salon) ? salon(d.salon).nom : 'Sujets', 'salon/' + d.salon) : retour('Salons')}<h2>${esc(d.titre)}</h2></div>${membres}<div class="fo-fil" tabindex="0" role="log" aria-label="Messages"></div>` +
                (ferme ? `<div class="fo-ecrire"><p>${esc(ferme)}</p></div>` : `<form class="fo-ecrire"><div class="fo-rep" hidden><span></span><button type="button" class="fo-lien" id="fo-annuler">Annuler</button></div>
                <div class="ligne"><textarea rows="1" maxlength="${etat.max}" placeholder="Écrire un message" aria-label="Ton message" required></textarea><button class="cta cta-primary fo-envoyer" aria-label="Envoyer" title="Envoyer"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13M13 6l6 6-6 6"/></svg></button></div><p class="fo-aussi">${aussi}</p><p class="fo-err" role="alert" hidden></p></form>`);
            dessinerSalons();
        }
        afficher(!suite || frais);
    }
    function repondre(m) {
        reponse = m;
        const b = $('.fo-rep');
        if (!b) return;
        b.hidden = !m;
        if (m) { $('span', b).textContent = `Réponse à ${m.auteur} : ${m.texte || 'image'}`; $('.fo-ecrire textarea').focus(); }
    }

    // ----- nouveau message prive -----
    function nouveauMp() {
        $('.fo-zone').innerHTML = `<div class="fo-tete">${retour('Salons')}<h2>Nouveau message</h2></div><div class="fo-reglages">
            <label class="fo-cherche">À qui veux-tu écrire ?<input id="fo-qui" placeholder="Pseudo du coach" autocomplete="off" maxlength="40"></label>
            <div id="fo-trouves" class="fo-trouves"></div><p class="fo-err" role="alert" hidden></p></div>`;
        $('#fo-qui').focus();
    }
    let recherche = 0;
    async function chercherCoach(texte) {
        const n = ++recherche, boite = $('#fo-trouves');
        if (texte.trim().length < 2) { boite.innerHTML = ''; return; }
        try {
            const d = await api('forum/coachs?q=' + encodeURIComponent(texte.trim()));
            if (n !== recherche || !$('#fo-trouves')) return;
            boite.innerHTML = d.coachs.map(c => `<button type="button" data-mp="${c.id}">${ICONE.mp}<span>${esc(c.pseudo)}</span></button>`).join('') || '<p class="fo-vide">Aucun coach trouvé.</p>';
        } catch (e) { boite.innerHTML = `<p class="fo-err">${esc(e.message)}</p>`; }
    }
    // ----- alertes Discord -----
    function compteDiscord(retourOauth) {
        const r = etat.discord || {};
        const message = retourOauth === 'ok' ? '<p class="fo-bien">C’est fait : ton compte Discord est relié.</p>' : retourOauth === 'refus' ? '<p class="fo-alerte">La liaison n’a pas abouti. Réessaie.</p>' : '';
        $('.fo-zone').innerHTML = `<div class="fo-tete">${retour('Salons')}<h2>Alertes Discord</h2></div><div class="fo-reglages">${message}
            <p>Quand un coach t’envoie un message privé ici, le robot du forum peut te prévenir par un message privé sur Discord.</p>
            ${r.relie ? `<p>Compte relié : <b>${esc(r.relie)}</b>.</p><p><button type="button" class="cta" id="fo-delier">Ne plus être prévenu</button></p>`
                : '<p>Il suffit de relier ton compte Discord une fois. Le site ne voit que ton nom Discord, rien d’autre.</p><p><a class="cta cta-primary" style="color:#0a1628" href="/api/forum/discord/relier">Relier mon compte Discord</a></p>'}
            <p><small>Pour recevoir l’alerte, il faut être sur le serveur Discord du jeu et accepter les messages privés de ses membres.</small></p></div>`;
    }
    // ----- reactions -----
    function palette(ligne) {
        racine.querySelectorAll('.fo-palette').forEach(p => p.remove());
        if (!ligne) return;
        const p = document.createElement('div');
        p.className = 'fo-palette';
        p.setAttribute('role', 'menu');
        p.innerHTML = PALETTE.map(e => `<button type="button" data-reac="${e}" role="menuitem">${e}</button>`).join('');
        ligne.appendChild(p);
        p.querySelector('button').focus();
    }
    async function reagir(m, emoji) {
        palette(null);
        try {
            const d = await api('forum/reactions/' + m.id, { method: 'POST', corps: { emoji } });
            m.reactions = d.reactions;
            afficher();
        } catch (err) { alert(err.message); }
    }

    // ----- reglages (admin) -----
    async function reglages(n) {
        const d = await api('admin/forum');
        if (n !== tour) return;
        const etapes = `<ol><li>Ouvre <a href="https://discord.com/developers/applications" target="_blank" rel="noopener">le site développeur de Discord</a> et clique sur « New Application ». Donne-lui un nom, par exemple « Forum TWM ».</li>
            <li>Dans le menu « Bot », active « Message Content Intent » et enregistre.</li><li>Toujours dans « Bot », clique sur « Reset Token » et copie la clé. Ne la donne à personne.</li>
            <li>Dans Railway, ouvre le service du site, onglet « Variables », et ajoute <code>DISCORD_BOT_TOKEN</code> avec cette clé.</li><li>Quand le site a redémarré, reviens ici : un bouton te permettra d’inviter le bot.</li></ol>`;
        let h;
        if (!d.jeton) h = `<p>Le forum n’est pas encore relié à Discord. Il faut créer un bot, une seule fois :</p>${etapes}`;
        else if (d.refuse) h = `<p class="fo-alerte">Discord refuse la clé du bot. Refais « Reset Token » et remplace <code>DISCORD_BOT_TOKEN</code> dans Railway.</p>${etapes}`;
        else {
            h = d.contenu ? '' : '<p class="fo-alerte">Le bot ne peut pas lire le texte des messages. Sur le site développeur de Discord, menu « Bot », active « Message Content Intent ».</p>';
            if (!d.serveurs.length) h += `<p>La clé fonctionne. Il reste à inviter le bot sur ton serveur, puis à revenir ici.</p><p><a class="cta cta-primary" style="color:#0a1628" href="${esc(d.invitation)}" target="_blank" rel="noopener">Inviter le bot</a></p>`;
            else {
                let groupe = null;
                h += `<p>Coche les salons à afficher dans le jeu. Tous les coachs connectés pourront les lire.</p><form id="fo-choix">` + d.salons.map(s => {
                    const t = s.groupe !== groupe ? `<h3>${esc(groupe = s.groupe) || 'Sans catégorie'}</h3>` : '';
                    return `${t}<label><input type="checkbox" value="${s.id}"${s.actif ? ' checked' : ''}><span>${esc(s.nom)} <small>${s.genre === 'forum' ? 'forum à sujets' : ''}${s.prive ? ' · salon privé sur Discord' : ''}</small></span></label>`;
                }).join('') + `<p class="fo-err" role="alert" hidden></p><p style="margin-top:14px"><button class="cta cta-primary">Enregistrer</button></p></form>
                    <p><small>Serveur : ${esc(d.serveurs.join(', '))}. Le bot manque de droits ? <a href="${esc(d.invitation)}" target="_blank" rel="noopener">Réinvite-le</a>.</small></p>`;
            }
        }
        if (d.bloques.length) h += '<h3>Coachs bloqués</h3>' + d.bloques.map(b => `<p>${esc(b.pseudo)} <button type="button" class="fo-lien" data-debloquer="${b.id}">Débloquer</button></p>`).join('');
        $('.fo-zone').innerHTML = `<div class="fo-tete">${etat.salons.length ? retour('Salons') : ''}<h2>Réglages du forum</h2></div><div class="fo-reglages">${h}</div>`;
    }

    // ----- actions -----
    const aller = h => { if (location.hash.slice(1) === h) ouvrir(); else location.hash = h; };
    function erreur(form, e) { const p = $('.fo-err', form); p.textContent = e ? e.message : ''; p.hidden = !e; }
    const occuper = (form, oui) => { const b = form.querySelector('button.cta'); if (b) b.disabled = oui; };

    racine.addEventListener('click', async e => {
        const b = e.target.closest('button'), ligne = e.target.closest('.fo-msg');
        if (!e.target.closest('.fo-palette, [data-choisir]')) palette(null);
        if (!b) {
            if (ligne && !e.target.closest('a')) { const c = ligne.classList.contains('choisi'); racine.querySelectorAll('.choisi').forEach(x => x.classList.remove('choisi')); ligne.classList.toggle('choisi', !c); }
            return;
        }
        const m = ligne && messages.find(x => x.id === ligne.dataset.id);
        if (b.dataset.aller !== undefined) {
            if (b.dataset.aller) return aller(b.dataset.aller);
            history.pushState(null, '', location.pathname); // telephone : retour a la liste des salons
            ouvrir();
        } else if (b.dataset.cat !== undefined) {
            const c = b.dataset.cat;
            if (replies.has(c)) replies.delete(c); else replies.add(c);
            try { localStorage.setItem(CLE_REPLIS, JSON.stringify([...replies])); } catch (err) { /* sans memoire, ca marche quand meme */ }
            dessinerSalons();
        } else if (b.id === 'fo-toutlu') {
            b.disabled = true;
            try {
                await api('forum/tout-lu', { method: 'POST' });
                etat.salons.forEach(s => { s.nouveau = false; });
                racine.querySelectorAll('#fo-liste .fo-neuf').forEach(x => x.remove());
                dessinerSalons();
            } catch (err) { b.disabled = false; alert(err.message); }
        } else if (b.hasAttribute('data-choisir')) {
            const deja = ligne && ligne.querySelector('.fo-palette');
            palette(deja ? null : ligne);
        } else if (b.dataset.reac && m) reagir(m, b.dataset.reac);
        else if (b.dataset.mp) {
            b.disabled = true;
            try {
                const d = await api('forum/mp', { method: 'POST', corps: { userId: Number(b.dataset.mp) } });
                etat = Object.assign(etat, await api('forum'));
                aller('salon/' + d.conversation);
            } catch (err) { b.disabled = false; alert(err.message); }
        } else if (b.id === 'fo-delier') {
            try { await api('forum/discord/delier', { method: 'POST' }); etat = Object.assign(etat, await api('forum')); aller('compte/'); } catch (err) { alert(err.message); }
        } else if (b.classList.contains('spoil')) b.classList.add('vu');
        else if (b.id === 'fo-creer') { const f = $('.fo-nouveau'); f.hidden = !f.hidden; if (!f.hidden) $('#fo-titre').focus(); }
        else if (b.id === 'fo-annuler') repondre(null);
        else if (b.hasAttribute('data-repondre')) repondre(m);
        else if (b.dataset.voir) {
            const c = $(`.fo-msg[data-id="${b.dataset.voir}"]`);
            if (c) { c.scrollIntoView({ block: 'center' }); c.classList.add('vise'); setTimeout(() => c.classList.remove('vise'), 1600); }
        } else if (b.id === 'fo-avant') {
            b.disabled = true;
            const n = tour, fil = $('.fo-fil'), h = fil.scrollHeight;
            try {
                const d = await api('forum/messages/' + vue.id + '?avant=' + messages[0].id);
                if (n !== tour) return;
                const connus = new Set(messages.map(x => x.id));
                messages = [...d.messages.filter(x => !connus.has(x.id)), ...messages];
                donnees.encore = d.encore;
                afficher();
                fil.scrollTop = fil.scrollHeight - h;
            } catch (err) { b.disabled = false; b.textContent = err.message; }
        } else if (b.hasAttribute('data-supprimer')) {
            if (!confirm(donnees.local ? 'Supprimer ce message ?' : 'Supprimer ce message du forum et de Discord ?')) return;
            try { await api('forum/messages/' + m.id, { method: 'DELETE' }); messages = messages.filter(x => x.id !== m.id); afficher(); } catch (err) { alert(err.message); }
        } else if (b.hasAttribute('data-bloquer')) {
            if (!confirm(`Empêcher ${m.auteur} d’écrire sur le forum depuis le jeu ?`)) return;
            try { await api('admin/forum/bloquer', { method: 'POST', corps: { userId: m.coach, bloquer: true } }); alert(`${m.auteur} ne peut plus écrire. Tu peux annuler dans les réglages du forum.`); } catch (err) { alert(err.message); }
        } else if (b.dataset.debloquer) {
            try { await api('admin/forum/bloquer', { method: 'POST', corps: { userId: Number(b.dataset.debloquer), bloquer: false } }); ouvrir(); } catch (err) { alert(err.message); }
        }
    });
    racine.addEventListener('submit', async e => {
        e.preventDefault();
        const f = e.target;
        erreur(f, null);
        occuper(f, true);
        try {
            if (f.id === 'fo-choix') {
                await api('admin/forum', { method: 'POST', corps: { salons: [...f.querySelectorAll('input:checked')].map(i => i.value) } });
                etat = await api('forum');
                aller(etat.salons.length ? 'salon/' + etat.salons[0].id : 'reglages/');
            } else if (f.classList.contains('fo-nouveau')) {
                const d = await api('forum/sujets/' + vue.id, { method: 'POST', corps: { titre: $('#fo-titre').value, texte: $('#fo-premier').value } });
                aller('sujet/' + d.conversation);
            } else {
                const zone = $('textarea', f), n = tour;
                await api('forum/messages/' + vue.id, { method: 'POST', corps: { texte: zone.value, reponse: reponse ? reponse.id : undefined } });
                if (n !== tour) return;
                zone.value = ''; zone.style.height = '';
                repondre(null);
                await filMessages(n, true);
                $('.fo-fil').scrollTop = 1e9;
                zone.focus();
            }
        } catch (err) { erreur(f, err); } finally { occuper(f, false); }
    });
    racine.addEventListener('input', e => { if (e.target.id === 'fo-qui') chercherCoach(e.target.value); });
    racine.addEventListener('keydown', e => { if (e.key === 'Escape' && racine.querySelector('.fo-palette')) palette(null); });
    racine.addEventListener('input', e => { if (e.target.matches('.fo-ecrire textarea')) { e.target.style.height = 'auto'; e.target.style.height = e.target.scrollHeight + 4 + 'px'; } });
    // ordinateur : Entree envoie, Maj+Entree va a la ligne
    racine.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.matches('.fo-ecrire textarea') && matchMedia('(hover:hover)').matches) { e.preventDefault(); if (!$('.fo-ecrire .cta').disabled) e.target.form.requestSubmit(); }
    });
    window.addEventListener('hashchange', ouvrir);

    api('forum').then(d => { etat = d; if (dessinerCadre()) ouvrir(); }).catch(e => { racine.innerHTML = `<p class="match-hint" role="alert">${esc(e.message)}</p>`; });
})();
