/*
 * Cloche de notifications (2026-11-24, comme sur l'appli mobile), a cote du nom du
 * jeu dans l'en-tete de toutes les pages connectees.
 * Inclure via <script src="cloche.js"></script> JUSTE APRES retour.js (elle se place
 * dans le bloc .dashboard-brand que retour.js cree autour du logo).
 *
 * Donnees : GET /api/notifications (calculees par le serveur). Le chiffre rouge
 * compte les notifications pas encore vues + celles qui restent tant que l'action
 * n'est pas faite (persistante : XP a placer, points de disposition). Les autres
 * (tirage, pronos) sont marquees vues a la fermeture du panneau (memorise dans ce
 * navigateur) : elles restent dans la liste, grisees, tant qu'elles sont d'actualite.
 */
(function () {
    var userId = null;
    try { userId = localStorage.getItem('currentUserId'); } catch (e) { userId = null; }
    if (!userId) return;

    var CLE_VUES = 'twm.notifications.vues.' + userId;
    // Notifications retirees par le coach via leur case a cocher (2026-11-24) : plus
    // affichees du tout. Jamais possible pour une notification persistante (XP).
    var CLE_RETIREES = 'twm.notifications.retirees.' + userId;
    var toutes = [];
    var notifications = [];
    var bouton, compteur, panneau;

    function lireVues() {
        try { return JSON.parse(localStorage.getItem(CLE_VUES) || '[]'); } catch (e) { return []; }
    }
    function ecrireVues(ids) {
        try { localStorage.setItem(CLE_VUES, JSON.stringify(ids.slice(-300))); } catch (e) { /* stockage indisponible */ }
    }
    function lireRetirees() {
        try { return JSON.parse(localStorage.getItem(CLE_RETIREES) || '[]'); } catch (e) { return []; }
    }
    function retirer(id) {
        var ids = lireRetirees().filter(function (x) { return x !== id; });
        ids.push(id);
        try { localStorage.setItem(CLE_RETIREES, JSON.stringify(ids.slice(-300))); } catch (e) { /* stockage indisponible */ }
        // pour tout le compte (autres navigateurs, appli) : id du site + alias de l'appli
        var n = toutes.filter(function (x) { return x.id === id; })[0];
        var envoi = [id];
        if (n && n.alias) envoi.push(n.alias);
        retireesServeur = retireesServeur.concat(envoi);
        fetch('/api/notifications/retirer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: envoi }) }).catch(function () {});
    }
    // Cochees sur un autre appareil du compte (site ou appli) : liste renvoyee par le serveur
    var retireesServeur = [];
    // Notifications choisies (2026-12-04, pour tout le compte : site, appli, web app)
    var preferences = { tableau: true, pronos: true, xp: true, styles: true, ordre: true, desinscription: true, coupe: true, masters: true };
    var reglagesOuverts = false;
    var CHOIX = [['tableau', 'Tableau tiré'], ['pronos', 'Pronostics ouverts'], ['xp', 'Rappel d\u2019XP'], ['styles', 'Styles de jeu pas choisis'],
        ['ordre', 'Ordre de la semaine pas donné'], ['desinscription', 'Désinscription forcée'], ['coupe', 'Coupe Davis / BJK Cup'], ['masters', 'Qualification aux Masters']];
    function htmlReglages() {
        var lien = '<button type="button" class="cloche-reglages-lien" style="display:block;width:100%;margin-top:10px;padding:8px 0 0;border:0;border-top:1px solid rgba(255,255,255,0.12);background:none;color:#D4F000;font-family:inherit;font-size:0.78rem;font-weight:600;text-align:left;cursor:pointer;">' +
            (reglagesOuverts ? '\u25B2 ' : '\u2699 ') + 'Choisir mes notifications</button>';
        if (!reglagesOuverts) return lien;
        return lien + '<div style="display:grid;gap:8px;padding:10px 2px 2px;">' + CHOIX.map(function (c) {
            return '<label style="display:flex;align-items:center;gap:10px;font-size:0.85rem;color:#F5F7FA;cursor:pointer;">' +
                '<input type="checkbox" class="cloche-pref" data-pref="' + c[0] + '"' + (preferences[c[0]] !== false ? ' checked' : '') + ' style="width:18px;height:18px;accent-color:#D4F000;"> ' + c[1] + '</label>';
        }).join('') + '</div>';
    }
    function estRetiree(n, retirees) {
        return retirees.indexOf(n.id) !== -1 || retireesServeur.indexOf(n.id) !== -1 ||
            (n.alias && (retirees.indexOf(n.alias) !== -1 || retireesServeur.indexOf(n.alias) !== -1));
    }
    function filtrer() {
        var retirees = lireRetirees();
        notifications = toutes.filter(function (n) { return n.persistante || !estRetiree(n, retirees); });
    }
    function echapper(t) {
        return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function estNonVue(n, vues) {
        return n.persistante || vues.indexOf(n.id) === -1;
    }

    function majCompteur() {
        var vues = lireVues();
        var nb = notifications.filter(function (n) { return estNonVue(n, vues); }).length;
        compteur.textContent = nb > 9 ? '9+' : String(nb);
        compteur.style.display = nb > 0 ? 'flex' : 'none';
        bouton.setAttribute('aria-label', nb > 0 ? nb + ' notification' + (nb > 1 ? 's' : '') : 'Notifications');
    }

    function rendrePanneau() {
        var vues = lireVues();
        if (notifications.length === 0) {
            panneau.innerHTML = '<div class="cloche-titre">Notifications</div><div class="cloche-vide">Aucune notification pour l\'instant.</div>' + htmlReglages();
            return;
        }
        panneau.innerHTML = '<div class="cloche-titre">Notifications</div>' + notifications.map(function (n) {
            var classes = 'cloche-item cloche-' + n.type + (estNonVue(n, vues) ? '' : ' cloche-vue');
            // Case a cocher "lu / fait" : retire la notification. Pas pour les
            // notifications persistantes (repartition des XP).
            var caseRetrait = n.persistante
                ? '<span class="cloche-case-vide" aria-hidden="true"></span>'
                : '<input type="checkbox" class="cloche-case" data-id="' + echapper(n.id) + '" title="Lu / fait : retirer la notification" aria-label="Retirer la notification">';
            return '<div class="' + classes + '">' + caseRetrait +
                '<a class="cloche-lien" href="' + echapper(n.lien) + '">' +
                '<span class="cloche-texte">' + echapper(n.texte) +
                (n.detail ? '<span class="cloche-detail">' + echapper(n.detail) + '</span>' : '') +
                '</span><span class="cloche-fleche" title="' + echapper(n.lienTexte || '') + '" aria-hidden="true">→</span></a></div>';
        }).join('') + htmlReglages();
    }

    function marquerVues() {
        var vues = lireVues();
        notifications.forEach(function (n) {
            if (!n.persistante && vues.indexOf(n.id) === -1) vues.push(n.id);
        });
        ecrireVues(vues);
        majCompteur();
    }

    function ouvrir() {
        rendrePanneau();
        panneau.classList.add('open');
        bouton.setAttribute('aria-expanded', 'true');
    }
    function fermer() {
        if (!panneau.classList.contains('open')) return;
        panneau.classList.remove('open');
        bouton.setAttribute('aria-expanded', 'false');
        marquerVues();
    }

    function charger() {
        fetch('/api/notifications')
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                if (!d || !d.success) return;
                toutes = d.notifications || [];
                retireesServeur = d.retirees || [];
                if (d.preferences) preferences = d.preferences;
                filtrer();
                majCompteur();
                if (panneau.classList.contains('open')) rendrePanneau();
            })
            .catch(function () { /* reseau indisponible : on garde l'affichage */ });
    }

    function init() {
        if (document.querySelector('.cloche-bouton')) return;
        var logo = document.querySelector('.dashboard-header .auth-logo');
        if (!logo || !logo.parentNode) return;

        var ligne = document.createElement('div');
        ligne.className = 'cloche-ligne';
        logo.parentNode.insertBefore(ligne, logo);
        ligne.appendChild(logo);

        var zone = document.createElement('div');
        zone.className = 'cloche-zone';
        zone.style.display = 'flex';
        zone.style.alignItems = 'center';
        zone.style.gap = '8px';
        zone.innerHTML =
            // Loupe de recherche (2026-12-25) : joueurs, coachs, tournois, pays
            '<button type="button" class="cloche-bouton loupe-bouton" aria-label="Rechercher un joueur, un coach, un tournoi">' +
            '<svg viewBox="0 0 24 24" aria-hidden="true" style="fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/></svg></button>' +
            '<button type="button" class="cloche-bouton" aria-haspopup="true" aria-expanded="false" aria-label="Notifications">' +
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22zm7-6V11a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2z"/></svg>' +
            '<span class="cloche-compteur" style="display:none;">0</span></button>' +
            '<div class="cloche-panneau" role="menu"></div>';
        ligne.appendChild(zone);

        bouton = zone.querySelector('.cloche-bouton:not(.loupe-bouton)');
        zone.querySelector('.loupe-bouton').addEventListener('click', function (e) { e.stopPropagation(); ouvrirRecherche(); });
        compteur = zone.querySelector('.cloche-compteur');
        panneau = zone.querySelector('.cloche-panneau');

        bouton.addEventListener('click', function (e) {
            e.stopPropagation();
            if (panneau.classList.contains('open')) fermer(); else ouvrir();
        });
        panneau.addEventListener('click', function (e) {
            e.stopPropagation();
            var caseCochee = e.target.closest('.cloche-case');
            if (caseCochee) {
                retirer(caseCochee.getAttribute('data-id'));
                filtrer();
                majCompteur();
                rendrePanneau();
                return;
            }
            if (e.target.closest('.cloche-reglages-lien')) {
                reglagesOuverts = !reglagesOuverts;
                rendrePanneau();
                return;
            }
            if (e.target.closest('.cloche-lien')) marquerVues();
        });
        panneau.addEventListener('change', function (e) {
            var c = e.target.closest('.cloche-pref');
            if (!c) return;
            var cle = c.getAttribute('data-pref');
            preferences[cle] = c.checked;
            var corps = {};
            corps[cle] = c.checked;
            fetch('/api/notifications/preferences', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) })
                .then(function () { charger(); })
                .catch(function () { /* reseau : reessaye au prochain changement */ });
        });
        document.addEventListener('click', fermer);
        document.addEventListener('keydown', function (e) { if (e.key === 'Escape') fermer(); });

        charger();
        setInterval(function () { if (!document.hidden) charger(); }, 120000);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) charger(); });
    }

    /* ---------- Loupe de recherche (2026-12-25) ---------- */
    function echap(t) {
        return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
    }
    function drapeauImg(code) {
        return code && /^[a-z-]+$/.test(code) ? '<img src="https://flagcdn.com/24x18/' + code + '.png" alt="" style="width:20px;height:15px;border-radius:2px;flex:none;">' : '<span style="width:20px;flex:none;"></span>';
    }
    // « Prénom NOM » comme partout sur le site (le nom de famille en majuscules)
    function nomJoueur(n) {
        var t = String(n || '').trim(), i = t.indexOf(' ');
        return i < 0 ? t.toUpperCase() : t.slice(0, i) + ' ' + t.slice(i + 1).toUpperCase();
    }
    var CATEGORIES = { '250': '250', '500': '500', '1000': 'Masters 1000', slam: 'Grand Chelem', finals: 'Masters' };
    function ouvrirRecherche() {
        if (document.querySelector('.recherche-fond')) return;
        var fond = document.createElement('div');
        fond.className = 'recherche-fond';
        fond.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(6,12,24,0.88);display:flex;justify-content:center;align-items:flex-start;padding:8vh 14px 14px;';
        fond.innerHTML =
            '<div role="dialog" aria-label="Recherche" style="width:100%;max-width:620px;background:#0F1D33;border:1px solid rgba(255,255,255,0.14);border-radius:18px;padding:16px;box-shadow:0 20px 60px rgba(0,0,0,0.5);font-family:inherit;color:#F5F7FA;">' +
            '<div style="display:flex;gap:10px;align-items:center;">' +
            '<input type="search" class="recherche-champ" placeholder="Joueur, coach, tournoi, pays…" autocomplete="off" style="flex:1;min-width:0;padding:12px 14px;border-radius:12px;border:1px solid rgba(255,255,255,0.22);background:#0A1628;color:#F5F7FA;font:inherit;font-size:1rem;">' +
            '<button type="button" class="recherche-fermer" aria-label="Fermer" style="border:0;background:none;color:#C4CDD6;font-size:1.6rem;line-height:1;cursor:pointer;padding:4px 8px;">×</button></div>' +
            '<div class="recherche-resultats" style="margin-top:12px;max-height:62vh;overflow-y:auto;"><p style="color:#8B98A5;font-size:0.9rem;margin:8px 4px;">Tape au moins 2 lettres.</p></div></div>';
        document.body.appendChild(fond);
        var champ = fond.querySelector('.recherche-champ');
        var zoneRes = fond.querySelector('.recherche-resultats');
        function fermerRecherche() { fond.remove(); document.removeEventListener('keydown', surTouche); }
        function surTouche(e) { if (e.key === 'Escape') fermerRecherche(); }
        document.addEventListener('keydown', surTouche);
        fond.addEventListener('click', function (e) { if (e.target === fond) fermerRecherche(); });
        fond.querySelector('.recherche-fermer').addEventListener('click', fermerRecherche);
        champ.focus();
        var minuteur = null, numero = 0;
        champ.addEventListener('input', function () {
            clearTimeout(minuteur);
            minuteur = setTimeout(chercher, 220);
        });
        champ.addEventListener('keydown', function (e) {
            if (e.key !== 'Enter') return;
            var premier = zoneRes.querySelector('a');
            if (premier) location.href = premier.getAttribute('href');
        });
        function ligne(href, gauche, titre, sous) {
            return '<a href="' + href + '" style="display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:10px;color:#F5F7FA;text-decoration:none;" onmouseover="this.style.background=\'rgba(255,255,255,0.07)\'" onmouseout="this.style.background=\'none\'">' +
                gauche + '<span style="min-width:0;"><b style="display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + titre + '</b>' +
                (sous ? '<small style="color:#8B98A5;">' + sous + '</small>' : '') + '</span></a>';
        }
        function bloc(titre, html) {
            return html ? '<div style="margin-bottom:10px;"><div style="font-size:0.72rem;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#D4F000;margin:6px 10px;">' + titre + '</div>' + html + '</div>' : '';
        }
        function chercher() {
            var q = champ.value.trim();
            if (q.length < 2) { zoneRes.innerHTML = '<p style="color:#8B98A5;font-size:0.9rem;margin:8px 4px;">Tape au moins 2 lettres.</p>'; return; }
            var n = ++numero;
            fetch('/api/recherche?q=' + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (d) {
                if (n !== numero) return;
                var html = bloc('Joueurs', (d.joueurs || []).map(function (j) {
                    var href = 'adversaire.html?type=' + (j.type === 'reel' ? 'reel' : 'rival') + '&id=' + j.id;
                    var sous = j.circuit + (j.nationalite ? ' · ' + echap(j.nationalite) : '') + (j.coach ? ' · coach ' + echap(j.coach) : ' · bot');
                    return ligne(href, drapeauImg(j.drapeau), echap(nomJoueur(j.nom)), sous);
                }).join('')) +
                bloc('Coachs', (d.coachs || []).map(function (c) {
                    return ligne('coach.html?id=' + c.id, '<span style="width:20px;flex:none;text-align:center;">👤</span>', echap(c.nom), '');
                }).join('')) +
                bloc('Tournois', (d.tournois || []).map(function (t) {
                    var href = t.semaine ? 'tournoi-detail.html?calendrierId=' + encodeURIComponent(t.calendrierId) + '&semaine=' + t.semaine : 'tournois.html';
                    return ligne(href, drapeauImg(t.drapeau), echap(t.nom), t.circuit + ' · ' + (CATEGORIES[t.categorie] || t.categorie) + ' · semaine ' + t.positionSemaine + (t.semaine ? '' : ' · pas encore joué'));
                }).join('')) +
                bloc('Pays', (d.pays || []).map(function (p) {
                    return ligne('pays.html?nation=' + encodeURIComponent(p.nom), drapeauImg(p.drapeau), echap(p.nom), '');
                }).join(''));
                zoneRes.innerHTML = html || '<p style="color:#8B98A5;font-size:0.9rem;margin:8px 4px;">Aucun résultat.</p>';
            }).catch(function () {
                if (n === numero) zoneRes.innerHTML = '<p style="color:#8B98A5;font-size:0.9rem;margin:8px 4px;">Recherche indisponible pour le moment.</p>';
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
