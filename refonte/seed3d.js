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
  // pack de 6 modèles GLB (2026-12-22) — Aurore, Hana et Yorkovich sont des personnages précis : réservés (pas proposés à tous)
  Object.assign(MODELES, {
    'joueur-tshirt': {
      type: 'joueur', nom: 'T-shirt blanc et short', url: '/modeles/joueur-tshirt.glb', H: 1.86, blancHaut: true,
      refs: [['#c87a39', 0], ['#d58949', 0], ['#b1682e', 0], ['#f0a974', 0], ['#826046', 0], ['#0a0504', 1], ['#4a3831', 1], ['#0e2253', 2], ['#0a173e', 2], ['#475168', 2],
        ['#fefefe', 4], ['#e9e4d5', 4], ['#bfb8b1', 4], ['#83878d', 4], ['#ddfc11', 5], ['#e8f56e', 5]],
      seuils: { sol: 0.072, mollet: 0.17, genou: 0.3, taille: 0.53, epaule: 0.62, front: 0.915, poignet: 0.18 },
      zones: ['peau', 'cheveux', 'c1', 'c2', 'bas', 'chaussettes', 'chaussures', 'poignets'],
      defaut: { peau: '#c87a39', cheveux: '#0a0504', c1: '#fefefe', c2: '#0e2253', bas: '#0e2253', chaussettes: '#fefefe', chaussures: '#fefefe', bandeau: '#fefefe', poignets: '#fefefe' }
    },
    'joueuse-jupe': {
      type: 'joueuse', nom: 'Débardeur blanc et jupe', url: '/modeles/joueuse-jupe.glb', H: 1.78, blancHaut: true,
      refs: [['#e5954f', 0], ['#d5843e', 0], ['#f1ae75', 0], ['#a96c34', 0], ['#060505', 1], ['#3b312e', 1], ['#615752', 1], ['#1e2e62', 2], ['#050929', 2], ['#061340', 2], ['#122352', 2],
        ['#fdfdfb', 4], ['#dad4c6', 4], ['#8c9095', 4], ['#e1fd0d', 5], ['#e6f562', 5]],
      seuils: { sol: 0.07, mollet: 0.17, genou: 0.3, taille: 0.57, epaule: 0.62, front: 0.88, poignet: 0.18 },
      zones: ['peau', 'cheveux', 'c1', 'c2', 'bas', 'chaussettes', 'chaussures', 'poignets'],
      defaut: { peau: '#e5954f', cheveux: '#060505', c1: '#fdfdfb', c2: '#1e2e62', bas: '#1e2e62', chaussettes: '#fdfdfb', chaussures: '#fdfdfb', bandeau: '#fdfdfb', poignets: '#fdfdfb' }
    },
    'joueuse-short': {
      type: 'joueuse', nom: 'Débardeur blanc et short', url: '/modeles/joueuse-short.glb', H: 1.78, blancHaut: true,
      refs: [['#e99a51', 0], ['#efa35d', 0], ['#dc8e48', 0], ['#efb882', 0], ['#c27a38', 0], ['#aa8f6c', 0], ['#876443', 0], ['#0f0a08', 1], ['#473427', 1], ['#5c585b', 1], ['#15244c', 2],
        ['#fdfefd', 4], ['#e8e3cb', 4], ['#acaeb1', 4], ['#e4fd20', 5], ['#edfa60', 5]],
      seuils: { sol: 0.07, mollet: 0.17, genou: 0.3, taille: 0.57, epaule: 0.62, front: 0.88, poignet: 0.18 },
      zones: ['peau', 'cheveux', 'c1', 'c2', 'bas', 'chaussettes', 'chaussures', 'poignets'],
      defaut: { peau: '#e99a51', cheveux: '#0f0a08', c1: '#fdfefd', c2: '#15244c', bas: '#15244c', chaussettes: '#fdfefd', chaussures: '#fdfefd', bandeau: '#fdfefd', poignets: '#fdfefd' }
    },
    'joueuse-aurore': {
      type: 'joueuse', nom: 'Aurore Lullaby', reserve: true, url: '/modeles/joueuse-aurore.glb', H: 1.78, blancHaut: true, blancBas: true, cheveuxPartout: true,
      refs: [['#feb27d', 0], ['#fcab73', 0], ['#fdba89', 0], ['#f6a169', 0], ['#f3c4a1', 0], ['#dbac8e', 0], ['#dd905e', 0], ['#be540f', 1], ['#d26b1d', 1], ['#dd8036', 1], ['#982c0c', 1],
        ['#fdfdfe', 4], ['#f0e8e3', 4], ['#edd5c5', 4], ['#abe6f9', 5], ['#916453', 7]],
      seuils: { sol: 0.07, mollet: 0.17, genou: 0.3, taille: 0.57, epaule: 0.62, front: 0.88, poignet: 0.18 },
      defaut: { peau: '#feb27d', cheveux: '#be540f', c1: '#fdfdfe', c2: '#fdfdfe', bas: '#fdfdfe', chaussettes: '#fdfdfe', chaussures: '#fdfdfe', bandeau: '#abe6f9', poignets: '#fdfdfe' }
    },
    'joueuse-hana': {
      type: 'joueuse', nom: 'Hana Tsukino', reserve: true, url: '/modeles/joueuse-hana.glb', H: 1.78, cheveuxPartout: true,
      refs: [['#feb981', 0], ['#fdae75', 0], ['#ed9a67', 0], ['#f4bd9b', 0], ['#d67f48', 0], ['#b5857e', 0], ['#2b130f', 1], ['#5b332f', 1], ['#925554', 1], ['#fc3e7f', 3], ['#ef5f7e', 3],
        ['#f8789f', 6], ['#f897ba', 6], ['#fdfcfc', 4], ['#fae6e8', 4], ['#f3c8cb', 4]],
      seuils: { sol: 0.07, mollet: 0.17, genou: 0.3, taille: 0.57, epaule: 0.62, front: 0.88, poignet: 0.18 },
      defaut: { peau: '#feb981', cheveux: '#2b130f', c1: '#fc3e7f', c2: '#fc3e7f', bas: '#fc3e7f', chaussettes: '#fdfcfc', chaussures: '#fdfcfc', bandeau: '#fdfcfc', poignets: '#fc3e7f' }
    },
    'joueur-yorkovich': {
      type: 'joueur', nom: 'Sergey Yorkovich', reserve: true, url: '/modeles/joueur-yorkovich.glb', H: 1.86, cheveuxPartout: true,
      refs: [['#c20103', 1], ['#e50102', 1], ['#f20102', 1], ['#a40103', 1], ['#8a0103', 1], ['#cc1b29', 1], ['#ec8f52', 0], ['#e25755', 0], ['#fc0a87', 3], ['#ec087a', 3], ['#db0d51', 3],
        ['#f9cee3', 4], ['#4068b6', 7]],
      seuils: { sol: 0.072, mollet: 0.17, genou: 0.3, taille: 0.53, epaule: 0.62, front: 0.915, poignet: 0.18 },
      defaut: { peau: '#ec8f52', cheveux: '#c20103', c1: '#fc0a87', c2: '#fc0a87', bas: '#fc0a87', chaussettes: '#fc0a87', chaussures: '#fc0a87', bandeau: '#f9cee3', poignets: '#fc0a87' }
    }
  });
  const PAR_TYPE = { joueur: ['joueur-classique', 'joueur-dreads', 'joueur-attaches', 'joueur-tshirt'], joueuse: ['joueuse-classique', 'joueuse-dreads', 'joueuse-jupe', 'joueuse-short'] };
  const ZONES = ['peau', 'cheveux', 'c1', 'c2', 'bas', 'chaussettes', 'chaussures', 'bandeau', 'poignets'];
  const lin = c => new THREE.Color(c).convertSRGBToLinear();

  // zones (indices de ZONES) : 0 peau, 1 cheveux, 2 haut, 3 détails du haut, 4 bas, 5 chaussettes, 6 chaussures, 7 bandeau, 8 poignets
  function shaderZones(mat, M, U) {
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, U);
      // position au repos, ramenée aux dimensions du maillage (fichiers en mètres, en centimètres ou compressés)
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRepos;\nuniform vec3 uC0;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRepos = position - uC0;');
      const n = M.refs.length;
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vRepos;
uniform vec3 uRef[${n}]; uniform float uCls[${n}]; uniform float uH; uniform float uDebug;
uniform vec4 uS1; uniform vec3 uS2; uniform vec3 uF;
uniform vec3 uZ[9]; uniform vec3 uO[9];
float lumi(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }`)
        .replace('#include <map_fragment>', `#include <map_fragment>
{
  vec3 L = diffuseColor.rgb, S = pow(max(L, vec3(0.0)), vec3(1.0 / 2.2));
  float bd = 9.0, cls = 7.0; vec3 ref = S;
  for (int i = 0; i < ${n}; i++) { vec3 d = S - uRef[i]; float e = dot(d, d); if (e < bd) { bd = e; cls = uCls[i]; ref = uRef[i]; } }
  float t = vRepos.y / uH, ax = abs(vRepos.x) / uH, fz = vRepos.z / uH;
  // uS1 = (sol, mollet, genou, taille) ; uS2 = (épaule, front, poignet) ; uF = (blanc du buste = haut, blanc du bas = bas, cheveux à toute hauteur)
  float zone = -1.0, clair = 0.0;
  bool tete = t > uS2.y - 0.008;
  if (t < uS1.x && cls != 0.0) zone = 6.0;
  else if (cls == 0.0) zone = 0.0;
  else if (cls == 1.0) { if (uF.z > 0.5 || (t > uS2.y - 0.07 && !(fz > 0.02 && t < uS2.y))) zone = 1.0; }
  else if (cls == 4.0) {
    if (tete) zone = 7.0;
    else if (t < uS1.y) zone = 5.0;
    else if (ax > uS2.z && t < uS2.x) zone = 8.0;
    else if (uF.x > 0.5 && t > uS1.w) zone = 2.0;
    else if (uF.y > 0.5 && t > uS1.z) zone = 4.0;
  }
  else if (cls == 5.0 && tete) zone = 7.0;
  else if (cls == 2.0 || cls == 3.0 || cls == 5.0 || cls == 6.0) {
    if (t > uS1.w) {
      if (cls == 3.0) zone = 2.0;
      else if (cls == 6.0) { zone = 2.0; clair = 0.35; }
      else if (cls == 2.0) zone = 3.0;
    } else if (t > uS1.z) {
      if (cls == 2.0) zone = 4.0;
      else if (cls == 3.0 || cls == 6.0) zone = 2.0;
      else zone = 3.0;
    }
  }
  vec3 cible = vec3(0.0); bool change = false;
  for (int i = 0; i < 9; i++) if (float(i) == zone) { cible = uZ[i]; change = distance(uZ[i], uO[i]) > 0.002; }
  if (uDebug > 0.5) {
    vec3 P[9]; P[0] = vec3(1.0,0.75,0.6); P[1] = vec3(0.4,0.2,0.05); P[2] = vec3(1.0,0.0,0.0); P[3] = vec3(1.0,0.9,0.0); P[4] = vec3(0.0,0.3,1.0);
    P[5] = vec3(0.0,1.0,1.0); P[6] = vec3(0.0,0.8,0.0); P[7] = vec3(1.0,0.0,1.0); P[8] = vec3(0.5,0.0,1.0);
    vec3 cz = vec3(0.15);
    for (int i = 0; i < 9; i++) if (float(i) == zone) cz = P[i];
    diffuseColor.rgb = cz;
  } else if (change) {
    // zone recolorée (une zone laissée à sa couleur d'origine garde exactement la texture du modèle)
    vec3 R = pow(ref, vec3(2.2));
    float k = clamp(lumi(L) / max(lumi(R), 0.004), 0.0, 2.2);
    k = pow(k, 0.75);
    diffuseColor.rgb = mix(cible, vec3(1.0), clair) * k;
  }
}`);
    };
    // un programme par palette (sinon three.js réutilise le shader d'un autre modèle, au nombre de couleurs différent)
    const cle = 'seed3d-' + M.refs.map(r => r[0] + r[1]).join('');
    mat.customProgramCacheKey = () => cle;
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
  // positions et poids des os compressés (KHR_mesh_quantization) : entiers « normalisés » que three.js r128 ne reconvertit pas
  // pour mesurer le modèle (taille, hauteur des zones) -> on les repasse en nombres à virgule une fois au chargement
  function decompresserPositions(scene) {
    scene.traverse(o => { if (o.isMesh) for (const nom of ['position', 'skinWeight']) {
      const a = o.geometry.attributes[nom];
      if (!a || !a.normalized || a.array instanceof Float32Array) continue;
      const max = a.array instanceof Int8Array ? 127 : a.array instanceof Uint8Array ? 255 : a.array instanceof Int16Array ? 32767 : 65535;
      const signe = a.array instanceof Int8Array || a.array instanceof Int16Array;
      const f = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) {
        const v = (a.isInterleavedBufferAttribute ? a.data.array[i * a.data.stride + a.offset + k] : a.array[i * a.itemSize + k]) / max;
        f[i * a.itemSize + k] = signe ? Math.max(v, -1) : v;
      }
      o.geometry.setAttribute(nom, new THREE.BufferAttribute(f, a.itemSize));
      if (nom === 'position') { o.geometry.computeBoundingBox(); o.geometry.computeBoundingSphere(); }
    } });
  }

  function chargerGLB(url) {
    if (!cache[url]) cache[url] = new Promise((ok, ko) => {
      const l = new THREE.GLTFLoader();
      if (window.MeshoptDecoder && l.setMeshoptDecoder) l.setMeshoptDecoder(window.MeshoptDecoder); // fichiers compressés (EXT_meshopt_compression)
      l.load(url, g => { decompresserPositions(g.scene); ok(g); }, undefined, ko);
    });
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
    // mesure sur les sommets réellement placés par le squelette (l'échelle peut être cachée dans les os)
    const bb = new THREE.Box3(), v = new THREE.Vector3(), pos = maillage.geometry.attributes.position;
    for (let i = 0; i < pos.count; i += 7) {
      v.fromBufferAttribute(pos, i);
      if (maillage.boneTransform) maillage.boneTransform(i, v);
      bb.expandByPoint(v.applyMatrix4(maillage.matrixWorld));
    }
    scene.scale.multiplyScalar(M.H / Math.max(0.01, bb.max.y - bb.min.y));
    racine.updateMatrixWorld(true);
    maillage.geometry.computeBoundingBox();
    const gb = maillage.geometry.boundingBox;
    maillage.castShadow = true; maillage.receiveShadow = false; maillage.frustumCulled = false;
    const mat = maillage.material.clone(); maillage.material = mat;
    mat.roughness = 0.75; mat.metalness = 0;
    const U = { uRef: { value: M.refs.map(r => new THREE.Color(r[0])) }, uCls: { value: M.refs.map(r => r[1]) }, uH: { value: gb.max.y - gb.min.y }, uC0: { value: new THREE.Vector3((gb.min.x + gb.max.x) / 2, gb.min.y, (gb.min.z + gb.max.z) / 2) }, uDebug: { value: 0 }, uF: { value: new THREE.Vector3(M.blancHaut ? 1 : 0, M.blancBas ? 1 : 0, M.cheveuxPartout ? 1 : 0) },
      uS1: { value: new THREE.Vector4(M.seuils.sol, M.seuils.mollet, M.seuils.genou, M.seuils.taille) }, uS2: { value: new THREE.Vector3(M.seuils.epaule, M.seuils.front, M.seuils.poignet) } };
    U.uZ = { value: ZONES.map(z => lin((couleurs && couleurs[z]) || M.defaut[z])) };
    U.uO = { value: ZONES.map(z => lin(M.defaut[z])) };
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
    const Uc1 = { value: U.uZ.value[2] };
    const h = { racine, corps: maillage, B: os, liste: Object.values(os), repos: R, U: { uC1: Uc1 }, UZ: U, reposH: os.hanches.position.clone(), apres, seed: true,
      colorer(c) { ZONES.forEach((z, i) => { if (c[z]) U.uZ.value[i].copy(lin(c[z])); }); } };
    return h;
  }
  window.SEED3D = { MODELES, PAR_TYPE, ZONES, construireSeed, zonesDe: id => (MODELES[id] && MODELES[id].zones) || ZONES };
})();
