import * as THREE from 'three';

// Procedural greybox-plus assets so the slice runs with zero downloads.
// Each factory matches the bible's spec and is a stand-in for the UE5 hero mesh.

export const Materials = {
  brass: () =>
    new THREE.MeshPhysicalMaterial({ color: 0xb58c46, metalness: 1, roughness: 0.34, clearcoat: 0.15, clearcoatRoughness: 0.4 }),
  brassDark: () => new THREE.MeshStandardMaterial({ color: 0x4a3a1e, metalness: 1, roughness: 0.55 }),
  ash: () => new THREE.MeshStandardMaterial({ color: 0x1a1a1c, metalness: 0.8, roughness: 0.7 }),
  eye: () => new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 4 }),
  aluminium: () => new THREE.MeshStandardMaterial({ color: 0xb9bec4, metalness: 0.9, roughness: 0.35 }),
  quilted: () => {
    const tex = quiltTexture();
    return new THREE.MeshStandardMaterial({ map: tex, bumpMap: tex, bumpScale: 0.6, roughness: 0.85, side: THREE.BackSide });
  },
  tiles: () => {
    const tex = tileTexture();
    return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.25, metalness: 0, side: THREE.BackSide });
  },
  flat: (color, opts = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...opts }),
};

function canvasTexture(size, draw, repeat = [4, 4]) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(...repeat);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// White quilted NASA thermal blanket: padded cells with stitched seams.
function quiltTexture() {
  return canvasTexture(256, (g, s) => {
    const cell = s / 4;
    for (let y = 0; y < 4; y++)
      for (let x = 0; x < 4; x++) {
        const grd = g.createRadialGradient(x * cell + cell / 2, y * cell + cell / 2, 4, x * cell + cell / 2, y * cell + cell / 2, cell * 0.7);
        grd.addColorStop(0, '#f4f4f0');
        grd.addColorStop(1, '#c9c9c2');
        g.fillStyle = grd;
        g.fillRect(x * cell, y * cell, cell, cell);
      }
    g.strokeStyle = '#9a9a92';
    g.setLineDash([3, 3]);
    for (let i = 0; i <= 4; i++) {
      g.beginPath();
      g.moveTo(i * cell, 0);
      g.lineTo(i * cell, s);
      g.moveTo(0, i * cell);
      g.lineTo(s, i * cell);
      g.stroke();
    }
  }, [6, 3]);
}

function tileTexture() {
  return canvasTexture(256, (g, s) => {
    g.fillStyle = '#7d8a86';
    g.fillRect(0, 0, s, s);
    const n = 8;
    const cell = s / n;
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const v = 225 + Math.floor(Math.random() * 18);
        g.fillStyle = `rgb(${v},${v + 3},${v})`;
        g.fillRect(x * cell + 2, y * cell + 2, cell - 4, cell - 4);
      }
  }, [3, 2]);
}

// Form A: brass key with Mateo's sculpted face on the bow.
export function makeFaceKey(scale = 1) {
  const g = new THREE.Group();
  const brass = Materials.brass();
  const dark = Materials.brassDark();

  const bow = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.06, 16, 40), brass);
  bow.position.y = 0.42;
  g.add(bow);

  const face = new THREE.Group();
  face.position.y = 0.42;
  face.userData.part = 'head';
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.19, 24, 18), brass);
  skull.scale.set(0.95, 1.1, 0.42);
  face.add(skull);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.09, 10), brass);
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, 0.0, 0.085);
  face.add(nose);
  const lips = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.012, 8, 20), dark);
  lips.scale.set(1.3, 0.5, 1);
  lips.position.set(0, -0.08, 0.07);
  face.add(lips);
  const eyes = [];
  for (const sx of [-1, 1]) {
    const lid = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 8), brass);
    lid.scale.set(1.4, 0.55, 0.6);
    lid.position.set(sx * 0.062, 0.05, 0.075);
    face.add(lid);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 8), Materials.eye());
    eye.position.set(sx * 0.062, 0.045, 0.088);
    eye.scale.y = 0.05;
    face.add(eye);
    eyes.push(eye);
  }
  face.userData.eyes = eyes;
  face.userData.lips = lips;
  g.add(face);

  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.7, 14), brass);
  shaft.position.y = -0.03;
  g.add(shaft);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.05, 14), dark);
  collar.position.y = 0.17;
  g.add(collar);
  for (let i = 0; i < 4; i++) {
    const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.08 + (i % 2) * 0.04, 0.045, 0.03), brass);
    tooth.position.set(0.06, -0.3 + i * 0.06, 0);
    g.add(tooth);
  }

  g.scale.setScalar(scale);
  g.userData.face = face;
  g.userData.kind = 'faceKey';
  return g;
}

// Form B: ash-dark arachnid Key Hunter with jaw ring, glowing eyes, 8 legs.
export function makeHunter() {
  const g = new THREE.Group();
  const ash = Materials.ash();
  const body = new THREE.Group();
  body.rotation.y = Math.PI; // head ends up on +Z so Object3D.lookAt faces it at the player
  g.add(body);

  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 2.0, 12), ash);
  shaft.rotation.x = Math.PI / 2;
  shaft.position.set(0, 1.0, 0.4);
  body.add(shaft);

  const head = new THREE.Group();
  head.position.set(0, 1.25, -0.8);
  head.userData.part = 'head';
  const jaw = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.13, 12, 32), ash);
  head.add(jaw);
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.22, 6), Materials.aluminium());
    tooth.position.set(Math.cos(a) * 0.42, Math.sin(a) * 0.42, 0);
    tooth.rotation.z = a + Math.PI / 2;
    head.add(tooth);
  }
  const eyes = [];
  for (const sx of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 10), Materials.eye());
    eye.position.set(sx * 0.22, 0.62, 0.05);
    head.add(eye);
    eyes.push(eye);
  }
  const glow = new THREE.PointLight(0xdfe8ff, 6, 8, 2);
  glow.position.set(0, 0.6, -0.4);
  head.add(glow);
  head.userData.eyes = eyes;
  head.userData.glow = glow;
  body.add(head);

  const legs = [];
  for (let i = 0; i < 8; i++) {
    const side = i % 2 ? 1 : -1;
    const z = -0.5 + Math.floor(i / 2) * 0.45;
    const hip = new THREE.Group();
    hip.position.set(side * 0.18, 1.0, z);
    const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.03, 1.2, 6), ash);
    upper.position.set(side * 0.55, 0.3, 0);
    upper.rotation.z = side * -1.0;
    hip.add(upper);
    const lower = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.01, 1.5, 6), ash);
    lower.position.set(side * 1.15, -0.45, 0);
    lower.rotation.z = side * 0.35;
    hip.add(lower);
    body.add(hip);
    legs.push({ hip, phase: i * 0.8, side });
  }
  g.userData.legs = legs;
  g.userData.face = head;
  g.userData.kind = 'hunter';
  return g;
}

export function animateHunter(mesh, t, speed) {
  for (const leg of mesh.userData.legs) {
    leg.hip.rotation.x = Math.sin(t * 9 * speed + leg.phase) * 0.35;
    leg.hip.rotation.z = Math.cos(t * 9 * speed + leg.phase) * 0.12 * leg.side;
  }
}

// Crew stand-in: suit-white or polo-navy capsule with a head and name tag.
export function makeCrew(color = 0x1d2a4a, { suit = false, glasses = false } = {}) {
  const g = new THREE.Group();
  const bodyMat = Materials.flat(suit ? 0xe9e9e4 : color);
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.9, 6, 12), bodyMat);
  body.position.y = 0.85;
  g.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), Materials.flat(0xc49a7c));
  head.position.y = 1.62;
  g.add(head);
  if (glasses) {
    const gl = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.008, 6, 12), Materials.flat(0x111111));
    gl.position.set(-0.06, 1.65, 0.16);
    g.add(gl, gl.clone().translateX(0.12));
  }
  if (suit) {
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.08), Materials.flat(0xb22234));
    flag.position.set(-0.29, 1.15, 0);
    flag.rotation.y = -Math.PI / 2;
    g.add(flag);
  }
  return g;
}

export function makeDrone() {
  const g = new THREE.Group();
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.25, 16, 12), Materials.flat(0x222428, { metalness: 0.7, roughness: 0.4 }));
  g.add(core);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.04, 8, 24), Materials.aluminium());
  ring.rotation.x = Math.PI / 2;
  g.add(ring);
  const eye = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), new THREE.MeshStandardMaterial({ color: 0xff2020, emissive: 0xff2020, emissiveIntensity: 3 }));
  eye.position.z = 0.22;
  g.add(eye);
  return g;
}

export function makeRoom(w, h, d, material) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.y = h / 2;
  m.receiveShadow = true;
  return m;
}

// Mist / dust / rain particles inside a box volume.
export function makeParticles(count, size, color, box, opacity = 0.5) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = box.min.x + Math.random() * (box.max.x - box.min.x);
    pos[i * 3 + 1] = box.min.y + Math.random() * (box.max.y - box.min.y);
    pos[i * 3 + 2] = box.min.z + Math.random() * (box.max.z - box.min.z);
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({ color, size, transparent: true, opacity, depthWrite: false });
  const pts = new THREE.Points(geo, mat);
  pts.userData.box = box;
  return pts;
}

export function driftParticles(points, dt, vel) {
  const a = points.geometry.attributes.position;
  const { min, max } = points.userData.box;
  for (let i = 0; i < a.count; i++) {
    let x = a.getX(i) + vel.x * dt;
    let y = a.getY(i) + vel.y * dt;
    let z = a.getZ(i) + vel.z * dt;
    if (y < min.y) y = max.y;
    if (y > max.y) y = min.y;
    if (x < min.x) x = max.x;
    if (x > max.x) x = min.x;
    if (z < min.z) z = max.z;
    if (z > max.z) z = min.z;
    a.setXYZ(i, x, y, z);
  }
  a.needsUpdate = true;
}

// Gas-giant stand-in: banded ochre canvas texture on a sphere.
export function makeJupiter(radius = 60) {
  const tex = canvasTexture(512, (g, s) => {
    for (let y = 0; y < s; y++) {
      const b = Math.sin(y * 0.09) * 0.5 + Math.sin(y * 0.031) * 0.5;
      const r = 200 + b * 40;
      const gg = 140 + b * 35;
      const bl = 90 + b * 25;
      g.fillStyle = `rgb(${r | 0},${gg | 0},${bl | 0})`;
      g.fillRect(0, y, s, 1);
    }
    g.fillStyle = 'rgba(170,70,40,0.8)';
    g.beginPath();
    g.ellipse(s * 0.62, s * 0.64, 40, 18, 0, 0, Math.PI * 2);
    g.fill();
  }, [1, 1]);
  return new THREE.Mesh(new THREE.SphereGeometry(radius, 64, 48), new THREE.MeshStandardMaterial({ map: tex, roughness: 1 }));
}

export function makeEarth(radius = 60) {
  const tex = canvasTexture(256, (g, s) => {
    g.fillStyle = '#1c4f8a';
    g.fillRect(0, 0, s, s);
    g.fillStyle = '#3d7a3a';
    for (let i = 0; i < 26; i++) {
      g.beginPath();
      g.ellipse(Math.random() * s, Math.random() * s, 10 + Math.random() * 30, 6 + Math.random() * 18, Math.random() * 3, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = 'rgba(255,255,255,0.55)';
    for (let i = 0; i < 40; i++) g.fillRect(Math.random() * s, Math.random() * s, 30 + Math.random() * 40, 3);
  }, [1, 1]);
  return new THREE.Mesh(new THREE.SphereGeometry(radius, 64, 48), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }));
}
