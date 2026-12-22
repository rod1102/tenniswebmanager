// Personnage 3D fabriqué en code (Tennis Web Manager) : corps, cheveux, tenue et gestes de tennis.
// Utilisé par la page « Tenue et style » de la refonte (/abcef/). Nécessite three.js r128.
// Copie de travail du générateur de la maquette proposition-point-par-point-3d.html, avec en plus :
// couleurs modifiables sans refabriquer (colorerPerso), jupe, short pour une joueuse, motif à pois,
// longueur des cheveux. Variables globales attendues pour l'animation : horloge, pause, vitesse.
  // ---------- Gestes de tennis du personnage à squelette ----------
  // On oriente le buste et les bras du squelette, image par image, vers des directions définies
  // dans le repère du joueur (x = sa gauche, y = le haut, z = devant lui).
  const GESTES = {
    // [instant (0-1), rotation du buste, inclinaison du buste, bras droit, avant-bras droit, bras gauche, avant-bras gauche,
    //  direction de la raquette (du manche vers le tamis), côté vers lequel regarde le cordage]
    garde: [[0, 0, 0.12, [-0.35, -0.75, 0.55], [0.1, -0.15, 1], [0.35, -0.75, 0.55], [-0.2, -0.2, 1], [-0.15, 0.5, 0.85], [1, 0, 0]]],
    coup: [
      [0, 0, 0.12, [-0.35, -0.75, 0.55], [0.1, -0.15, 1], [0.35, -0.75, 0.55], [-0.2, -0.2, 1], [-0.15, 0.5, 0.85], [1, 0, 0]],
      [0.45, -1.05, 0.15, [-0.55, -0.45, -0.7], [-0.35, 0.25, -0.9], [0.2, -0.15, 1], [0.1, 0.1, 1], [-0.35, 0.55, -0.75], [-1, 0, 0.2]],
      [0.62, -0.1, 0.12, [-0.75, -0.35, 0.55], [-0.45, -0.1, 0.9], [0.65, -0.6, 0.4], [0.5, -0.5, 0.4], [-0.9, 0.05, 0.4], [0, 0, 1]],
      [1, 0.95, 0.05, [0.35, 0.45, 0.8], [0.75, 0.55, -0.3], [0.5, -0.75, 0.1], [0.3, -0.4, 0.6], [0.3, 0.35, -0.9], [-1, 0, 0]]
    ],
    revers: [
      [0, 0, 0.12, [-0.35, -0.75, 0.55], [0.1, -0.15, 1], [0.35, -0.75, 0.55], [-0.2, -0.2, 1], [-0.15, 0.5, 0.85], [1, 0, 0]],
      [0.5, 1.1, 0.15, [0.35, -0.75, 0.3], [0.6, -0.25, -0.75], [0.6, -0.65, -0.2], [0.35, -0.2, -0.9], [0.6, 0.45, -0.65], [1, 0, 0]],
      [0.62, 0.1, 0.12, [0.0, -0.65, 0.75], [-0.15, -0.25, 1], [0.25, -0.6, 0.75], [-0.25, -0.2, 1], [0.9, 0.05, 0.4], [0, 0, 1]],
      [1, -1.0, 0.05, [-0.55, 0.45, 0.6], [-0.35, 0.85, -0.3], [-0.35, 0.3, 0.85], [-0.6, 0.7, 0.1], [-0.3, 0.35, -0.9], [1, 0, 0]]
    ],
    service: [
      [0, -0.9, 0.05, [-0.35, -0.75, 0.4], [0.1, -0.3, 1], [0.35, -0.75, 0.4], [0.1, -0.2, 1], [0.2, 0.2, 1], [1, 0, 0]],
      [0.35, -0.95, -0.2, [-0.9, 0.25, -0.25], [-0.15, 0.9, -0.45], [0.1, 0.97, 0.25], [0.05, 1, 0.2], [-0.2, 0.9, -0.4], [-1, 0, 0]],
      [0.55, -0.7, -0.3, [-0.85, 0.35, -0.3], [0.1, -0.6, -0.8], [0.15, 0.6, 0.6], [0.3, 0.2, 0.9], [0, -0.9, -0.35], [-1, 0, 0]],
      [0.68, -0.05, -0.1, [-0.2, 0.95, 0.25], [-0.1, 1, 0.3], [0.35, -0.75, 0.4], [0.2, -0.6, 0.6], [0.05, 1, 0.3], [0, 0, 1]],
      [1, 0.55, 0.4, [0.45, -0.55, 0.6], [0.65, -0.7, 0.2], [0.35, -0.8, 0.2], [0.2, -0.6, 0.5], [0.5, -0.7, 0.3], [0, 0, 1]]
    ],
    poing: [
      [0, 0, 0.05, [-0.35, -0.8, 0.4], [0.1, -0.3, 1], [0.6, 0.2, 0.75], [0.1, 0.95, 0.2], [-0.1, -0.9, 0.35], [1, 0, 0]]
    ],
    abattu: [
      [0, 0, 0.35, [-0.15, -0.95, 0.15], [0, -0.95, 0.3], [0.15, -0.95, 0.15], [0, -0.95, 0.3], [0, -1, 0.2], [1, 0, 0]]
    ]
  };
  const vDir = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  function poseGeste(type, t) {
    const cles = GESTES[type];
    if (cles.length === 1 || t <= cles[0][0]) return cles[0];
    for (let i = 1; i < cles.length; i++) {
      if (t <= cles[i][0]) {
        const a = cles[i - 1], b = cles[i], k0 = (t - a[0]) / (b[0] - a[0]), k = k0 * k0 * (3 - 2 * k0);
        return [t, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, vDir(a[3], b[3], k), vDir(a[4], b[4], k), vDir(a[5], b[5], k), vDir(a[6], b[6], k), vDir(a[7], b[7], k), vDir(a[8], b[8], k)];
      }
    }
    return cles[cles.length - 1];
  }

  const HQ = window.THREE ? {
    q1: new THREE.Quaternion(), q2: new THREE.Quaternion(), q3: new THREE.Quaternion(), q4: new THREE.Quaternion(), qr: new THREE.Quaternion(),
    v1: new THREE.Vector3(), v2: new THREE.Vector3(), id: new THREE.Quaternion(), Y: new THREE.Vector3(0, 1, 0), X: new THREE.Vector3(1, 0, 0)
  } : null;
  // fait pointer l'os vers une direction (repère monde), avec un poids 0-1
  function viser(os, enfant, dir, poids) {
    os.updateWorldMatrix(true, false);
    const qm = os.getWorldQuaternion(HQ.q1);
    const axe = HQ.v1.copy(enfant.position).normalize().applyQuaternion(qm);
    const rot = HQ.q2.setFromUnitVectors(axe, dir);
    const part = HQ.q3.copy(HQ.id).slerp(rot, poids);
    const cible = part.multiply(qm);
    const qp = os.parent.getWorldQuaternion(HQ.q4).invert();
    os.quaternion.copy(qp.multiply(cible));
  }
  // tourne un os autour d'un axe donné en repère monde
  function tournerMonde(os, axeMonde, angle) {
    os.updateWorldMatrix(true, false);
    const qm = os.getWorldQuaternion(HQ.q1);
    const cible = HQ.q2.setFromAxisAngle(axeMonde, angle).multiply(qm);
    const qp = os.parent.getWorldQuaternion(HQ.q4).invert();
    os.quaternion.copy(qp.multiply(cible));
  }


  // ---------- Personnage fabriqué en code ----------
  // Le corps est décrit comme une sculpture lisse (somme de volumes fondus les uns dans les autres),
  // transformé en maillage, puis attaché à un squelette. Tout est réglable : taille, carrure, peau,
  // coiffure, barbe, couleurs et motif du maillot, short, chaussettes, chaussures.
  const PV = { clamp: (v, a, b) => Math.max(a, Math.min(b, v)) };
  function sminP(a, b, k) { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; }
  function smaxP(a, b, k) { return -sminP(-a, -b, k); }
  // bruit de valeur 3D (pour les boucles des cheveux)
  function hash3(i, j, k) { let n = i * 374761393 + j * 668265263 + k * 1274126177; n = (n ^ (n >>> 13)) * 1274126177; return ((n ^ (n >>> 16)) >>> 0) / 4294967295; }
  function bruit3(x, y, z) {
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), fx = x - i, fy = y - j, fz = z - k;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
    const l = (a, b, t) => a + (b - a) * t;
    return l(l(l(hash3(i, j, k), hash3(i + 1, j, k), u), l(hash3(i, j + 1, k), hash3(i + 1, j + 1, k), u), v),
      l(l(hash3(i, j, k + 1), hash3(i + 1, j, k + 1), u), l(hash3(i, j + 1, k + 1), hash3(i + 1, j + 1, k + 1), u), v), w);
  }
  // volumes de base
  function dCone(px, py, pz, q) {
    const bx = q.b[0] - q.a[0], by = q.b[1] - q.a[1], bz = q.b[2] - q.a[2];
    const ax = px - q.a[0], ay = py - q.a[1], az = pz - q.a[2];
    const h = PV.clamp((ax * bx + ay * by + az * bz) / (bx * bx + by * by + bz * bz), 0, 1);
    const dx = ax - bx * h, dy = ay - by * h, dz = az - bz * h;
    return Math.sqrt(dx * dx + dy * dy + dz * dz) - (q.r1 + (q.r2 - q.r1) * h);
  }
  function dEll(px, py, pz, q) {
    const x = (px - q.c[0]) / q.r[0], y = (py - q.c[1]) / q.r[1], z = (pz - q.c[2]) / q.r[2];
    const k0 = Math.sqrt(x * x + y * y + z * z);
    const x1 = x / q.r[0], y1 = y / q.r[1], z1 = z / q.r[2], k1 = Math.sqrt(x1 * x1 + y1 * y1 + z1 * z1);
    return k1 < 1e-9 ? -Math.min(q.r[0], q.r[1], q.r[2]) : k0 * (k0 - 1) / k1;
  }
  // cône tronqué à fond plat (jupe), éventuellement aplati d'avant en arrière (q.ez)
  function dCapCone(px, py, pz, q) {
    const ez = q.ez || 1; pz = q.a[2] + (pz - q.a[2]) / ez;
    const bx = q.b[0] - q.a[0], by = q.b[1] - q.a[1], bz = q.b[2] - q.a[2];
    const ax = px - q.a[0], ay = py - q.a[1], az = pz - q.a[2];
    const rba = q.r2 - q.r1, baba = bx * bx + by * by + bz * bz, papa = ax * ax + ay * ay + az * az, paba = (ax * bx + ay * by + az * bz) / baba;
    const x = Math.sqrt(Math.max(0, papa - paba * paba * baba));
    const cax = Math.max(0, x - (paba < 0.5 ? q.r1 : q.r2)), cay = Math.abs(paba - 0.5) - 0.5;
    const f = PV.clamp((rba * (x - q.r1) + paba * baba) / (rba * rba + baba), 0, 1);
    const cbx = x - q.r1 - f * rba, cby = paba - f;
    const sg = (cbx < 0 && cay < 0) ? -1 : 1;
    return sg * Math.sqrt(Math.min(cax * cax + cay * cay * baba, cbx * cbx + cby * cby * baba)) * Math.min(1, ez);
  }
  const dPrim = (q, x, y, z) => (q.t === 'c' ? dCone(x, y, z, q) : q.t === 'k' ? dCapCone(x, y, z, q) : dEll(x, y, z, q)) + (q.bruit ? q.bruit(x, y, z) : 0);
  function boitePrim(q, m) {
    if (q.t === 'c' || q.t === 'k') {
      const r = Math.max(q.r1, q.r2) + m;
      return [Math.min(q.a[0], q.b[0]) - r, Math.min(q.a[1], q.b[1]) - r, Math.min(q.a[2], q.b[2]) - r, Math.max(q.a[0], q.b[0]) + r, Math.max(q.a[1], q.b[1]) + r, Math.max(q.a[2], q.b[2]) + r];
    }
    return [q.c[0] - q.r[0] - m, q.c[1] - q.r[1] - m, q.c[2] - q.r[2] - m, q.c[0] + q.r[0] + m, q.c[1] + q.r[1] + m, q.c[2] + q.r[2] + m];
  }
  // champ de distance complet en un point (pour les normales et l'ajustement des sommets)
  function sdfPoint(prims, creux, x, y, z, k) {
    let d = 1;
    for (const q of prims) d = sminP(d, dPrim(q, x, y, z), q.k || k);
    for (const q of creux) d = smaxP(d, -dPrim(q, x, y, z), q.k || 0.01);
    if (prims.coupe) d = Math.max(d, prims.coupe(x, y, z));
    return d;
  }
  // volumes -> maillage (« surface nets » sur une grille), sommets recalés sur la surface
  function mailler(prims, creux, boite, h, k) {
    const [x0, y0, z0, x1, y1, z1] = boite;
    const nx = Math.ceil((x1 - x0) / h) + 1, ny = Math.ceil((y1 - y0) / h) + 1, nz = Math.ceil((z1 - z0) / h) + 1;
    const g = new Float32Array(nx * ny * nz).fill(1);
    const id = (i, j, l) => i + nx * (j + ny * l);
    const parcourir = (q, m, fn) => {
      const b = boitePrim(q, m);
      const i0 = Math.max(0, Math.floor((b[0] - x0) / h)), i1 = Math.min(nx - 1, Math.ceil((b[3] - x0) / h));
      const j0 = Math.max(0, Math.floor((b[1] - y0) / h)), j1 = Math.min(ny - 1, Math.ceil((b[4] - y0) / h));
      const l0 = Math.max(0, Math.floor((b[2] - z0) / h)), l1 = Math.min(nz - 1, Math.ceil((b[5] - z0) / h));
      for (let l = l0; l <= l1; l++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(id(i, j, l), x0 + i * h, y0 + j * h, z0 + l * h);
    };
    for (const q of prims) { const kk = q.k || k; parcourir(q, kk + 2 * h + (q.marge || 0), (n, x, y, z) => { g[n] = sminP(g[n], dPrim(q, x, y, z), kk); }); }
    for (const q of creux) { const kk = q.k || 0.01; parcourir(q, kk + 2 * h, (n, x, y, z) => { g[n] = smaxP(g[n], -dPrim(q, x, y, z), kk); }); }
    if (prims.coupe) for (let l = 0; l < nz; l++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const n = id(i, j, l); if (g[n] < 0.05) g[n] = Math.max(g[n], prims.coupe(x0 + i * h, y0 + j * h, z0 + l * h)); }
    const cx = nx - 1, cy = ny - 1, cz = nz - 1;
    const cel = new Int32Array(cx * cy * cz).fill(-1);
    const pos = [];
    const COINS = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
    const ARETES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    const v = new Float32Array(8);
    for (let l = 0; l < cz; l++) for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) {
      let neg = 0;
      for (let c = 0; c < 8; c++) { v[c] = g[id(i + COINS[c][0], j + COINS[c][1], l + COINS[c][2])]; if (v[c] < 0) neg++; }
      if (neg === 0 || neg === 8) continue;
      let sx = 0, sy = 0, sz = 0, n = 0;
      for (const [a, b] of ARETES) {
        if ((v[a] < 0) === (v[b] < 0)) continue;
        const t = v[a] / (v[a] - v[b]);
        sx += COINS[a][0] + (COINS[b][0] - COINS[a][0]) * t; sy += COINS[a][1] + (COINS[b][1] - COINS[a][1]) * t; sz += COINS[a][2] + (COINS[b][2] - COINS[a][2]) * t; n++;
      }
      cel[i + cx * (j + cy * l)] = pos.length / 3;
      pos.push(x0 + (i + sx / n) * h, y0 + (j + sy / n) * h, z0 + (l + sz / n) * h);
    }
    const ic = (i, j, l) => cel[i + cx * (j + cy * l)];
    const idx = [];
    const quad = (a, b, c, d, inv) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (inv) idx.push(a, b, c, a, c, d); else idx.push(a, c, b, a, d, c); };
    for (let l = 1; l < cz; l++) for (let j = 1; j < cy; j++) for (let i = 0; i < cx; i++) {
      const s0 = g[id(i, j, l)] < 0, s1 = g[id(i + 1, j, l)] < 0; if (s0 === s1) continue;
      quad(ic(i, j - 1, l - 1), ic(i, j, l - 1), ic(i, j, l), ic(i, j - 1, l), s0);
    }
    for (let l = 1; l < cz; l++) for (let j = 0; j < cy; j++) for (let i = 1; i < cx; i++) {
      const s0 = g[id(i, j, l)] < 0, s1 = g[id(i, j + 1, l)] < 0; if (s0 === s1) continue;
      quad(ic(i - 1, j, l - 1), ic(i - 1, j, l), ic(i, j, l), ic(i, j, l - 1), s0);
    }
    for (let l = 0; l < cz; l++) for (let j = 1; j < cy; j++) for (let i = 1; i < cx; i++) {
      const s0 = g[id(i, j, l)] < 0, s1 = g[id(i, j, l + 1)] < 0; if (s0 === s1) continue;
      quad(ic(i - 1, j - 1, l), ic(i, j - 1, l), ic(i, j, l), ic(i - 1, j, l), s0);
    }
    // normales par le gradient du champ (lu dans la grille), et recalage de chaque sommet sur la surface
    const nor = new Float32Array(pos.length);
    const lire = (x, y, z) => {
      let fx = (x - x0) / h, fy = (y - y0) / h, fz = (z - z0) / h;
      const i = Math.min(nx - 2, Math.max(0, Math.floor(fx))), j = Math.min(ny - 2, Math.max(0, Math.floor(fy))), l = Math.min(nz - 2, Math.max(0, Math.floor(fz)));
      fx -= i; fy -= j; fz -= l;
      const a = id(i, j, l), dx = 1, dy = nx, dz = nx * ny;
      const c00 = g[a] + (g[a + dx] - g[a]) * fx, c10 = g[a + dy] + (g[a + dy + dx] - g[a + dy]) * fx;
      const c01 = g[a + dz] + (g[a + dz + dx] - g[a + dz]) * fx, c11 = g[a + dz + dy] + (g[a + dz + dy + dx] - g[a + dz + dy]) * fx;
      const c0 = c00 + (c10 - c00) * fy, c1 = c01 + (c11 - c01) * fy;
      return c0 + (c1 - c0) * fz;
    };
    const e = h * 0.75;
    for (let p = 0; p < pos.length; p += 3) {
      let x = pos[p], y = pos[p + 1], z = pos[p + 2];
      for (let it = 0; it < 2; it++) {
        let gx = lire(x + e, y, z) - lire(x - e, y, z), gy = lire(x, y + e, z) - lire(x, y - e, z), gz = lire(x, y, z + e) - lire(x, y, z - e);
        const lg = Math.hypot(gx, gy, gz) || 1; gx /= lg; gy /= lg; gz /= lg;
        if (it === 0) { const m = PV.clamp(lire(x, y, z), -h * 0.5, h * 0.5); x -= gx * m; y -= gy * m; z -= gz * m; }
        else { nor[p] = gx; nor[p + 1] = gy; nor[p + 2] = gz; }
      }
      pos[p] = x; pos[p + 1] = y; pos[p + 2] = z;
    }
    return { pos: new Float32Array(pos), nor, idx };
  }

  const PROFILS = {
    heinzo: { taille: 1.85, carrure: 1, peau: '#A86E48', cheveux: 'ondules', couleurCheveux: '#3B2416', barbe: 'courte', couleurBarbe: '#3B2416',
      maillot: { c1: '#74ACDF', c2: '#FFFFFF', motif: 'rayures', manches: true }, short: '#F4F4F2', chaussettes: '#F4F4F2', chaussures: '#F2F4F6', semelle: '#C98A66' },
    volee: { taille: 1.88, carrure: 1.03, peau: '#4A2C1A', cheveux: 'dreads', couleurCheveux: '#24160D', pointes: '#6B4A2B', barbe: 'courte', couleurBarbe: '#140C07',
      maillot: { c1: '#F5F7FA', c2: '#F5F7FA', motif: 'uni', manches: false }, short: '#F4F4F2', chaussettes: '#F4F4F2', chaussures: '#F2F4F6', semelle: '#C98A66', bandeau: '#F4F5F3' },
    // Aurore Lullaby (Canada) : longs cheveux roux ondulés, visière turquoise, robe blanche à liseré bordeaux, poignets blancs
    aurore: { femme: true, taille: 1.78, carrure: 0.92, peau: '#E9C0A3', cheveux: 'longs', couleurCheveux: '#9C3F1A', pointes: '#C0602C', barbe: 'aucune', yeux: '#4C5A3C', taches: true, sourcils: '#8A4A2A', levres: '#C0626A',
      maillot: { c1: '#F6F6F4', c2: '#F6F6F4', motif: 'uni', lisere: '#7A1F2B' }, tenue: 'robe', jupe: { bas: 0.71, largeur: 0.25, plis: 0.003 },
      chaussettes: '#F4F4F2', chaussures: '#F2F4F6', semelle: '#C98A66', visiere: '#7CC8D6', poignets: { D: '#F6F6F4', G: '#F6F6F4' } },
    // Hana Tsukino (Japon) : queue de cheval haute, frange, chouchou rose, robe rose à fleurs de cerisier, poignet rose
    hana: { femme: true, taille: 1.65, carrure: 0.93, peau: '#E6BC98', cheveux: 'queue', couleurCheveux: '#17100D', pointes: '#2A1C15', barbe: 'aucune', yeux: '#24150D', levres: '#C25A6A',
      maillot: { c1: '#E2689A', c2: '#FBE4EE', motif: 'fleurs', lisere: '#F7D3E2' }, tenue: 'robe', jupe: { bas: 0.745, largeur: 0.27, plis: 0.009 },
      chaussettes: '#F6F6F4', chaussures: '#F7EEF2', semelle: '#E884A8', chouchou: '#F08CB4', poignets: { D: '#E86C9E' } }
  };

  function construirePerso(P) {
    const s = P.taille / 1.85, cr = P.carrure || 1;
    const V = (x, y, z) => [x * s * cr, y * s, z * s * cr];
    const Vy = (x, y, z) => [x * s, y * s, z * s];
    // squelette au repos (repère du joueur : il regarde vers +z, sa droite est en -x)
    const R = {
      hanches: Vy(0, 0.97, 0), dos: Vy(0, 1.07, 0), dos2: Vy(0, 1.27, 0), cou: Vy(0, 1.465, -0.01), tete: Vy(0, 1.565, 0), teteFin: Vy(0, 1.8, 0)
    };
    const A = 0.62; // bras écartés du corps au repos (radians)
    for (const [cote, sg] of [['D', -1], ['G', 1]]) {
      const es = [sg * 0.185 * s * cr, 1.415 * s, -0.005 * s], dx = sg * Math.sin(A), dy = -Math.cos(A);
      R['bras' + cote] = es;
      R['avant' + cote] = [es[0] + dx * 0.29 * s, es[1] + dy * 0.29 * s, es[2]];
      R['main' + cote] = [es[0] + dx * 0.545 * s, es[1] + dy * 0.545 * s, es[2]];
      R['mainFin' + cote] = [es[0] + dx * 0.64 * s, es[1] + dy * 0.64 * s, es[2]];
      R['cuisse' + cote] = [sg * 0.095 * s, 0.92 * s, 0];
      R['genou' + cote] = [sg * 0.1 * s, 0.49 * s, 0.005 * s];
      R['cheville' + cote] = [sg * 0.105 * s, 0.085 * s, -0.012 * s];
      R['orteils' + cote] = [sg * 0.11 * s, 0.03 * s, 0.14 * s];
    }
    const PARENT = { dos: 'hanches', dos2: 'dos', cou: 'dos2', tete: 'cou', teteFin: 'tete',
      brasD: 'dos2', avantD: 'brasD', mainD: 'avantD', mainFinD: 'mainD', brasG: 'dos2', avantG: 'brasG', mainG: 'avantG', mainFinG: 'mainG',
      cuisseD: 'hanches', genouD: 'cuisseD', chevilleD: 'genouD', orteilsD: 'chevilleD', cuisseG: 'hanches', genouG: 'cuisseG', chevilleG: 'genouG', orteilsG: 'chevilleG' };
    if (P.cheveux === 'queue') { R.queue = Vy(0, 1.79, -0.13); PARENT.queue = 'tete'; }
    const NOMS = Object.keys(R), IDX = {}; NOMS.forEach((n, i) => { IDX[n] = i; });

    // ---- volumes du corps ----
    const prims = [], creux = [];
    const E = (c, r, os, zone, opt) => prims.push(Object.assign({ t: 'e', c, r, os: IDX[os], zone: zone || 'peau' }, opt || {}));
    const C = (a, b, r1, r2, os, zone, opt) => prims.push(Object.assign({ t: 'c', a, b, r1: r1 * s, r2: r2 * s, os: IDX[os], zone: zone || 'peau' }, opt || {}));
    const add = (p, d) => [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s];
    const sc = (r) => [r[0] * s * cr, r[1] * s, r[2] * s * cr];
    const F = !!P.femme, mb = F ? 0.88 : 1; // membres plus fins pour une joueuse
    // tronc
    if (F) {
      E(V(0, 0.95, -0.008), sc([0.152, 0.11, 0.105]), 'hanches');
      E(V(0, 1.1, 0.0), sc([0.112, 0.11, 0.084]), 'dos');
      E(V(0, 1.28, 0.0), sc([0.155, 0.135, 0.085]), 'dos2');
      E(V(0, 1.3, -0.02), sc([0.145, 0.11, 0.08]), 'dos2');
      for (const sg of [-1, 1]) E(V(sg * 0.052, 1.285, 0.062), sc([0.06, 0.056, 0.048]), 'dos2', 'peau', { k: 0.03 });
      E(V(0, 1.39, -0.01), sc([0.19, 0.058, 0.078]), 'dos2');
      E(V(0, 1.43, -0.025), sc([0.1, 0.045, 0.055]), 'dos2');
      C(Vy(0, 1.42, -0.014), Vy(0, 1.6, -0.006), 0.056, 0.049, 'cou');
      E(V(0, 1.455, -0.028), sc([0.125, 0.05, 0.058]), 'dos2');
    } else {
      E(V(0, 0.95, -0.005), sc([0.135, 0.105, 0.097]), 'hanches');
      E(V(0, 1.1, 0.005), sc([0.128, 0.12, 0.092]), 'dos');
      E(V(0, 1.28, 0.004), sc([0.172, 0.145, 0.09]), 'dos2');
      E(V(0, 1.3, -0.02), sc([0.16, 0.12, 0.085]), 'dos2');
      E(V(0, 1.39, -0.008), sc([0.215, 0.065, 0.085]), 'dos2');
      E(V(0, 1.43, -0.025), sc([0.11, 0.05, 0.06]), 'dos2');
      C(Vy(0, 1.42, -0.014), Vy(0, 1.6, -0.004), 0.062, 0.053, 'cou');
      E(V(0, 1.448, -0.03), sc([0.135, 0.045, 0.06]), 'dos2');
      E(V(0, 1.452, -0.03), sc([0.142, 0.046, 0.066]), 'dos2', 'maillot', { k: 0.025 });
    }
    // tête
    const T = (x, y, z) => Vy(x, y, z);
    E(T(0, 1.7, -0.005), [0.084 * s, 0.104 * s, 0.099 * s], 'tete');
    E(T(0, 1.64, 0.026), [(F ? 0.064 : 0.071) * s, 0.056 * s, 0.07 * s], 'tete');
    E(T(0, 1.606, 0.066), [(F ? 0.025 : 0.031) * s, 0.022 * s, 0.028 * s], 'tete', { k: 0.02 });
    C(T(0, 1.69, 0.094), T(0, F ? 1.666 : 1.662, F ? 0.106 : 0.11), 0.009, F ? 0.011 : 0.013, 'tete', { k: 0.012 });
    E(T(0, 1.712, 0.072), [0.064 * s, (F ? 0.011 : 0.015) * s, 0.026 * s], 'tete', { k: 0.02 });
    for (const sg of [-1, 1]) {
      E(T(sg * 0.044, 1.672, 0.062), [0.024 * s, 0.019 * s, 0.028 * s], 'tete', { k: 0.02 });
      E(T(sg * 0.084, 1.68, -0.008), [0.012 * s, 0.028 * s, 0.02 * s], 'tete', { k: 0.012 });
      creux.push({ t: 'e', c: T(sg * 0.033, 1.69, 0.094), r: [0.017 * s, 0.013 * s, 0.014 * s], k: 0.008 });
    }
    // bras
    for (const [cote, sg] of [['D', -1], ['G', 1]]) {
      const es = R['bras' + cote], co = R['avant' + cote], po = R['main' + cote];
      const dir = [po[0] - co[0], po[1] - co[1], po[2] - co[2]].map(x => x / (0.255 * s));
      E(add(es, [sg * 0.012, -0.03, 0]), [0.06 * s * cr * mb, 0.072 * s * mb, 0.06 * s * cr * mb], 'bras' + cote, { cote: sg });
      C(es, co, 0.05 * mb, 0.039 * mb, 'bras' + cote, 'peau', { cote: sg });
      C(co, po, 0.041 * mb, 0.029 * mb, 'avant' + cote, 'peau', { cote: sg });
      C(add(po, dir.map(x => x * 0.02)), add(po, dir.map(x => x * 0.085)), 0.03 * mb, 0.027 * mb, 'main' + cote, 'peau', { cote: sg, k: 0.015 });
      // poignet éponge
      if (P.poignets && P.poignets[cote]) C(add(po, dir.map(x => x * -0.085)), add(po, dir.map(x => x * -0.012)), 0.037 * mb, 0.034 * mb, 'avant' + cote, 'poignet' + cote, { cote: sg, k: 0.006 });
      C(add(po, [dir[0] * 0.025, dir[1] * 0.025, 0.018]), add(po, [dir[0] * 0.05, dir[1] * 0.05, 0.04]), 0.012, 0.011, 'main' + cote, 'peau', { cote: sg, k: 0.01 });
      // jambes
      const hi = R['cuisse' + cote], ge = R['genou' + cote], ch = R['cheville' + cote];
      const mj = F ? 0.94 : 1;
      C(hi, ge, 0.08 * mj, 0.052 * mj, 'cuisse' + cote, 'peau', { cote: sg });
      E(add(hi, [sg * 0.004, -0.2, 0.02]), [0.064 * s * mj, 0.15 * s, 0.064 * s * mj], 'cuisse' + cote, 'peau', { cote: sg });
      E(ge, [0.05 * s * mj, 0.055 * s, 0.054 * s * mj], 'genou' + cote, 'peau', { cote: sg });
      C(ge, ch, 0.054 * mj, 0.032 * mj, 'genou' + cote, 'peau', { cote: sg });
      E(add(ge, [0, -0.13, -0.026]), [0.05 * s * mj, 0.1 * s, 0.048 * s * mj], 'genou' + cote, 'peau', { cote: sg });
      // chaussure
      E(add(ch, [0.003 * sg, -0.03, 0.065]), [0.052 * s, 0.05 * s, 0.135 * s], 'cheville' + cote, 'chaussure', { cote: sg, k: 0.02 });
      // vêtements : manches courtes, jambes du short
      if (P.maillot.manches) C(add(es, [0, 0.01, 0]), add(es, [sg * Math.sin(A) * 0.13, -Math.cos(A) * 0.13, 0]), 0.068, 0.058, 'bras' + cote, 'maillot', { cote: sg, k: 0.02 });
      if (!(P.tenue === 'robe' || P.tenue === 'jupe' || (F && P.tenue === 'short'))) C(add(hi, [0, 0.02, 0]), add(hi, [0.006 * sg, -0.23, 0.01]), 0.084, 0.077, 'cuisse' + cote, 'short', { cote: sg, k: 0.015 });
    }
    // robe : haut près du corps (bretelles larges, épaules nues) et jupe évasée à fond plat ;
    // jupe : même haut, jupe d'une autre couleur ; short : débardeur (joueuse) ou maillot (joueur)
    const debardeur = P.tenue === 'robe' || P.tenue === 'jupe' || (F && P.tenue === 'short');
    if (debardeur) {
      E(V(0, 1.1, 0.002), sc([0.122, 0.12, 0.094]), 'dos', 'maillot', { k: 0.04 });
      E(V(0, 1.28, 0.002), sc([0.165, 0.14, 0.094]), 'dos2', 'maillot', { k: 0.04 });
      E(V(0, 1.3, -0.022), sc([0.155, 0.118, 0.09]), 'dos2', 'maillot', { k: 0.04 });
      for (const sg of [-1, 1]) E(V(sg * 0.052, 1.285, 0.066), sc([0.066, 0.06, 0.052]), 'dos2', 'maillot', { k: 0.035 });
      E(V(0, 1.375, -0.012), sc([0.15, 0.06, 0.086]), 'dos2', 'maillot', { k: 0.03 });
      E(V(0, 0.98, -0.006), sc([0.16, 0.09, 0.113]), 'hanches', P.tenue === 'robe' ? 'maillot' : 'short', { k: 0.04 });
      // bretelles larges
      for (const sg of [-1, 1]) {
        C(V(sg * 0.075, 1.345, 0.08), V(sg * 0.09, 1.462, 0.0), 0.027, 0.026, 'dos2', 'maillot', { k: 0.01 });
        C(V(sg * 0.09, 1.462, 0.0), V(sg * 0.062, 1.355, -0.095), 0.026, 0.029, 'dos2', 'maillot', { k: 0.01 });
      }
      const J = P.jupe || { bas: 0.72, largeur: 0.25, plis: 0.004 };
      if (P.tenue === 'short') {
        E(V(0, 0.93, -0.004), sc([0.15, 0.08, 0.108]), 'hanches', 'short', { k: 0.03 });
        for (const [cote, sg] of [['D', -1], ['G', 1]]) { const hi = R['cuisse' + cote]; C(add(hi, [0, 0.02, 0]), add(hi, [0.008 * sg, -0.12, 0.01]), 0.08, 0.077, 'cuisse' + cote, 'short', { cote: sg, k: 0.015 }); }
      } else prims.push({ t: 'k', a: V(0, 1.03, -0.006), b: V(0, J.bas, -0.012), r1: 0.152 * s * cr, r2: J.largeur * s * cr, ez: 0.78, os: IDX.hanches, zone: P.tenue === 'robe' ? 'maillot' : 'short', jupe: true, k: 0.006,
        bruit: (x, y, z) => J.plis * s * Math.sin(Math.atan2(x, z) * 18) * PV.clamp((1.0 * s - y) / (0.25 * s), 0, 1) });
    } else {
    E(V(0, 1.1, 0.008), sc([0.14, 0.13, 0.104]), 'dos', 'maillot', { k: 0.045 });
    E(V(0, 1.28, 0.006), sc([0.182, 0.15, 0.1]), 'dos2', 'maillot', { k: 0.045 });
    E(V(0, 1.3, -0.024), sc([0.172, 0.128, 0.094]), 'dos2', 'maillot', { k: 0.045 });
    E(V(0, 1.39, -0.007), sc([0.223, 0.072, 0.095]), 'dos2', 'maillot', { k: 0.045 });
    E(V(0, 0.995, 0.002), sc([0.15, 0.065, 0.108]), 'hanches', 'maillot', { k: 0.045 });
    E(V(0, 0.93, -0.004), sc([0.147, 0.08, 0.108]), 'hanches', 'short', { k: 0.03 });
    }

    const K = 0.035 * s;
    const M = mailler(prims, creux, [-0.66 * s, -0.01, -0.22 * s, 0.66 * s, 1.84 * s, 0.25 * s], 0.0088 * s, K);
    const nv = M.pos.length / 3;
    // poids des os (selon les volumes les plus proches) et zones (peau / maillot / short...)
    const skinIndex = new Uint16Array(nv * 4), skinWeight = new Float32Array(nv * 4);
    const aZone = new Float32Array(nv), aMaillot = new Float32Array(nv), aRugo = new Float32Array(nv), aBarbe = new Float32Array(nv);
    const ZI = { peau: 0, short: 1, chaussure: 2, chaussette: 3, semelle: 4, poignetD: 5, poignetG: 6 };
    const RUGO = { peau: 0.5, maillot: 0.82, short: 0.85, chaussure: 0.45, chaussette: 0.95, semelle: 0.9, levres: 0.4, sourcil: 0.9, poignetD: 0.98, poignetG: 0.98, lisere: 0.7 };
    const zones = new Array(nv), bord = new Float32Array(nv);
    const poids = new Float32Array(NOMS.length);
    for (let v = 0; v < nv; v++) {
      const x = M.pos[v * 3], y = M.pos[v * 3 + 1], z = M.pos[v * 3 + 2];
      poids.fill(0);
      let dmin = 1e9, zone = 'peau', proche = null, dVet = 1e9, dAutre = 1e9;
      const ds = prims.map(q => { const d = (q.cote && x * q.cote < -0.03 * s) ? 1e9 : dPrim(q, x, y, z); if (d < dmin) { dmin = d; zone = q.zone; proche = q; } if (q.zone === 'maillot') dVet = Math.min(dVet, d); else dAutre = Math.min(dAutre, d); return d; });
      bord[v] = PV.clamp(0.5 + (dAutre - dVet) / (0.02 * s), 0, 1);
      prims.forEach((q, i) => { if (ds[i] < 1e8) poids[q.os] += Math.exp(-(ds[i] - dmin) / (0.012 * s)); });
      if (zone === 'peau') {
        // un vêtement tout proche de la surface l'emporte sur la peau (pas de taches de peau sur la jupe)
        prims.forEach((q, i) => { if (q.zone !== 'peau' && q.zone !== 'tete' && ds[i] < dmin + 0.005 * s && (!proche || !proche.jupe)) { zone = q.zone; if (q.jupe) proche = q; } });
      }
      if (proche && proche.jupe) {
        // la jupe suit le bassin en haut, et en bas en partie la cuisse du même côté
        poids.fill(0);
        const t = PV.clamp((1.0 * s - y) / (0.28 * s), 0, 1) * 0.7, cG = PV.clamp(0.5 + x / (0.2 * s), 0, 1);
        poids[IDX.hanches] = 1 - t; poids[IDX.cuisseG] = t * cG; poids[IDX.cuisseD] = t * (1 - cG);
      }
      const ordre = Array.from(poids.keys()).sort((a, b) => poids[b] - poids[a]).slice(0, 4);
      const tot = ordre.reduce((t, i) => t + poids[i], 0);
      ordre.forEach((i, n) => { skinIndex[v * 4 + n] = i; skinWeight[v * 4 + n] = poids[i] / tot; });
      // détails peints : chaussettes, semelles, lèvres, sourcils, barbe
      const yl = y / s, zl = z / s, xl = x / s;
      if (zone === 'peau' && yl < 0.2 && yl > 0.06) zone = 'chaussette';
      if (zone === 'chaussure' && yl < 0.022) zone = 'semelle';
      if (zone === 'peau' && yl > 1.55) {
        if (zl > -0.02) {
          const joue = yl < 1.665 - Math.max(0, Math.abs(xl) - 0.03) * 0.5 && yl > 1.56 && !(zone === 'levres');
          const nez = Math.abs(xl) < 0.02 && yl > 1.64;
          if (joue && !nez) aBarbe[v] = 1;
        }
      }
      zones[v] = zone;
    }
    // bords nets : un sommet du maillot prend la couleur de la zone voisine (peau, short...) ;
    // c'est le masque aMaillot, seuillé au pixel dans le shader, qui dessine la limite
    const voisin = new Array(nv).fill(null);
    { const I = M.idx;
      for (let t = 0; t < I.length; t += 3) for (let a = 0; a < 3; a++) {
        const v = I[t + a];
        if (zones[v] !== 'maillot' || voisin[v]) continue;
        for (let b = 0; b < 3; b++) { const w = I[t + b]; if (zones[w] !== 'maillot') { voisin[v] = zones[w]; break; } }
      } }
    for (let v = 0; v < nv; v++) {
      const zone = zones[v];
      const zz = zone === 'maillot' ? (voisin[v] || 'peau') : zone;
      aZone[v] = ZI[zz] !== undefined ? ZI[zz] : 0;
      aMaillot[v] = (zone === 'maillot' || zone === 'peau' || zone === 'short') ? bord[v] : 0;
      aRugo[v] = RUGO[zone] || 0.6;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(M.pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(M.nor, 3));
    geo.setAttribute('aZone', new THREE.BufferAttribute(aZone, 1));
    geo.setAttribute('aMaillot', new THREE.BufferAttribute(aMaillot, 1));
    geo.setAttribute('aRugo', new THREE.BufferAttribute(aRugo, 1));
    geo.setAttribute('aBarbe', new THREE.BufferAttribute(aBarbe, 1));
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
    geo.setIndex(M.idx);

    // matière : couleurs par zone, motif du maillot dessiné au pixel près, barbe de quelques jours
    const lin = c => new THREE.Color(c).convertSRGBToLinear();
    const U = { uC1: { value: lin('#FFFFFF') }, uC2: { value: lin('#FFFFFF') }, uMotif: { value: 0 }, uFreq: { value: 1 / (0.075 * s) }, uBarbe: { value: lin('#2B1A10') },
      uS: { value: s }, uFemme: { value: F ? 1 : 0 }, uTaches: { value: 0 }, uLis: { value: 0 }, uLisere: { value: lin('#FFFFFF') }, uLevres: { value: lin('#B8505C') },
      uSourcil: { value: lin('#3B2416') }, uBF: { value: 0 }, uZ: { value: [0, 1, 2, 3, 4, 5, 6].map(() => lin('#FFFFFF')) } };
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, skinning: true });
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = 'attribute float aZone; uniform vec3 uZ[7]; attribute float aMaillot; attribute float aRugo; attribute float aBarbe; varying float vMaillot; varying float vRugo; varying float vBarbe; varying vec3 vRepos; varying vec3 vNR;\n' + sh.vertexShader
        .replace('#include <color_vertex>', '#include <color_vertex>\n vColor = uZ[int(aZone + 0.5)];')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n vMaillot = aMaillot; vRugo = aRugo; vBarbe = aBarbe; vRepos = position; vNR = normal;');
      sh.fragmentShader = 'uniform vec3 uC1; uniform vec3 uC2; uniform float uMotif; uniform float uFreq; uniform vec3 uBarbe; uniform float uS; uniform float uFemme; uniform float uTaches; uniform float uLis; uniform vec3 uLisere; uniform vec3 uLevres; uniform vec3 uSourcil; uniform float uBF; varying float vMaillot; varying float vRugo; varying float vBarbe; varying vec3 vRepos; varying vec3 vNR;\n' + sh.fragmentShader
        .replace('#include <color_fragment>', `#include <color_fragment>
          vec3 pr = vRepos / uS;
          float mM = smoothstep(0.47, 0.53, vMaillot);
          if (mM > 0.0) {
            vec3 cm = uC1;
            if (uMotif > 2.5) {
              vec2 uvp = (abs(vNR.x) > abs(vNR.z) ? vRepos.zy : vRepos.xy) * 22.0;
              uvp.x += floor(uvp.y) * 0.5;
              cm = mix(uC1, uC2, 1.0 - smoothstep(0.2, 0.25, length(fract(uvp) - 0.5)));
            } else if (uMotif > 1.5) {
              // fleurs de cerisier : 5 pétales, placées au hasard sur une grille
              vec2 uv = (abs(vNR.x) > abs(vNR.z) ? vRepos.zy : vRepos.xy) * 16.0;
              vec2 cel = floor(uv); float h = fract(sin(dot(cel, vec2(12.9898, 78.233))) * 43758.5453);
              vec2 q = fract(uv) - 0.5 + (vec2(h, fract(h * 7.31)) - 0.5) * 0.35;
              float d = length(q), a = atan(q.y, q.x + 1e-5) + h * 6.28;
              float r = 0.33 * (0.55 + 0.45 * abs(cos(2.5 * a)));
              float fl = step(d, r) * step(0.28, h);
              cm = mix(uC1, uC2, fl);
              cm = mix(cm, uC1 * 0.85, fl * step(d, 0.07));
            } else { float r = step(0.5, fract(vRepos.x * uFreq + 0.5)); cm = mix(uC1, uC2, uMotif * r); }
            if (uLis > 0.5 && pr.y > 1.2) cm = mix(cm, uLisere, 1.0 - smoothstep(0.7, 0.76, vMaillot));
            diffuseColor.rgb = mix(diffuseColor.rgb, cm, mM);
          }
          // visage peint au pixel : sourcils, lèvres, joues, taches de rousseur
          if (pr.y > 1.55 && pr.z > 0.03 && mM < 0.5) {
            float ax = abs(pr.x);
            float tb = clamp((ax - 0.011) / 0.046, 0.0, 1.0);
            float yb = 1.706 + 0.0045 * sin(3.1416 * min(1.0, tb * 1.3)) - 0.003 * tb;
            float ep = mix(uFemme > 0.5 ? 0.0036 : 0.0055, 0.0012, tb);
            float sourcil = (1.0 - smoothstep(ep * 0.55, ep, abs(pr.y - yb))) * step(0.011, ax) * step(ax, 0.058) * step(0.068, pr.z);
            diffuseColor.rgb = mix(diffuseColor.rgb, uSourcil, sourcil * 0.88);
            float dy = pr.y - 1.6245, w = uFemme > 0.5 ? 0.0205 : 0.0225, xn = pr.x / w;
            float forme = sqrt(max(0.0, 1.0 - xn * xn * xn * xn));
            float haut = (uFemme > 0.5 ? 0.0078 : 0.0058) - 0.0022 * exp(-pow(pr.x / 0.0055, 2.0));
            float bas = uFemme > 0.5 ? 0.0088 : 0.0068;
            float dl = dy > 0.0 ? dy - haut * forme : -dy - bas * forme;
            float levre = (1.0 - smoothstep(-0.0006, 0.0006, dl)) * step(abs(xn), 1.0) * step(0.072, pr.z);
            diffuseColor.rgb = mix(diffuseColor.rgb, uLevres, levre * 0.92);
            float bouche = (1.0 - smoothstep(0.0003, 0.0011, abs(dy + 0.0004))) * step(abs(xn), 0.97) * step(0.072, pr.z);
            diffuseColor.rgb = mix(diffuseColor.rgb, uLevres * 0.32, bouche * 0.85);
            if (uFemme > 0.5) {
              float joue = 1.0 - smoothstep(0.0, 0.026, length(vec2(ax - 0.047, pr.y - 1.652)));
              diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.03, 0.8, 0.78), joue * 0.32);
            }
            if (uTaches > 0.5) {
              vec2 tc = pr.xy * 650.0; vec2 ce = floor(tc); float th = fract(sin(dot(ce, vec2(12.9898, 78.233))) * 43758.5453);
              float zt = 1.0 - smoothstep(0.028, 0.058, length(vec2(pr.x * 0.75, pr.y - 1.662)));
              float tache = step(0.78, th) * (1.0 - smoothstep(0.18, 0.38, length(fract(tc) - 0.5))) * zt;
              diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.8, 0.6, 0.47), tache * 0.65);
            }
          }
          if (vBarbe > 0.01) { float n = fract(sin(dot(floor(vRepos * 1400.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453); diffuseColor.rgb = mix(diffuseColor.rgb, uBarbe, vBarbe * uBF * (0.35 + 0.6 * n)); }`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = vRugo;');
    };

    // os
    const os = {};
    NOMS.forEach(n => { os[n] = new THREE.Bone(); os[n].name = n; });
    NOMS.forEach(n => {
      const p = R[n], par = PARENT[n];
      if (par) { const q = R[par]; os[n].position.set(p[0] - q[0], p[1] - q[1], p[2] - q[2]); os[par].add(os[n]); }
      else os[n].position.set(p[0], p[1], p[2]);
    });
    const corps = new THREE.SkinnedMesh(geo, mat);
    corps.add(os.hanches); corps.updateMatrixWorld(true);
    corps.bind(new THREE.Skeleton(NOMS.map(n => os[n])));
    corps.castShadow = true; corps.frustumCulled = false;

    // cheveux : maillage à part ; courts = fixés sur la tête, longs = suivent la tête en haut et le dos en bas
    const tete = os.tete, tp = R.tete;
    const racine = new THREE.Group(); racine.add(corps);
    const cheveux = construireCheveux(P, s);
    if (cheveux) {
      if (cheveux.userData.longs) {
        const g = cheveux.geometry, n = g.attributes.position.count, si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
        for (let v = 0; v < n; v++) {
          const yv = g.attributes.position.getY(v) / s, zv = g.attributes.position.getZ(v) / s;
          if (IDX.queue !== undefined && zv < -0.115 && yv < 1.8) {
            const tq = PV.clamp((1.79 - yv) / 0.06, 0, 1) * PV.clamp((-0.115 - zv) / 0.03, 0, 1);
            si[v * 4] = IDX.tete; sw[v * 4] = 1 - tq; si[v * 4 + 1] = IDX.queue; sw[v * 4 + 1] = tq;
          } else {
            const t = PV.clamp((yv - 1.47) / 0.15, 0, 1);
            si[v * 4] = IDX.tete; sw[v * 4] = t; si[v * 4 + 1] = IDX.dos2; sw[v * 4 + 1] = 1 - t;
          }
        }
        g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
        g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
        cheveux.material.skinning = true;
        const sk = new THREE.SkinnedMesh(g, cheveux.material);
        sk.castShadow = true; sk.frustumCulled = false;
        sk.bind(corps.skeleton, corps.bindMatrix);
        racine.add(sk);
        for (const o of cheveux.children.slice()) { o.position.sub(new THREE.Vector3(tp[0], tp[1], tp[2])); tete.add(o); }
      } else { cheveux.position.set(-tp[0], -tp[1], -tp[2]); tete.add(cheveux); }
    }
    // yeux
    const matBlanc = new THREE.MeshStandardMaterial({ color: '#B9B0A4', roughness: 0.3 }), matIris = new THREE.MeshStandardMaterial({ color: P.yeux || '#1E120A', roughness: 0.2 });
    const matPaup = new THREE.MeshStandardMaterial({ color: new THREE.Color(P.peau).convertSRGBToLinear().multiplyScalar(0.92), roughness: 0.55 });
    const MATS = { iris: matIris, paup: matPaup };
    const matCils = new THREE.MeshStandardMaterial({ color: '#120B08', roughness: 0.8 });
    for (const sg of [-1, 1]) {
      const oeil = new THREE.Mesh(new THREE.SphereGeometry(0.0115 * s, 14, 10), matBlanc);
      oeil.position.set(sg * 0.033 * s - tp[0], 1.688 * s - tp[1], 0.0815 * s - tp[2]); oeil.scale.set(1.1, 0.55, 0.8); tete.add(oeil);
      const iris = new THREE.Mesh(new THREE.CircleGeometry(0.0057 * s, 14), matIris);
      iris.position.set(sg * 0.033 * s - tp[0], 1.688 * s - tp[1], 0.0908 * s - tp[2]); iris.scale.set(1, 0.95, 1); tete.add(iris);
      // paupière supérieure (couleur de peau) et ligne de cils
      const paup = new THREE.Mesh(new THREE.SphereGeometry(0.0128 * s, 18, 8, 0, Math.PI * 2, 0, 1.02), matPaup);
      paup.position.copy(oeil.position); paup.scale.copy(oeil.scale); paup.rotation.x = 0.22; tete.add(paup);
      const cils = new THREE.Mesh(new THREE.SphereGeometry(0.0131 * s, 18, 2, 0, Math.PI * 2, 0.92, F ? 0.16 : 0.1), matCils);
      cils.position.copy(oeil.position); cils.scale.copy(oeil.scale); cils.rotation.x = 0.22; tete.add(cils);
    }
    const h = { racine, corps, B: os, liste: NOMS.map(n => os[n]), repos: R, U, reposH: os.hanches.position.clone(), MATS, UH: cheveux ? cheveux.userData.UH : null, MH: cheveux ? cheveux.userData.MH : {} };
    colorerPerso(h, P);
    return h;
  }

  // couleurs seules : appliquées sans refabriquer le personnage
  function colorerPerso(h, P) {
    const lin = (c, d) => new THREE.Color(c || d).convertSRGBToLinear();
    const U = h.U, m = P.maillot || {};
    U.uC1.value.copy(lin(m.c1, '#FFFFFF')); U.uC2.value.copy(lin(m.c2, '#FFFFFF'));
    U.uMotif.value = { rayures: 1, fleurs: 2, pois: 3 }[m.motif] || 0;
    U.uLis.value = m.lisere ? 1 : 0; U.uLisere.value.copy(lin(m.lisere, '#FFFFFF'));
    U.uTaches.value = P.taches ? 1 : 0;
    U.uBF.value = P.femme ? 0 : P.barbe === 'pleine' ? 0.95 : P.barbe === 'courte' ? 0.6 : 0;
    U.uBarbe.value.copy(lin(P.couleurBarbe || P.couleurCheveux, '#2B1A10'));
    U.uSourcil.value.copy(lin(P.sourcils || P.couleurCheveux, '#3B2416'));
    U.uLevres.value.copy(new THREE.Color(P.peau).lerp(new THREE.Color(P.femme ? (P.levres || '#B8505C') : '#8A3B35'), P.femme ? 0.55 : 0.3).convertSRGBToLinear());
    const z = [P.peau, P.short, P.chaussures, P.chaussettes, P.semelle, (P.poignets && P.poignets.D) || '#FFFFFF', (P.poignets && P.poignets.G) || '#FFFFFF'];
    z.forEach((c, i) => U.uZ.value[i].copy(lin(c, '#FFFFFF')));
    h.MATS.iris.color.copy(lin(P.yeux, '#1E120A'));
    h.MATS.paup.color.copy(lin(P.peau)).multiplyScalar(0.92);
    if (h.UH) { h.UH.uCB.value.copy(lin(P.couleurCheveux, '#2B1A10')); h.UH.uCP.value.copy(lin(P.pointes || P.couleurCheveux, '#2B1A10')); }
    if (h.MH.coiffe) h.MH.coiffe.color.copy(lin(P.visiere || P.bandeau, '#FFFFFF'));
    if (h.MH.chouchou) h.MH.chouchou.color.copy(lin(P.chouchou, '#FFFFFF'));
  }

  function construireCheveux(P, s) {
    const style = P.cheveux;
    if ((!style || style === 'aucun') && !P.visiere && !P.bandeau) return null;
    const prims = [], T = (x, y, z) => [x * s, y * s, z * s];
    const crane = { t: 'e', c: T(0, 1.7, -0.005), r: [0.084 * s, 0.104 * s, 0.099 * s] };
    const boucles = (amp, f) => (x, y, z) => (bruit3(x * f, y * f, z * f) - 0.5) * amp;
    // limite du cuir chevelu : front dégagé, tempes, nuque
    const ligne = (x, y, z) => {
      const front = 1.735 - Math.max(0, -z / s) * 0.6;
      const tempes = Math.abs(x / s) > 0.06 ? 1.665 : front;
      const lim = z / s > 0.04 ? Math.max(front, 1.735) : z / s > -0.02 ? tempes : 1.61;
      return lim * s - y;
    };
    if (style === 'court' || style === 'dreads') {
      prims.push(Object.assign({}, crane, { r: crane.r.map(r => r + 0.008 * s), bruit: boucles(0.004 * s, 300 / s) }));
      prims.coupe = ligne;
    }
    if (style === 'ondules') {
      // volume mi-long ondulé : couvre le crâne, descend jusqu'à la nuque et à la mâchoire, mèches sur le front
      const ond = (x, y, z) => (bruit3(x * 38 / s, y * 13 / s, z * 38 / s) - 0.5) * 0.022 * s + (bruit3(x * 160 / s, y * 60 / s, z * 160 / s) - 0.5) * 0.005 * s;
      prims.push(Object.assign({}, crane, { r: [0.097 * s, 0.116 * s, 0.112 * s], c: T(0, 1.706, -0.01), bruit: ond }));
      prims.push({ t: 'e', c: T(0, 1.585, -0.07), r: [0.098 * s, 0.1 * s, 0.06 * s], bruit: ond });
      for (const sg of [-1, 1]) prims.push({ t: 'e', c: T(sg * 0.087, 1.61, -0.015), r: [0.03 * s, 0.085 * s, 0.07 * s], bruit: ond });
      prims.push({ t: 'c', a: T(-0.06, 1.79, 0.07), b: T(0.055, 1.752, 0.09), r1: 0.026 * s, r2: 0.017 * s, bruit: ond });
      // dégager le visage : une boîte devant la face retire les cheveux
      const boite = (x, y, z, c, r) => { const qx = Math.abs(x - c[0]) - r[0], qy = Math.abs(y - c[1]) - r[1], qz = Math.abs(z - c[2]) - r[2]; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0); };
      prims.coupe = (x, y, z) => -Math.min(boite(x, y, z, T(0, 1.6, 0.13), [0.062 * s, 0.125 * s, 0.1 * s]) - 0.022 * s + (bruit3(x * 70 / s, y * 70 / s, z * 70 / s) - 0.5) * 0.018 * s, boite(x, y, z, T(0, 1.4, 0.06), [0.2 * s, 0.1 * s, 0.2 * s]));
    }
    const boite = (x, y, z, c, r) => { const qx = Math.abs(x - c[0]) - r[0], qy = Math.abs(y - c[1]) - r[1], qz = Math.abs(z - c[2]) - r[2]; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0); };
    const meche = (pts, rs, bruit) => { for (let i = 0; i < pts.length - 1; i++) prims.push({ t: 'c', a: T(...pts[i]), b: T(...pts[i + 1]), r1: rs[i] * s, r2: rs[i + 1] * s, bruit, k: 0.03 * s }); };
    if (style === 'longs') {
      // longs cheveux ondulés détachés : dans le dos, par-dessus les épaules et sur le devant
      const ond = (x, y, z) => (bruit3(x * 30 / s, y * 9 / s, z * 30 / s) - 0.5) * 0.026 * s + (bruit3(x * 150 / s, y * 40 / s, z * 150 / s) - 0.5) * 0.005 * s;
      const ondDoux = (x, y, z) => ond(x, y, z) * (y > 1.66 * s ? 0.3 : 1);
      prims.push(Object.assign({}, crane, { r: [0.094 * s, 0.114 * s, 0.109 * s], c: T(0, 1.706, -0.01), bruit: ondDoux }));
      prims.push({ t: 'e', c: T(0, 1.56, -0.085), r: [0.105 * s, 0.13 * s, 0.05 * s], bruit: ond });
      const yb = 1.4 - PV.clamp(P.longueur === undefined ? 0.62 : P.longueur, 0, 1) * 0.33, ym = (1.5 + yb) / 2;
      for (let i = 0; i < 7; i++) {
        const a = -1.2 + i * 0.4, sx = Math.sin(a), cz = Math.cos(a);
        meche([[sx * 0.08, 1.68, -cz * 0.08], [sx * 0.12, 1.5, -cz * 0.1 - 0.05], [sx * 0.135, ym, -0.145], [sx * 0.13, yb, -0.14]], [0.04, 0.045, 0.042, 0.022], ond);
      }
      for (const sg of [-1, 1]) {
        if (yb < 1.36) meche([[sg * 0.085, 1.68, -0.01], [sg * 0.12, 1.52, -0.01], [sg * 0.145, 1.42, 0.035], [sg * 0.125, yb + 0.08, 0.1], [sg * 0.115, yb, 0.105]], [0.035, 0.04, 0.038, 0.032, 0.018], ond);
        else meche([[sg * 0.085, 1.68, -0.01], [sg * 0.125, 1.52, -0.02], [sg * 0.14, yb + 0.03, -0.01]], [0.035, 0.04, 0.02], ond);
        meche([[sg * 0.09, 1.68, -0.04], [sg * 0.15, 1.5, -0.06], [sg * 0.17, ym, -0.08], [sg * 0.16, yb + 0.02, -0.08]], [0.035, 0.04, 0.036, 0.02], ond);
      }
      prims.coupe = (x, y, z) => -(boite(x, y, z, T(0, 1.6, 0.13), [0.062 * s, 0.125 * s, 0.1 * s]) - 0.022 * s + (bruit3(x * 70 / s, y * 70 / s, z * 70 / s) - 0.5) * 0.018 * s);
    }
    if (style === 'queue') {
      // cheveux tirés en arrière, frange droite, queue de cheval haute
      const lisse = (x, y, z) => (bruit3(x * 140 / s, y * 22 / s, z * 140 / s) - 0.5) * 0.006 * s;
      prims.push(Object.assign({}, crane, { r: [0.093 * s, 0.114 * s, 0.108 * s], c: T(0, 1.703, -0.008), bruit: lisse }));
      prims.push({ t: 'e', c: T(0, 1.742, 0.07), r: [0.078 * s, 0.038 * s, 0.042 * s], bruit: (x, y, z) => (bruit3(x * 130 / s, y * 12 / s, z * 130 / s) - 0.5) * 0.012 * s });
      const yq = 1.56 - PV.clamp(P.longueur === undefined ? 0.55 : P.longueur, 0, 1) * 0.36;
      meche([[0, 1.775, -0.1], [0, 1.8, -0.15], [0.005, 1.68, -0.195], [0.012, (1.68 + yq) / 2, -0.18], [0.02, yq, -0.155]], [0.03, 0.042, 0.04, 0.03, 0.01], (x, y, z) => (bruit3(x * 90 / s, y * 14 / s, z * 90 / s) - 0.5) * 0.014 * s);
      prims.coupe = (x, y, z) => -Math.min(
        boite(x, y, z, T(0, 1.54, 0.13), [0.07 * s, 0.163 * s, 0.1 * s]) - 0.01 * s,
        boite(x, y, z, T(0, 1.5, 0.1), [0.2 * s, 0.155 * s, 0.14 * s]),
        boite(x, y, z, T(0, 1.45, 0.0), [0.2 * s, 0.135 * s, 0.125 * s]));
    }
    if (style === 'dreads') {
      // mèches épaisses qui tombent sur la nuque et les épaules
      for (let i = 0; i < 46; i++) {
        const a = -2.05 + (i / 45) * 4.1 + (hash3(i, 3, 7) - 0.5) * 0.1;
        const lg = 0.26 + hash3(i, 1, 2) * 0.16, ox = Math.sin(a) * 0.092, oz = -Math.cos(a) * 0.095;
        const ex = Math.sin(a) * 0.14, ez = -Math.cos(a) * 0.12 - 0.04;
        prims.push({ t: 'c', a: T(ox, 1.72, oz), b: T(ex, 1.72 - lg, ez), r1: 0.016 * s, r2: 0.013 * s, k: 0.006 * s, bruit: boucles(0.004 * s, 260 / s) });
      }
      const coupeCrane = ligne;
      prims.coupe = (x, y, z) => (y / s > 1.66 ? coupeCrane(x, y, z) : -1);
    }
    if (P.barbe === 'pleine') prims.push({ t: 'e', c: T(0, 1.615, 0.05), r: [0.07 * s, 0.05 * s, 0.06 * s], bruit: boucles(0.006 * s, 200 / s) });
    const M = mailler(prims, [], [-0.24 * s, 0.98 * s, -0.25 * s, 0.24 * s, 1.86 * s, 0.17 * s], 0.0058 * s, 0.025 * s);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(M.pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(M.nor, 3));
    // teinte : racines plus sombres, pointes plus claires (couleurs données par uniformes)
    const nv = M.pos.length / 3, aK = new Float32Array(nv), aN = new Float32Array(nv);
    for (let v = 0; v < nv; v++) {
      const y = M.pos[v * 3 + 1] / s;
      aK[v] = PV.clamp(((style === 'longs' ? 1.55 : 1.5) - y) / (style === 'longs' ? 0.35 : 0.25), 0, 1);
      aN[v] = 0.9 + 0.2 * bruit3(M.pos[v * 3] * 400, y * 90, M.pos[v * 3 + 2] * 400);
    }
    geo.setAttribute('aK', new THREE.BufferAttribute(aK, 1));
    geo.setAttribute('aN', new THREE.BufferAttribute(aN, 1));
    geo.setIndex(M.idx);
    const matC = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
    const UH = { uS: { value: s }, uCB: { value: new THREE.Color(P.couleurCheveux).convertSRGBToLinear() }, uCP: { value: new THREE.Color(P.pointes || P.couleurCheveux).convertSRGBToLinear() } };
    matC.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, UH);
      sh.vertexShader = 'varying vec3 vRP; attribute float aK; attribute float aN; uniform vec3 uCB; uniform vec3 uCP;\n' + sh.vertexShader
        .replace('#include <color_vertex>', '#include <color_vertex>\n vColor = mix(uCB, uCP, aK) * aN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n vRP = position;');
      sh.fragmentShader = 'uniform float uS; varying vec3 vRP;\nfloat hC(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }\nfloat nC(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hC(i), hC(i + vec2(1.0, 0.0)), f.x), mix(hC(i + vec2(0.0, 1.0)), hC(i + vec2(1.0, 1.0)), f.x), f.y); }\n' + sh.fragmentShader
        .replace('#include <color_fragment>', `#include <color_fragment>
          vec3 q = vRP / uS;
          float u = atan(q.x, q.z + 0.02) * 95.0;
          float st = 0.5 * nC(vec2(u, q.y * 2.5)) + 0.32 * nC(vec2(u * 2.9, q.y * 4.0)) + 0.18 * nC(vec2(u * 7.0, q.y * 6.0));
          diffuseColor.rgb *= 0.72 + 0.52 * st;`);
    };
    const m = new THREE.Mesh(geo, matC);
    m.castShadow = true;
    m.userData.longs = style === 'longs' || style === 'queue';
    m.userData.UH = UH; m.userData.MH = {};
    if (P.visiere) {
      // visière : bandeau + casquette sans dessus, visière inclinée devant
      const mv = new THREE.MeshStandardMaterial({ color: P.visiere, roughness: 0.7, side: THREE.DoubleSide }); m.userData.MH.coiffe = mv;
      const bande = new THREE.Mesh(new THREE.CylinderGeometry(0.0955 * s, 0.0975 * s, 0.036 * s, 32, 1, true), mv);
      bande.position.set(0, 1.745 * s, -0.01 * s); bande.scale.set(1, 1, 1.16); bande.rotation.x = -0.08; m.add(bande);
      const forme = new THREE.Shape(); forme.moveTo(-0.092 * s, 0);
      for (let i = 0; i <= 24; i++) { const a = Math.PI * i / 24; forme.lineTo(-Math.cos(a) * 0.092 * s, Math.sin(a) * (0.072 * s) * (0.35 + 0.65 * Math.sin(a))); }
      const geoV = new THREE.ExtrudeGeometry(forme, { depth: 0.004 * s, bevelEnabled: true, bevelSize: 0.0015 * s, bevelThickness: 0.0015 * s, bevelSegments: 2 }); geoV.rotateX(Math.PI / 2);
      const vis = new THREE.Mesh(geoV, mv); vis.position.set(0, 1.733 * s, 0.09 * s); vis.rotation.x = 0.26; vis.castShadow = true; m.add(vis);
    }
    if (P.chouchou) {
      const geoC = new THREE.TorusGeometry(0.03 * s, 0.017 * s, 10, 28), pc = geoC.attributes.position;
      for (let i = 0; i < pc.count; i++) { const f = 1 + (bruit3(pc.getX(i) * 400, pc.getY(i) * 400, pc.getZ(i) * 400) - 0.5) * 0.5; pc.setXYZ(i, pc.getX(i) * f, pc.getY(i) * f, pc.getZ(i) * f); }
      geoC.computeVertexNormals();
      const ch = new THREE.Mesh(geoC, m.userData.MH.chouchou = new THREE.MeshStandardMaterial({ color: P.chouchou, roughness: 0.8 }));
      ch.position.set(0, 1.79 * s, -0.125 * s); ch.lookAt(new THREE.Vector3(0, 1.85 * s, -0.25 * s)); ch.castShadow = true; m.add(ch);
    }
    if (P.bandeau) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.093 * s, 0.095 * s, 0.032 * s, 24, 1, true), m.userData.MH.coiffe = new THREE.MeshStandardMaterial({ color: P.bandeau, roughness: 0.85, side: THREE.DoubleSide }));
      b.position.set(0, 1.735 * s, -0.008 * s); b.scale.set(0.97, 1, 1.1); b.rotation.x = -0.12; m.add(b);
    }
    return m;
  }

  // raquette (manche dans la main, tamis vers +y)
  function creerRaquette(couleurCadre) {
    const raq = new THREE.Group();
    const cadre = new THREE.MeshStandardMaterial({ color: couleurCadre || '#22262E', roughness: 0.3, metalness: 0.25 });
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.019, 0.2, 8), new THREE.MeshStandardMaterial({ color: '#F0F0EE', roughness: 0.85 }));
    grip.position.y = 0.02; raq.add(grip);
    for (const sg of [-1, 1]) {
      const a = new THREE.Vector3(0, 0.12, 0), b = new THREE.Vector3(sg * 0.075, 0.27, 0), d = b.clone().sub(a);
      const barre = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, d.length(), 6), cadre);
      barre.position.copy(a).add(b).multiplyScalar(0.5); barre.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()); raq.add(barre);
    }
    const tamis = new THREE.Mesh(new THREE.TorusGeometry(0.112, 0.011, 6, 30), cadre); tamis.scale.set(1, 1.42, 1); tamis.position.y = 0.43; raq.add(tamis);
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const gc = cv.getContext('2d'); gc.strokeStyle = 'rgba(245,245,240,0.85)';
    for (let i = 2; i < 64; i += 4) { gc.beginPath(); gc.moveTo(i, 0); gc.lineTo(i, 64); gc.stroke(); gc.beginPath(); gc.moveTo(0, i); gc.lineTo(64, i); gc.stroke(); }
    const cordage = new THREE.Mesh(new THREE.CircleGeometry(0.106, 24), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
    cordage.scale.set(1, 1.42, 1); cordage.position.y = 0.43; raq.add(cordage);
    raq.traverse(o => { if (o.isMesh && o !== cordage) o.castShadow = true; });
    return raq;
  }

  // mélange de deux poses de GESTES
  function melangePose(a, b, k) {
    if (k <= 0) return a; if (k >= 1) return b;
    return [a[0], a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, vDir(a[3], b[3], k), vDir(a[4], b[4], k), vDir(a[5], b[5], k), vDir(a[6], b[6], k), vDir(a[7], b[7], k), vDir(a[8], b[8], k)];
  }
  const PV2 = window.THREE ? { lat: new THREE.Vector3(), haut: new THREE.Vector3(), q: new THREE.Quaternion(), qB: new THREE.Quaternion(), d: new THREE.Vector3(), m: new THREE.Matrix4(), x: new THREE.Vector3(), z: new THREE.Vector3() } : null;

  // posture complète du personnage à chaque image (jambes, buste, bras, raquette, tête)
  function animerPerso(h, j, course, dt, regard) {
    const B = h.B, R = h.repos;
    for (const o of h.liste) o.quaternion.identity();
    const p = j.phase, k = course;
    // ---- jambes ----
    const flex = j.prete ? 0.42 : 0.18 + 0.12 * (1 - k);
    const hanche = {}, genou = {}, ecart = {};
    for (const sg of [-1, 1]) {
      const ph = sg === 1 ? p : p + Math.PI;
      hanche[sg] = -Math.sin(ph) * 0.75 * k - flex * 0.6;
      genou[sg] = flex + Math.max(0, Math.cos(ph)) * 1.0 * k;
      ecart[sg] = j.prete ? sg * 0.1 : 0;
    }
    let dy = 0;
    const ks = (horloge - j.split) / 0.34;
    if (ks >= 0 && ks < 1) {
      const saut = Math.sin(Math.PI * Math.min(1, ks * 1.4));
      dy += Math.max(0, saut) * 0.07 - (ks > 0.7 ? (1 - ks) * 0.12 : 0);
      for (const sg of [-1, 1]) ecart[sg] = sg * 0.14 * Math.max(0, saut);
    }
    // ---- geste du haut du corps ----
    const f = j.frappe;
    let tf = -1;
    if (f) { tf = (horloge - f.t) / f.d; if (tf > 1) { j.frappe = null; tf = -1; } }
    let pose = GESTES.garde[0];
    let tangage = 0.12 * k + (j.prete ? 0.2 : 0);
    if (tf < 0 || tf > 1) {
      // en courant : bras qui balancent, raquette tenue devant
      const wc = Math.max(0, Math.min(1, (k - 0.2) / 0.4));
      if (wc > 0) {
        const sp = Math.sin(p);
        const run = [0, 0, 0.12, [-0.3, -0.85, 0.2 + sp * 0.35], [-0.1, 0.1, 1], [0.25, -0.85, -sp * 0.6], [0.05, 0.2 - sp * 0.2, 1], [-0.15, 0.55, 0.8], [1, 0, 0]];
        pose = melangePose(pose, run, wc);
      }
      // routine du serveur : il fait rebondir la balle de la main gauche
      if (j.rebond !== false && j.rebond !== undefined) {
        const r = ((horloge - j.rebond) / 0.48) % 1, c = Math.cos(r * Math.PI * 2);
        pose = [0, 0, 0.34, [-0.3, -0.92, 0.2], [-0.15, -0.55, 0.8], [0.18, -0.8, 0.55], [0.05, -0.5 - 0.35 * c, 0.75], [-0.1, -0.35, 0.95], [1, 0, 0]];
        tangage = 0;
      }
      // après le point : poing serré ou tête basse
      if (j.celeb) {
        const kc = (horloge - j.celeb.t) / 1.3;
        if (kc > 1 || kc < 0) j.celeb = null;
        else {
          const e = Math.sin(Math.PI * Math.min(1, kc * 1.15));
          let cible = GESTES[j.celeb.type][0];
          if (j.celeb.type === 'poing') { const sec = Math.sin(kc * 18) * 0.15; cible = cible.slice(); cible[6] = [0.1 + sec, 0.95, 0.2]; }
          pose = melangePose(pose, cible, e);
        }
      }
    } else {
      pose = poseGeste(f.type, tf);
      if (f.type === 'coup' || f.type === 'revers') dy -= (f.type === 'coup' ? 0.05 : 0.06) * Math.sin(Math.PI * Math.min(1, tf * 1.2));
      else {
        const arme = Math.min(1, tf / 0.6), fr = Math.max(0, (tf - 0.6) / 0.4), e = 1 - Math.pow(1 - fr, 3);
        const flexS = Math.sin(Math.PI * arme) * 0.5 * (1 - e);
        for (const sg of [-1, 1]) { hanche[sg] -= flexS * 0.6; genou[sg] += flexS; }
        dy += Math.sin(Math.PI * Math.min(1, fr * 1.6)) * 0.1;
      }
      tangage = 0;
    }
    // bassin à la bonne hauteur : le pied d'appui reste au sol
    const L1 = R.cuisseG[1] - R.genouG[1], L2 = R.genouG[1] - R.chevilleG[1];
    let haut = 0;
    for (const sg of [-1, 1]) haut = Math.max(haut, L1 * Math.cos(hanche[sg]) * Math.cos(ecart[sg]) + L2 * Math.cos(hanche[sg] + genou[sg]));
    B.hanches.position.set(h.reposH.x, h.reposH.y - (L1 + L2 - haut) + dy, h.reposH.z);
    for (const [cote, sg] of [['D', -1], ['G', 1]]) {
      B['cuisse' + cote].rotation.set(hanche[sg], 0, ecart[sg]);
      B['genou' + cote].rotation.set(genou[sg], 0, 0);
      B['cheville' + cote].rotation.set(-(hanche[sg] + genou[sg]) * 0.85, 0, -ecart[sg]);
    }
    // ---- buste et bras ----
    h.racine.updateWorldMatrix(true, true);
    const qRac = h.racine.getWorldQuaternion(PV2.q);
    const vHaut = PV2.haut.set(0, 1, 0).applyQuaternion(qRac), lat = PV2.lat.set(1, 0, 0).applyQuaternion(qRac);
    tournerMonde(B.dos, lat, pose[2] + tangage);
    tournerMonde(B.dos, vHaut, pose[1] * 0.45);
    tournerMonde(B.dos2, vHaut, pose[1] * 0.55 - Math.sin(p) * 0.14 * k);
    const qBuste = PV2.qB.setFromAxisAngle(HQ.Y, pose[1]).premultiply(qRac);
    const dir = d => new THREE.Vector3(d[0], d[1], d[2]).normalize().applyQuaternion(qBuste);
    viser(B.brasD, B.avantD, dir(pose[3]), 1);
    viser(B.avantD, B.mainD, dir(pose[4]), 1);
    viser(B.brasG, B.avantG, dir(pose[5]), 1);
    viser(B.avantG, B.mainG, dir(pose[6]), 1);
    // ---- raquette ----
    const yR = dir(pose[7]), indice = dir(pose[8]);
    const zR = indice.sub(yR.clone().multiplyScalar(indice.dot(yR))).normalize(), xR = PV2.x.crossVectors(yR, zR);
    h.raq.quaternion.setFromRotationMatrix(PV2.m.makeBasis(xR, yR, zR));
    B.mainD.updateWorldMatrix(true, false);
    B.mainD.getWorldPosition(h.raq.position);
    const avant = dir(pose[4]);
    h.raq.position.addScaledVector(avant, 0.06).addScaledVector(yR, -0.05);
    // ---- tête : suit la balle ----
    if (regard) tournerMonde(B.cou, vHaut, regard * 0.8);
    if (j.celeb && j.celeb.type === 'abattu') tournerMonde(B.tete, lat, 0.35);
    if (h.apres) h.apres(); // modèles Seed3D : recopie du squelette fantôme sur le vrai squelette
    if (B.queue) balancerQueue(h, B.queue, (typeof pause !== 'undefined' && pause) ? 0 : dt * (typeof vitesse !== 'undefined' ? vitesse : 1));
  }

  // queue de cheval : pendule amorti, entraîné par les accélérations de la tête et par la gravité
  const PQ = window.THREE ? { p: new THREE.Vector3(), a: new THREE.Vector3(), g: new THREE.Vector3(), q: new THREE.Quaternion() } : null;
  function balancerQueue(h, os, dt) {
    const e = h.queueEtat || (h.queueEtat = { ax: 0, az: 0, vx: 0, vz: 0, pos: null, vit: new THREE.Vector3(), init: false });
    os.updateWorldMatrix(true, false);
    const pos = os.getWorldPosition(PQ.p);
    if (!e.init || dt <= 0) { e.pos = pos.clone(); e.vit.set(0, 0, 0); e.init = true; os.quaternion.setFromEuler(new THREE.Euler(e.ax, 0, e.az)); return; }
    const pas = Math.min(dt, 0.05);
    const v = pos.clone().sub(e.pos).divideScalar(pas);
    const acc = PQ.a.copy(v).sub(e.vit).divideScalar(pas);
    e.vit.copy(v); e.pos.copy(pos);
    acc.clampLength(0, 40);
    // repère de la tête (parent de l'os) : accélération et gravité ramenées dans ce repère
    const qi = os.parent.getWorldQuaternion(PQ.q).invert();
    acc.applyQuaternion(qi);
    const g = PQ.g.set(0, -1, 0).applyQuaternion(qi);
    const L = 0.3, K = 9.81 / L, D = 3.2;
    const cx = Math.atan2(-g.z, -g.y), cz = Math.atan2(g.x, -g.y);
    const n = 3, d = pas / n;
    for (let i = 0; i < n; i++) {
      e.vx += (K * (cx - e.ax) - D * e.vx + acc.z / L * 0.6) * d;
      e.vz += (K * (cz - e.az) - D * e.vz - acc.x / L * 0.6) * d;
      e.ax = PV.clamp(e.ax + e.vx * d, -1.1, 1.1); e.az = PV.clamp(e.az + e.vz * d, -1.1, 1.1);
    }
    os.quaternion.setFromEuler(new THREE.Euler(e.ax, 0, e.az));
  }
