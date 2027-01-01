// Outils partages de Grand Chelem, Face-a-face, Musee (/abcef/) et des maquettes /wxyz/ :
// lecture des resultats, noms, drapeaux, trophees.
(function () {
    const W = window.WXYZ, TOURS = W.TOURS = ['1er tour', '2e tour', '3e tour', '8e de finale', 'Quart', 'Demi', 'Finale'];
    const esc = W.esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
    W.$ = i => document.getElementById(i);
    W.moi = Number(localStorage.getItem('currentUserId')) || 0;
    W.param = k => new URLSearchParams(location.search).get(k);
    // garde le choix dans l'adresse (la page peut etre partagee telle quelle)
    W.adresse = o => { const p = new URLSearchParams(location.search); for (const k in o) p.set(k, o[k]); history.replaceState(null, '', location.pathname + '?' + p); };
    W.nb = n => Number(n).toLocaleString('fr-FR');
    W.pl = (n, mot) => W.nb(n) + ' ' + mot + (n > 1 ? 's' : '');

    W.charger = async function () {
        const d = W.d = await (await fetch(W.source || '/wxyz/f/donnees.json?v=' + W.v)).json();
        W.brut = id => d.joueurs[id] || d.autres[id] || ['|?', ''];
        W.T = id => { const t = d.tournois[id]; return { id, slug: t[0], nom: t[1], circuit: t[2], cat: t[3], surface: t[4], sem: t[5], saison: t[6], s: t[7] ?? t[5] }; };
        d.matchs.forEach((m, i) => { m.i = i; });
        d.par = {}; // matchs par joueur, toutes saisons (sauf la saison 0)
        d.matchs.forEach(m => { if (d.tournois[m[0]][6]) [m[2], m[3]].forEach(p => (d.par[p] ??= []).push(m)); });
        for (const p in d.par) d.par[p].sort((a, b) => W.T(a[0]).s - W.T(b[0]).s || a[1] - b[1]);
        d.coachs = {};
        for (const id in d.joueurs) { const j = d.joueurs[id]; (d.coachs[j[4]] ??= { id: j[4], nom: j[3], joueurs: [] }).joueurs.push(Number(id)); }
        return d;
    };
    // vu du cote d'un joueur
    W.vu = (m, p) => {
        const a = m[2] === p, g = (m[4] === 1) === a;
        const score = a ? m[5] : m[5].replace(/(\d+)-(\d+)/g, '$2-$1');
        return { m, t: W.T(m[0]), tour: m[1], gagne: g, adv: a ? m[3] : m[2], score, tete: a ? m[6] : m[7], teteAdv: a ? m[7] : m[6], sets: [...score.matchAll(/(\d+)-(\d+)/g)].map(s => [+s[1], +s[2]]) };
    };
    W.matchs = p => (W.d.par[p] || []).map(m => W.vu(m, p));
    W.scoreTexte = s => /^\d/.test(s) ? s.replace('(Abandon)', '').split(',').map(x => `<span style="white-space:nowrap">${esc(x)}</span>`).join(', ') + (/Abandon/.test(s) ? ' (abandon)' : '') : 'Forfait';
    W.nom = id => { const [p, n] = W.brut(id)[0].split('|'); return p ? p + ' ' + n : n; };
    W.nomDeux = id => { const [p, n] = W.brut(id)[0].split('|'); return `<span class="pre">${esc(p)}</span> <span class="fam">${esc(n)}</span>`; };
    W.famille = id => W.brut(id)[0].split('|')[1];
    W.prenom = id => W.brut(id)[0].split('|')[0];
    W.fl = (id, c) => { const k = typeof id === 'string' ? id : W.brut(id)[1]; return k ? `<img class="fl ${c || ''}" src="https://flagcdn.com/w80/${esc(k)}.png" alt="">` : ''; };
    W.drapeau = id => { const k = W.brut(id)[1]; return k ? `url(https://flagcdn.com/w1280/${k}.png)` : 'none'; };
    W.coach = id => id > 0 && W.d.joueurs[id] ? W.d.joueurs[id][3] : '';
    W.photo = id => (id > 0 && W.d.joueurs[id] && W.d.joueurs[id][5]) || '';
    W.portrait = (id, t) => { const f = W.photo(id), [p, n] = W.brut(id)[0].split('|');
        return `<span class="por" style="width:${t}px;height:${t}px;font-size:${Math.round(t * .4)}px">${f ? `<img src="${esc(f)}" alt="" onerror="this.replaceWith('${esc((p[0] || '') + (n[0] || ''))}')">` : esc((p[0] || '') + (n[0] || ''))}</span>`; };
    W.cat = t => t.cat === 'slam' ? 'Grand Chelem' : t.cat === 'finals' ? 'Masters' : t.circuit + ' ' + t.cat;
    W.court = t => t.nom.replace(/\s*\(.*\)/, '');
    W.surf = { dur: 'Dur', terre: 'Terre battue', herbe: 'Herbe', indoor: 'Indoor' };
    W.rang = (id, s) => { const r = W.d.rangs[id]; if (!r) return null; for (let k = s; k >= 0 && k > s - 4; k--) if (r[k]) return r[k]; return null; };
    W.rangActuel = id => W.rang(id, W.d.semaine - 1);
    W.bilan = function (p) {
        const l = W.matchs(p), v = l.filter(x => x.gagne);
        const titres = v.filter(x => x.tour === 6), finales = l.filter(x => x.tour === 6 && !x.gagne);
        const rg = Object.values(W.d.rangs[p] || {});
        const surf = {};
        l.forEach(x => { const s = surf[x.t.surface] ??= { v: 0, d: 0 }; s[x.gagne ? 'v' : 'd']++; });
        return { l, v: v.length, d: l.length - v.length, titres, finales, surf, meilleur: (W.d.meilleurs || {})[p] || (rg.length ? Math.min(...rg) : null), rang: W.rangActuel(p), points: W.d.points.filter(x => x[1] === p).reduce((s, x) => s + x[2], 0) };
    };
    // joueur par defaut : celui du coach connecte, sinon un exemple
    W.defaut = (circuit, repli) => { const c = W.d.coachs[W.moi]; const j = c && c.joueurs.find(i => !circuit || W.d.joueurs[i][2] === circuit); return j || repli; };
    W.options = (filtre, choisi) => Object.keys(W.d.joueurs).map(Number).filter(filtre).sort((a, b) => W.famille(a).localeCompare(W.famille(b), 'fr'))
        .map(i => `<option value="${i}"${i === choisi ? ' selected' : ''}>${esc(W.famille(i))} ${esc(W.prenom(i))}${W.coach(i) ? ' · ' + esc(W.coach(i)) : ''}</option>`).join('');
    W.optionsCoachs = choisi => Object.values(W.d.coachs).sort((a, b) => a.nom.localeCompare(b.nom, 'fr')).map(c => `<option value="${c.id}"${c.id === choisi ? ' selected' : ''}>${esc(c.nom || 'Coach ' + c.id)}</option>`).join('');

    // Trophees dessines : un modele par categorie. argent = finale perdue.
    // Chaque tournoi dont la vraie coupe est connue a son image (tro-<tournoi>-<circuit>.webp :
    // photos libres ou copies modelisees en 3D, voir credits-trophees.txt) ; les autres ont une
    // coupe par categorie (tro-gen-<categorie>.webp). Finale perdue = la meme en gris.
    let n = 0;
    const image = (f, larg, argent) => `<img class="tr vrai${argent ? ' ag' : ''}" loading="lazy" src="/refonte/nouveautes/tro-${f}.webp?v=${W.v}" alt="" style="width:${larg}px">`;
    W.trophee = function (cat, larg, argent) {
        if (typeof cat === 'object') {
            const c = cat.slug + '-' + cat.circuit.toLowerCase(), f = (W.tro || []).find(x => x === c || x === cat.slug);
            if (f) return image(f, larg, argent);
            cat = cat.cat;
        }
        if ((W.tro || []).includes('gen-' + cat)) return image('gen-' + cat, larg, argent);
        const k = 'g' + (++n), o = argent ? ['#f4f8fc', '#aebccb', '#64748a', '#dfe8f0'] : ['#fff3b0', '#e9b93a', '#8c5a0d', '#ffe07a'];
        const g = `<linearGradient id="${k}"><stop offset="0" stop-color="${o[2]}"/><stop offset=".22" stop-color="${o[1]}"/><stop offset=".4" stop-color="${o[0]}"/><stop offset=".58" stop-color="${o[1]}"/><stop offset=".85" stop-color="${o[2]}"/><stop offset="1" stop-color="${o[1]}"/></linearGradient><linearGradient id="${k}n"><stop offset="0" stop-color="#05080d"/><stop offset=".35" stop-color="#3b4654"/><stop offset="1" stop-color="#05080d"/></linearGradient>`;
        const f = `fill="url(#${k})"`, a = `fill="none" stroke="url(#${k})" stroke-linecap="round"`, gr = `fill="none" stroke="${o[2]}" stroke-opacity=".55"`;
        const socle = (x, l, h = 16) => `<path d="M${x} ${160 - h}h${l}l4 ${h}h-${l + 8}z" fill="url(#${k}n)"/><rect x="${x + l / 2 - 13}" y="${160 - h + 5}" width="26" height="6" rx="1" ${f}/>`;
        const formes = {
            slam: `<path d="M30 46C4 40 4 84 42 84M90 46c26-6 26 38-12 38" ${a} stroke-width="6"/><path d="M28 36h64c0 34-8 56-32 62-24-6-32-28-32-62z" ${f}/><path d="M28 36h64v7H28z" fill="${o[3]}"/><path d="M34 58q26 12 52 0M38 72q22 10 44 0" ${gr} stroke-width="2"/><path d="M34 36c2-14 12-20 26-20s24 6 26 20z" ${f}/><circle cx="60" cy="10" r="6.500" ${f}/><path d="M55 97h10l3 24H52z" ${f}/><ellipse cx="60" cy="108" rx="9" ry="4" ${f}/><path d="M42 126q18-10 36 0v6H42z" ${f}/>${socle(36, 48, 28)}`,
            finals: `<path d="M44 128c0-34 6-44 6-62h20c0 18 6 28 6 62z" ${f}/><path d="M50 66h20M48 84h24M46 102h28" ${gr} stroke-width="2"/><circle cx="60" cy="40" r="27" ${f}/><path d="M38 24c14 8 14 24 0 32M82 24c-14 8-14 24 0 32" ${gr} stroke-width="3"/>${socle(36, 48, 30)}`,
            1000: `<path d="M36 26h48c-2 40-10 60-20 68v22h-8V94c-10-8-18-28-20-68z" ${f}/><path d="M33 20h54v8H33z" fill="${o[3]}"/><path d="M42 44h36M45 58h30M50 74h20" ${gr} stroke-width="2"/><path d="M42 124q18-12 36 0v8H42z" ${f}/>${socle(38, 44, 28)}`,
            500: `<path d="M24 48h72c0 26-14 40-36 42-22-2-36-16-36-42z" ${f}/><path d="M22 43h76v7H22z" fill="${o[3]}"/><path d="M32 64q28 14 56 0" ${gr} stroke-width="2"/><path d="M56 89h8l3 28H53z" ${f}/><path d="M42 124q18-12 36 0v10H42z" ${f}/>${socle(38, 44, 26)}`,
            250: `<circle cx="60" cy="86" r="38" ${f}/><circle cx="60" cy="86" r="28" ${gr} stroke-width="2"/><circle cx="60" cy="86" r="18" ${gr} stroke-width="1.500"/><path d="M60 72l4 9 10 1-7.500 7 2 10-8.500-5-8.500 5 2-10-7.500-7 10-1z" fill="${o[2]}" fill-opacity=".6"/>${socle(40, 40, 38)}`
        };
        return `<svg class="tr" viewBox="0 0 120 162" width="${larg}" aria-hidden="true"><defs>${g}</defs>${formes[cat] || formes[250]}</svg>`;
    };
    // Courbe de classement : la 1re place est en haut, echelle adoucie (racine).
    W.courbe = function (id, o = {}) {
        const r = W.d.rangs[id] || {}, L = o.l || 900, H = o.h || 260, g = o.g ?? 46, b = o.b ?? 30, h0 = 16;
        const pts = Object.keys(r).map(Number).sort((a, c) => a - c).map(s => [s, r[s]]);
        if (pts.length < 2) return '<p class="doux">Pas encore assez de semaines au classement.</p>';
        const s0 = pts[0][0], s1 = pts[pts.length - 1][0], f = Math.sqrt, mn = Math.min(...pts.map(p => p[1])), mx = Math.max(...pts.map(p => p[1]), mn + 3);
        const X = s => g + (s - s0) / (s1 - s0) * (L - g - 22), Y = v => h0 + (f(v) - f(mn)) / (f(mx) - f(mn)) * (H - h0 - b);
        const ligne = pts.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join('');
        if (o.nu) return `<svg viewBox="0 0 ${L} ${H}" width="${L}" height="${H}" aria-hidden="true"><path d="${ligne}" fill="none" stroke="${o.c || 'var(--lime)'}" stroke-width="2.500" stroke-linejoin="round"/></svg>`;
        let rep = [mn, 1, 5, 10, 20, 30, 50, 100, 150, 200, 300].filter((v, i, t) => v >= mn && v <= mx && t.indexOf(v) === i).sort((a, c) => a - c);
        rep = rep.reduce((l, v) => !l.length || Y(v) - Y(l[l.length - 1]) > 24 ? [...l, v] : l, []);
        const tit = (o.titres || []).map(x => { const v = W.rang(id, x.t.sem + 1) || W.rang(id, x.t.sem); if (!v || x.t.sem < s0) return ''; const xx = X(Math.min(s1, x.t.sem + (r[x.t.sem + 1] ? 1 : 0))), y = Y(v);
            return `<g><title>${esc(W.court(x.t))}</title><circle cx="${xx}" cy="${y}" r="13" fill="#e9b93a" stroke="#0a1628" stroke-width="3"/><path d="M${xx - 5} ${y - 6}h10c0 6-2 8-4 9v2h3v2h-8v-2h3v-2c-2-1-4-3-4-9z" fill="#0a1628"/></g>`; }).join('');
        const fin = pts[pts.length - 1];
        return `<svg viewBox="0 0 ${L} ${H}" width="100%" role="img" aria-label="Classement de ${esc(W.nom(id))} semaine après semaine"><defs><linearGradient id="cb${id}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#d4f000" stop-opacity=".38"/><stop offset="1" stop-color="#d4f000" stop-opacity="0"/></linearGradient></defs>
${rep.map(v => `<path d="M${g} ${Y(v)}H${L - 22}" stroke="#ffffff1c"/><text x="${g - 9}" y="${Y(v) + 5}" text-anchor="end" fill="#b4c1d0" font-size="15">${v}</text>`).join('')}
${[...new Set([s0, 10, 20, 30, s1])].filter(s => s >= s0 && s <= s1 && (s === s1 || s1 - s > 2)).map(s => `<text x="${X(s)}" y="${H - 6}" text-anchor="middle" fill="#b4c1d0" font-size="15">S${s}</text>`).join('')}
<path class="aire" d="${ligne}L${X(s1)} ${H - b}L${X(s0)} ${H - b}Z" fill="url(#cb${id})"/><path class="trace" pathLength="1" d="${ligne}" fill="none" stroke="var(--lime)" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>${tit}<circle cx="${X(fin[0])}" cy="${Y(fin[1])}" r="7" fill="#fff" stroke="#0a1628" stroke-width="3"/></svg>`;
    };
    document.addEventListener('DOMContentLoaded', () => { const a = document.querySelector('.maq [aria-current]'); if (a) a.parentNode.scrollLeft = a.offsetLeft - innerWidth / 2 + a.offsetWidth / 2; });
    W.erreur = e => { console.error(e); const z = document.querySelector('main'); if (z) z.insertAdjacentHTML('afterbegin', '<p class="attente">Cette page n’a pas pu se charger. Recharge-la dans un instant.</p>'); };
})();
