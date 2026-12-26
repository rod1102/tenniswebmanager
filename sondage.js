/*
 * Sondage de la page d'accueil (2026-12-26) : dessine le sondage en cours
 * (GET /api/sondage, defini dans server.js : SONDAGE_ACCUEIL) dans #sondage-container.
 * Charge sur accueil.html et sur l'accueil /abcef/ (abcef.html) ; l'appli a son propre
 * ecran (src/components/Sondage.tsx). Boutons tant qu'on n'a pas vote, resultats ensuite
 * (et pour tous une fois le sondage termine). Non connecte : rien n'est affiche.
 */
(function () {
    const zone = document.getElementById('sondage-container');
    if (!zone) return;
    const css = document.createElement('style');
    css.textContent =
        '.twm-sondage{background:#122238;border:1px solid rgba(255,255,255,.12);border-left:4px solid #D4F000;border-radius:16px;padding:18px 20px;margin:0 0 24px;color:#F5F7FA}' +
        '.twm-sondage .ts-titre{font-size:.75rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#D4F000;margin:0 0 8px}' +
        '.twm-sondage .ts-question{font-size:1.08rem;font-weight:600;margin:0 0 6px;line-height:1.4}' +
        '.twm-sondage .ts-lien{display:inline-block;color:#D4F000;font-weight:600;text-decoration:underline;margin:0 0 6px;word-break:break-word}' +
        '.twm-sondage .ts-note{font-size:.9rem;color:#B4C1D0;margin:0 0 14px}' +
        '.twm-sondage .ts-boutons{display:flex;flex-direction:column;gap:10px;align-items:stretch;max-width:520px}' +
        '.twm-sondage .ts-btn{font:600 .95rem inherit;font-family:inherit;min-height:44px;padding:10px 18px;border-radius:24px;border:0;cursor:pointer;background:#D4F000;color:#0A1628;text-align:center}' +
        '.twm-sondage .ts-btn.non{background:transparent;color:#F5F7FA;border:2px solid rgba(255,255,255,.35)}' +
        '.twm-sondage .ts-btn:disabled{opacity:.6;cursor:default}' +
        '.twm-sondage .ts-res + .ts-res{margin-top:12px}' +
        '.twm-sondage .ts-ligne{display:flex;justify-content:space-between;gap:12px;font-size:.92rem;color:#C4CDD6;margin-bottom:4px}' +
        '.twm-sondage .ts-ligne>span:first-child{min-width:0}.twm-sondage .ts-ligne>span:last-child,.twm-sondage .ts-ligne>button{flex:none;white-space:nowrap}' +
        '.twm-sondage .ts-qui{background:none;border:0;padding:0;font:inherit;color:#D4F000;text-decoration:underline;cursor:pointer}' +
        '.twm-sondage .ts-noms{margin:6px 0 0;font-size:.85rem;color:#B4C1D0;line-height:1.5}' +
        '.twm-sondage .ts-moi .ts-ligne{color:#F5F7FA;font-weight:700}' +
        '.twm-sondage .ts-barre{height:10px;border-radius:5px;background:rgba(255,255,255,.1);overflow:hidden}' +
        '.twm-sondage .ts-barre i{display:block;height:100%;background:#D4F000;border-radius:5px}' +
        '.twm-sondage .ts-pied{font-size:.85rem;color:#B4C1D0;margin:12px 0 0}' +
        '.twm-sondage .ts-erreur{margin:8px 0 0;color:#FF8A80;font-size:.85rem}.twm-sondage .ts-erreur:empty{display:none}';
    document.head.appendChild(css);

    function echapper(t) {
        return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
    }
    function dateFin(iso) {
        const d = new Date(iso);
        return d.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long' }) +
            ' à ' + d.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' }).replace(':00', 'h').replace(':', 'h');
    }
    function dessiner(s) {
        if (!s || (!s.ouvert && !s.termine)) { zone.innerHTML = ''; return; }
        let corps;
        if (s.resultats) {
            corps = s.options.map(function (o) {
                const n = s.resultats[o.valeur] || 0;
                const pct = s.total ? Math.round(n / s.total * 100) : 0;
                const moi = s.monVote === o.valeur;
                // qui a vote quoi : renvoye par le serveur au seul compte de Rowdy (2026-12-26)
                const noms = s.votants && s.votants[o.valeur];
                const compte = noms ? pct + ' % (<button type="button" class="ts-qui" title="Voir qui a voté">' + n + '</button>)' : pct + ' % (' + n + ')';
                return '<div class="ts-res' + (moi ? ' ts-moi' : '') + '"><div class="ts-ligne"><span>' + echapper(o.libelle) + (moi ? ' · ton vote' : '') +
                    '</span><span>' + compte + '</span></div><div class="ts-barre"><i style="width:' + pct + '%"></i></div>' +
                    (noms ? '<p class="ts-noms" hidden>' + (noms.length ? noms.map(echapper).join(', ') : 'Personne') + '</p>' : '') + '</div>';
            }).join('') + '<p class="ts-pied">' + s.total + ' vote' + (s.total > 1 ? 's' : '') + (s.termine ? ' · sondage terminé' : ' · fin le ' + dateFin(s.fin)) + '</p>';
        } else {
            corps = '<div class="ts-boutons">' + s.options.map(function (o, i) {
                // les deux reponses ont exactement le meme style, pour ne pas influencer le vote
                return '<button type="button" class="ts-btn" data-choix="' + echapper(o.valeur) + '">' + echapper(o.libelle) + '</button>';
            }).join('') + '</div><p class="ts-erreur"></p><p class="ts-pied">Un seul vote par compte · fin le ' + dateFin(s.fin) + '</p>';
        }
        zone.innerHTML = '<div class="twm-sondage"><p class="ts-titre">Sondage</p><p class="ts-question">' + echapper(s.question) + '</p>' +
            (s.lien ? '<a class="ts-lien" href="' + echapper(s.lien) + '" target="_blank" rel="noopener">' + echapper(s.lien.replace(/^https?:\/\//, '')) + '</a>' : '') +
            (s.note ? '<p class="ts-note">' + echapper(s.note) + '</p>' : '') + corps + '</div>';
        zone.querySelectorAll('.ts-qui').forEach(function (b) {
            b.addEventListener('click', function () { const p = b.closest('.ts-res').querySelector('.ts-noms'); p.hidden = !p.hidden; });
        });
        zone.querySelectorAll('.ts-btn').forEach(function (b) {
            b.addEventListener('click', async function () {
                zone.querySelectorAll('.ts-btn').forEach(function (x) { x.disabled = true; });
                const rep = await fetch('/api/sondage/voter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ choix: b.dataset.choix }) }).catch(function () { return null; });
                const d = rep ? await rep.json().catch(function () { return {}; }) : {};
                if (!rep || !rep.ok) {
                    zone.querySelector('.ts-erreur').textContent = d.error || 'Vote impossible.';
                    zone.querySelectorAll('.ts-btn').forEach(function (x) { x.disabled = false; });
                    return;
                }
                dessiner(d);
            });
        });
    }
    fetch('/api/sondage').then(function (r) { return r.ok ? r.json() : null; }).then(dessiner).catch(function () {});
})();
