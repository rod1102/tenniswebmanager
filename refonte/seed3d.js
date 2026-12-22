// Personnages Seed3D (5 modèles fournis par l'utilisateur, 2026-12-22) branchés sur l'animation
// du site (animerPerso) et recolorables par zones.
//  - Zones : chaque pixel est classé d'après sa couleur (peau, cheveux, marine, couleur principale,
//    blanc, accent) et sa hauteur sur le corps au repos (chaussures en bas, bandeau en haut, poignets
//    au bout des bras...), puis recoloré en gardant l'ombrage d'origine.
//  - Mouvement : un squelette « fantôme » aux conventions du générateur (axes alignés, rotations
//    nulles au repos) est animé par animerPerso ; ses rotations sont recopiées sur le vrai squelette.
(function () {
  // [couleur sRGB, classe] — 0 peau, 1 cheveux, 2 marine, 3 principale, 4 blanc, 5 accent, 6 principale claire, 7 autre (inchangé)
  // seuils : hauteurs relatives (0 = pieds, 1 = haut du modèle) ; poignet = écart horizontal relatif
  // zones : réglages proposés pour ce modèle ; blancHaut : le blanc du buste est la couleur du haut
  const MODELES = {
    'joueur-classique': {
      type: 'joueur', nom: 'Maillot et short', url: '/modeles/joueur-classique.glb', H: 1.86,
      refs: [['#924c28', 0], ['#492e2a', 0], ['#0c0415', 1], ['#011346', 2], ['#041c6d', 2], ['#131a31', 2], ['#0457fa', 3], ['#1551c8', 3], ['#0e339c', 3],
        ['#f7f9fa', 4], ['#a7b0c6', 4], ['#e5f339', 5], ['#4f8ff0', 6], ['#4f5287', 7], ['#795359', 7], ['#593f54', 7]],
      seuils: { sol: 0.072, mollet: 0.17, genou: 0.3, taille: 0.53, epaule: 0.62, front: 0.915, poignet: 0.22 },
      defaut: { peau: '#924c28', cheveux: '#0c0415', c1: '#0457fa', c2: '#011346', bas: '#011346', chaussettes: '#f7f9fa', chaussures: '#f7f9fa', bandeau: '#f7f9fa', poignets: '#f7f9fa' }
    },
    'joueur-dreads': {
      type: 'joueur', nom: 'Dreadlocks et débardeur', url: '/modeles/joueur-dreads.glb', H: 1.86,
      refs: [['#a1592c', 0], ['#5b3f31', 0], ['#110213', 1], ['#2f2426', 1], ['#03194d', 2], ['#0e2d7c', 2], ['#015ff9', 3], ['#0553d3', 3], ['#083fae', 3], ['#3d8fee', 6],
        ['#fbfcfc', 4], ['#c1ccdb', 4], ['#9f9c95', 4], ['#cff02f', 5], ['#495589', 7], ['#765e60', 7]],
      seuils: { sol: 0.072, mollet: 0.17, genou: 0.3, taille: 0.53, epaule: 0.62, front: 0.915, poignet: 0.22 },
      defaut: { peau: '#a1592c', cheveux: '#110213', c1: '#015ff9', c2: '#03194d', bas: '#03194d', chaussettes: '#fbfcfc', chaussures: '#fbfcfc', bandeau: '#fbfcfc', poignets: '#fbfcfc' }
    },
    'joueur-attaches': {
      type: 'joueur', nom: 'Cheveux attachés et débardeur blanc', url: '/modeles/joueur-attaches.glb', H: 1.86, blancHaut: true,
      refs: [['#d38240', 0], ['#bb6e33', 0], ['#eaa971', 0], ['#915d37', 0], ['#020101', 1], ['#27191a', 1], ['#593b2c', 1], ['#051e5b', 2], ['#03174d', 2], ['#051136', 2], ['#343951', 2],
        ['#fdfdfd', 4], ['#e2ded7', 4], ['#9da1a9', 4], ['#dffb12', 5], ['#616a7c', 7]],
      seuils: { sol: 0.072, mollet: 0.17, genou: 0.3, taille: 0.53, epaule: 0.62, front: 0.915, poignet: 0.18 },
      zones: ['peau', 'cheveux', 'c1', 'c2', 'bas', 'chaussettes', 'chaussures', 'poignets'],
      defaut: { peau: '#d38240', cheveux: '#020101', c1: '#fdfdfd', c2: '#051e5b', bas: '#051e5b', chaussettes: '#fdfdfd', chaussures: '#fdfdfd', bandeau: '#fdfdfd', poignets: '#fdfdfd' }
    },
    'joueuse-classique': {
      type: 'joueuse', nom: 'Chignon, haut et jupe plissée', url: '/modeles/joueuse-classique.glb', H: 1.78,
      refs: [['#f8a473', 0], ['#f8c48d', 0], ['#bc8a7f', 0], ['#8c5b57', 0], ['#2e0722', 1], ['#4a1c29', 1], ['#743130', 1], ['#02124b', 2], ['#020d40', 2], ['#030a34', 2], ['#0d2150', 2],
        ['#fa664f', 3], ['#fdfcfb', 4], ['#f4dfcd', 4], ['#e52840', 5], ['#09071a', 7]],
      seuils: { sol: 0.07, mollet: 0.17, genou: 0.3, taille: 0.57, epaule: 0.62, front: 0.88, poignet: 0.22 },
      defaut: { peau: '#f8a473', cheveux: '#2e0722', c1: '#fa664f', c2: '#02124b', bas: '#02124b', chaussettes: '#fdfcfb', chaussures: '#e52840', bandeau: '#fdfcfb', poignets: '#fdfcfb' }
    },
    'joueuse-dreads': {
      type: 'joueuse', nom: 'Dreadlocks, débardeur et short', url: '/modeles/joueuse-dreads.glb', H: 1.78,
      refs: [['#faa577', 0], ['#faaa7c', 0], ['#f1b4a0', 0], ['#e29072', 0], ['#efd0c6', 0], ['#511d1f', 1], ['#6a3e3d', 1], ['#8f5a52', 1], ['#061b50', 2], ['#fc7a63', 3], ['#c66b5b', 0],
        ['#fefdfd', 4], ['#e9e7e7', 4], ['#e12325', 5], ['#fdde94', 5], ['#9b97a0', 7]],
      seuils: { sol: 0.07, mollet: 0.17, genou: 0.3, taille: 0.57, epaule: 0.62, front: 0.88, poignet: 0.22 },
      defaut: { peau: '#faa577', cheveux: '#511d1f', c1: '#fc7a63', c2: '#061b50', bas: '#061b50', chaussettes: '#fefdfd', chaussures: '#fefdfd', bandeau: '#fefdfd', poignets: '#fefdfd' }
    }
  };
  const PAR_TYPE = { joueur: ['joueur-classique', 'joueur-dreads', 'joueur-attaches'], joueuse: ['joueuse-classique', 'joueuse-dreads'] };
  const ZONES = ['peau', 'cheveux', 'c1', 'c2', 'bas', 'chaussettes', 'chaussures', 'bandeau', 'poignets'];
  const lin = c => new THREE.Color(c).convertSRGBToLinear();

  function shaderZones(mat, M, U) {
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRepos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRepos = position;');
      const n = M.refs.length;
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vRepos;
uniform vec3 uRef[${n}]; uniform float uCls[${n}]; uniform float uH; uniform float uY0; uniform float uDebug; uniform float uBlancHaut;
uniform vec4 uS1; uniform vec3 uS2;
uniform vec3 uZpeau, uZcheveux, uZc1, uZc2, uZbas, uZchaussettes, uZchaussures, uZbandeau, uZpoignets;
float lumi(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }`)
        .replace('#include <map_fragment>', `#include <map_fragment>
{
  vec3 L = diffuseColor.rgb, S = pow(max(L, vec3(0.0)), vec3(1.0 / 2.2));
  float bd = 9.0, cls = 7.0; vec3 ref = S;
  for (int i = 0; i < ${n}; i++) { vec3 d = S - uRef[i]; float e = dot(d, d); if (e < bd) { bd = e; cls = uCls[i]; ref = uRef[i]; } }
  float t = (vRepos.y - uY0) / uH, ax = abs(vRepos.x) / uH, fz = vRepos.z / uH;
  // uS1 = (sol, mollet, genou, taille) ; uS2 = (épaule, front, poignet)
  vec3 cible = vec3(-1.0); float zone = -1.0;
  if (t < uS1.x && cls != 0.0) { cible = uZchaussures; zone = 6.0; }
  else if (cls == 0.0) { cible = uZpeau; zone = 0.0; }
  else if (cls == 1.0) { if (t > uS2.y - 0.07 && !(fz > 0.02 && t < uS2.y)) { cible = uZcheveux; zone = 1.0; } }
  else if (cls == 4.0) {
    if (t > uS2.y - 0.008) { cible = uZbandeau; zone = 7.0; }
    else if (t < uS1.y) { cible = uZchaussettes; zone = 5.0; }
    else if (ax > uS2.z && t < uS2.x) { cible = uZpoignets; zone = 8.0; }
    else if (uBlancHaut > 0.5 && t > uS1.w) { cible = uZc1; zone = 2.0; }
  }
  else if (cls == 2.0 || cls == 3.0 || cls == 5.0 || cls == 6.0) {
    if (t > uS1.w) {
      if (cls == 3.0) { cible = uZc1; zone = 2.0; }
      else if (cls == 6.0) { cible = mix(uZc1, vec3(1.0), 0.35); zone = 2.0; }
      else if (cls == 2.0) { cible = uZc2; zone = 3.0; }
    } else if (t > uS1.z) {
      if (cls == 2.0) { cible = uZbas; zone = 4.0; }
      else if (cls == 3.0 || cls == 6.0) { cible = uZc1; zone = 2.0; }
      else { cible = uZc2; zone = 3.0; }
    }
  }
  if (uDebug > 0.5) {
    vec3 P[9]; P[0] = vec3(1.0,0.75,0.6); P[1] = vec3(0.4,0.2,0.05); P[2] = vec3(1.0,0.0,0.0); P[3] = vec3(1.0,0.9,0.0); P[4] = vec3(0.0,0.3,1.0);
    P[5] = vec3(0.0,1.0,1.0); P[6] = vec3(0.0,0.8,0.0); P[7] = vec3(1.0,0.0,1.0); P[8] = vec3(0.5,0.0,1.0);
    diffuseColor.rgb = zone < 0.0 ? vec3(0.15) : P[int(zone + 0.5)];
  } else if (zone >= 0.0) {
    vec3 R = pow(ref, vec3(2.2));
    float k = clamp(lumi(L) / max(lumi(R), 0.004), 0.0, 2.2);
    k = pow(k, 0.75);
    diffuseColor.rgb = cible * k;
  }
}`);
    };
    mat.needsUpdate = true;
  }

  // squelette fantôme : mêmes noms et même parenté que le générateur (construirePerso)
  const CORRESP = { hanches: 'Hips', dos: 'Spine1', dos2: 'Spine2', cou: 'Neck', tete: 'Head',
    brasD: 'RightArm', avantD: 'RightForeArm', mainD: 'RightHand', brasG: 'LeftArm', avantG: 'LeftForeArm', mainG: 'LeftHand',
    cuisseD: 'RightUpLeg', genouD: 'RightLeg', chevilleD: 'RightFoot', orteilsD: 'RightToeBase', cuisseG: 'LeftUpLeg', genouG: 'LeftLeg', chevilleG: 'LeftFoot', orteilsG: 'LeftToeBase' };
  const PARENT = { dos: 'hanches', dos2: 'dos', cou: 'dos2', tete: 'cou', teteFin: 'tete',
    brasD: 'dos2', avantD: 'brasD', mainD: 'avantD', mainFinD: 'mainD', brasG: 'dos2', avantG: 'brasG', mainG: 'avantG', mainFinG: 'mainG',
    cuisseD: 'hanches', genouD: 'cuisseD', chevilleD: 'genouD', orteilsD: 'chevilleD', cuisseG: 'hanches', genouG: 'cuisseG', chevilleG: 'genouG', orteilsG: 'chevilleG' };

  const cache = {};
  function chargerGLB(url) {
    if (!cache[url]) cache[url] = new Promise((ok, ko) => new THREE.GLTFLoader().load(url, ok, undefined, ko));
    return cache[url];
  }

  // id : clé de MODELES, ou 'joueur' / 'joueuse' (modèle classique) ;
  // couleurs : { peau, cheveux, c1, c2, bas, chaussettes, chaussures, bandeau, poignets } (sRGB)
  async function construireSeed(id, couleurs) {
    const M = MODELES[id] || MODELES[PAR_TYPE[id] ? PAR_TYPE[id][0] : 'joueur-classique'];
    const gltf = await chargerGLB(M.url);
    const scene = THREE.SkeletonUtils ? THREE.SkeletonUtils.clone(gltf.scene) : gltf.scene.clone(true);
    const racine = new THREE.Group(); racine.add(scene);
    let maillage = null; const vrais = {};
    scene.traverse(o => { if (o.isSkinnedMesh) maillage = o; if (o.isBone) vrais[o.name] = o; });
    // mise à l'échelle automatique (certains modèles sont en centimètres)
    racine.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(scene);
    scene.scale.multiplyScalar(M.H / Math.max(0.01, bb.max.y - bb.min.y));
    racine.updateMatrixWorld(true);
    maillage.geometry.computeBoundingBox();
    const gb = maillage.geometry.boundingBox;
    maillage.castShadow = true; maillage.receiveShadow = false; maillage.frustumCulled = false;
    const mat = maillage.material.clone(); maillage.material = mat;
    mat.roughness = 0.75; mat.metalness = 0;
    const U = { uRef: { value: M.refs.map(r => new THREE.Color(r[0])) }, uCls: { value: M.refs.map(r => r[1]) }, uH: { value: gb.max.y - gb.min.y }, uY0: { value: gb.min.y }, uDebug: { value: 0 }, uBlancHaut: { value: M.blancHaut ? 1 : 0 },
      uS1: { value: new THREE.Vector4(M.seuils.sol, M.seuils.mollet, M.seuils.genou, M.seuils.taille) }, uS2: { value: new THREE.Vector3(M.seuils.epaule, M.seuils.front, M.seuils.poignet) } };
    for (const z of ZONES) U['uZ' + z] = { value: lin((couleurs && couleurs[z]) || M.defaut[z]) };
    shaderZones(mat, M, U);
    // ---- fantôme ----
    const inv = new THREE.Matrix4().copy(racine.matrixWorld).invert();
    const posR = n => { const v = new THREE.Vector3(); vrais[n].getWorldPosition(v); return v.applyMatrix4(inv); };
    const R = {};
    for (const [g, v] of Object.entries(CORRESP)) R[g] = posR(v).toArray();
    R.teteFin = [R.tete[0], R.tete[1] + 0.22, R.tete[2]];
    for (const c of ['D', 'G']) {
      const a = new THREE.Vector3(...R['avant' + c]), m = new THREE.Vector3(...R['main' + c]);
      R['mainFin' + c] = m.clone().add(m.clone().sub(a).normalize().multiplyScalar(0.09)).toArray();
    }
    const os = {};
    for (const n of Object.keys(R)) { os[n] = new THREE.Bone(); os[n].name = 'f_' + n; }
    for (const n of Object.keys(R)) {
      const p = PARENT[n], v = new THREE.Vector3(...R[n]);
      if (p) { v.sub(new THREE.Vector3(...R[p])); os[p].add(os[n]); } else racine.add(os[n]);
      os[n].position.copy(v);
    }
    // repos du vrai squelette (dans le repère de la racine)
    const hips = vrais.Hips, parentHips = hips.parent;
    const qRacInv = new THREE.Quaternion(); racine.getWorldQuaternion(qRacInv).invert();
    const repos = new Map();
    const ordre = []; hips.traverse(o => { if (o.isBone) ordre.push(o); });
    for (const o of ordre) { const q = new THREE.Quaternion(); o.getWorldQuaternion(q); repos.set(o, { qR: qRacInv.clone().multiply(q), qL: o.quaternion.clone() }); }
    const qParentHips = new THREE.Quaternion(); parentHips.getWorldQuaternion(qParentHips); qParentHips.premultiply(qRacInv);
    const matParentHipsInv = new THREE.Matrix4().multiplyMatrices(inv, parentHips.matrixWorld).invert();
    const inverseCorresp = {}; for (const [g, v] of Object.entries(CORRESP)) inverseCorresp[v] = g;
    const qG = new THREE.Quaternion(), qTmp = new THREE.Quaternion(), courant = new Map();
    // recopie : rotation du fantôme (repère racine) × repos du vrai os
    function apres() {
      const qRac = racine.getWorldQuaternion(new THREE.Quaternion()).invert();
      for (const o of ordre) {
        const pQ = o === hips ? qParentHips : courant.get(o.parent);
        const g = inverseCorresp[o.name];
        let qR;
        if (g) {
          os[g].getWorldQuaternion(qG); qG.premultiply(qRac);
          qR = qG.clone().multiply(repos.get(o).qR);
          o.quaternion.copy(qTmp.copy(pQ).invert().multiply(qR));
        } else {
          o.quaternion.copy(repos.get(o).qL);
          qR = pQ.clone().multiply(o.quaternion);
        }
        courant.set(o, qR);
      }
      hips.position.copy(os.hanches.position).applyMatrix4(matParentHipsInv);
    }
    const Uc1 = U.uZc1;
    const h = { racine, corps: maillage, B: os, liste: Object.values(os), repos: R, U: { uC1: Uc1 }, UZ: U, reposH: os.hanches.position.clone(), apres, seed: true,
      colorer(c) { for (const z of ZONES) if (c[z]) U['uZ' + z].value.copy(lin(c[z])); } };
    return h;
  }
  window.SEED3D = { MODELES, PAR_TYPE, ZONES, construireSeed, zonesDe: id => (MODELES[id] && MODELES[id].zones) || ZONES };
})();
