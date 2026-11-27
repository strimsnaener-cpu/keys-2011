import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EventBus } from './core/EventBus.js';
import { CampaignStateMachine } from './core/CampaignStateMachine.js';
import { Phase, PHASE_DEFS } from './data/phases.js';
import { STATUS_LOGS } from './data/crew.js';
import { PlayerVitals } from './player/PlayerVitals.js';
import { Weapon } from './player/Weapon.js';
import { FirstPersonController } from './player/FirstPersonController.js';
import { ShipRepairSystem, FaultKind } from './systems/ShipRepairSystem.js';
import { AudioEngine } from './systems/AudioEngine.js';
import { KeySwarmDirector, KeyState } from './ai/KeyEntityAI.js';
import { OverlayController, OverlayMode } from './ui/OverlayController.js';
import {
  Materials,
  makeFaceKey,
  makeHunter,
  animateHunter,
  makeCrew,
  makeDrone,
  makeRoom,
  makeParticles,
  driftParticles,
  makeJupiter,
  makeEarth,
} from './world/Assets.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

// Timed script for a phase: at(seconds, fn). Cleared whenever a phase loads.
class Sequence {
  constructor() {
    this.items = [];
    this.t = 0;
  }
  at(time, fn) {
    this.items.push({ time: this.t + time, fn, done: false });
    return this;
  }
  update(dt) {
    this.t += dt;
    for (const it of this.items) {
      if (!it.done && this.t >= it.time) {
        it.done = true;
        it.fn();
      }
    }
  }
}

// Thin wall with an optional rectangular hole, built in local XY at z=0.
function wallWithHole(width, height, material, hole = null, t = 0.1) {
  const g = new THREE.Group();
  const box = (w, h, x, y) => {
    if (w <= 0.001 || h <= 0.001) return;
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, t), material);
    m.position.set(x, y, 0);
    m.receiveShadow = true;
    g.add(m);
  };
  if (!hole) {
    box(width, height, 0, height / 2);
    return g;
  }
  const { cx, cy, w, h } = hole;
  const left = cx - w / 2 + width / 2;
  const right = width / 2 - (cx + w / 2);
  box(left, height, -width / 2 + left / 2, height / 2);
  box(right, height, width / 2 - right / 2, height / 2);
  box(w, cy - h / 2, cx, (cy - h / 2) / 2);
  box(w, height - (cy + h / 2), cx, cy + h / 2 + (height - (cy + h / 2)) / 2);
  return g;
}

// Box room from separate walls so portholes can be real holes.
// holes: { left, right, front, back } each { cx, cy, w, h } in that wall's local coords.
function buildModule({ w, h, z0, z1, material, holes = {} }) {
  const g = new THREE.Group();
  const len = z0 - z1;
  const zc = (z0 + z1) / 2;
  const floor = new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, len), material);
  floor.position.set(0, 0, zc);
  const ceil = floor.clone();
  ceil.position.y = h;
  g.add(floor, ceil);
  const left = wallWithHole(len, h, material, holes.left);
  left.rotation.y = Math.PI / 2;
  left.position.set(-w / 2, 0, zc);
  const right = wallWithHole(len, h, material, holes.right);
  right.rotation.y = -Math.PI / 2;
  right.position.set(w / 2, 0, zc);
  const back = wallWithHole(w, h, material, holes.back);
  back.position.set(0, 0, z0);
  const front = wallWithHole(w, h, material, holes.front);
  front.position.set(0, 0, z1);
  g.add(left, right, back, front);
  return g;
}

export class Game {
  constructor({ canvas, overlayRoot }) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envMap;

    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 2000);
    this.scene.add(this.camera);

    this.bus = new EventBus();
    this.csm = new CampaignStateMachine(this.bus);
    this.vitals = new PlayerVitals(this.bus);
    this.overlay = new OverlayController(this.bus, overlayRoot);
    this.audio = new AudioEngine();
    this.controller = new FirstPersonController({ camera: this.camera, dom: canvas, bus: this.bus, vitals: this.vitals });
    this.repairs = new ShipRepairSystem(this.bus);
    this.keyMeshes = new Map();
    this.swarm = new KeySwarmDirector(this.bus, {
      onSpawn: (key) => this._spawnKeyMesh(key),
      onDespawn: (key) => this._despawnKeyMesh(key),
    });
    this.controller.onShotHit = (obj, point, hit) => this._onShotHit(obj, point, hit);

    this.stage = new THREE.Group();
    this.scene.add(this.stage);
    this.updaters = [];
    this.seq = new Sequence();
    this.flags = {};
    this.time = 0;
    this.lastProximity = 0;
    this.muzzle = new THREE.PointLight(0xffc47a, 0, 6, 2);
    this.camera.add(this.muzzle);
    this.muzzle.position.set(0.2, -0.15, -0.6);

    this._wire();
    window.addEventListener('resize', () => this._resize());
    this.clock = new THREE.Clock();
  }

  // ---------------------------------------------------------------- wiring
  _wire() {
    const b = this.bus;
    b.on('phase:enter', ({ phase }) => this._loadPhase(phase));
    b.on('phase:ready', () => this.seq.at(1.2, () => this.csm.advance()));
    b.on('campaign:failed', ({ reason }) => {
      this.overlay.say(reason === 'died' ? 'You died. Restarting...' : reason === 'timer:departure' ? 'You missed the launch. Restarting...' : `Failed: ${reason}`, 3);
    });
    b.on('player:focus', ({ label }) => this.overlay.setPrompt(label));
    b.on('vitals:died', () => setTimeout(() => this.csm.fail('died'), 600));
    b.on('vitals:stressTier', ({ tier }) => {
      this.controller.swayMul = tier.sway;
    });
    b.on('key:pressTick', ({ damage, stress }) => {
      this.vitals.damage(damage, 'faceKey');
      this.vitals.addStress(stress);
    });
    b.on('key:beamCharge', () => {
      this.audio.beamWhine();
    });
    b.on('key:beamTick', ({ damage }) => {
      this.vitals.damage(damage, 'beam');
      this.overlay.whiteout(0.8);
      this.flags.whiteout = 0.25;
    });
    b.on('key:lungeHit', ({ damage }) => {
      this.vitals.damage(damage, 'lunge');
      this.controller.addShake(0.8);
      this.overlay.flash('red', 160);
    });
    b.on('key:staggered', () => this.audio.burst({ freq: 2400, dur: 0.08, gain: 0.3 }));
    b.on('key:died', ({ key }) => {
      const m = this.keyMeshes.get(key.id);
      if (m) m.userData.dying = 0;
      this.audio.burst({ freq: 3400, dur: 0.35, gain: 0.4, bus: 'horror' });
    });
    b.on('repair:arcFlash', ({ damage }) => {
      this.vitals.damage(damage, 'arc');
      this.overlay.flash('white', 120);
      this.audio.burst({ freq: 5000, dur: 0.15, gain: 0.6 });
      this.overlay.say('Arc flash! Wrong order — reset and try again.', 2.5);
    });
    b.on('fault:fixed', ({ task }) => {
      if (task.objectiveId) this.csm.completeObjective(task.objectiveId);
      this.audio.tone({ freq: 880, dur: 0.25, gain: 0.12 });
    });
    b.on('weapon:fired', () => {
      this.audio.gunshot(false);
      this.muzzle.intensity = 30;
    });
    b.on('weapon:dry', () => this.audio.click());
    b.on('blackbox:line', () => this.audio.squelch());
    b.on('blackbox:killed', ({ key }) => {
      this.flags[`killed_${key}`] = true;
      this.vitals.addStress(25);
      this.audio.burst({ freq: 700, dur: 0.9, gain: 0.35, bus: 'voice', q: 2 });
    });
    b.on('campaign:complete', () => this.overlay.showCard('KEYS — end of vertical slice. Thanks for playing.', 9999));
  }

  _resize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  start(phase = Phase.HomePacking) {
    this.audio.start();
    this.csm.start(phase);
    this.renderer.setAnimationLoop(() => this._frame());
  }

  // ---------------------------------------------------------------- stage helpers
  _clearStage() {
    this.swarm.clear();
    this.keyMeshes.clear();
    this.scene.remove(this.stage);
    this.stage.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
    this.stage = new THREE.Group();
    this.scene.add(this.stage);
    this.updaters = [];
    this.seq = new Sequence();
    this.flags = {};
    this.controller.interactables = [];
    this.controller.shootables = [];
    this.controller.weapon = null;
    this.controller.enabled = true;
    this.controller.lookOnly = false;
    this.controller.shakeBase = 0;
    this.controller.shake = 0;
    this.controller.baseFov = 75;
    this.controller.flashlight.intensity = 0;
    this.cam03 = null;
    this.repairs = new ShipRepairSystem(this.bus);
    this.overlay.setPip(false);
    this.scene.fog = null;
    this.scene.background = new THREE.Color(0x050608);
    this.audio.setRumble(0);
    this.audio.setHiss(0);
    this.audio.setStatic(0);
    this.audio.setKeyProximity(0);
  }

  add(...objs) {
    for (const o of objs) this.stage.add(o);
    return objs[0];
  }

  interact(obj, spec) {
    obj.userData.interact = spec;
    this.controller.interactables.push(obj);
    return obj;
  }

  done(id) {
    return this.csm.isComplete(id);
  }

  complete(id) {
    this.csm.completeObjective(id);
  }

  every(fn) {
    this.updaters.push(fn);
  }

  _loadPhase(phase) {
    this._clearStage();
    this.vitals.reset();
    const def = PHASE_DEFS[phase];
    this.controller.setMode(def.gravity === 'zero' ? 'zero' : def.gravity === 'seated' ? 'seated' : 'earth');
    this.overlay.setMode(OverlayMode[def.overlay]);
    this.overlay.say(def.title, 3);
    const build = this[`_build${phase}`];
    if (!build) throw new Error(`No builder for phase ${phase}`);
    build.call(this);
  }

  // ---------------------------------------------------------------- frame
  _frame() {
    const dt = Math.min(0.05, this.clock.getDelta());
    this.time += dt;
    this.csm.update(dt);
    if (this.controller.wasPressed('BracketRight')) this._debugSkip();
    if (this.controller.wasPressed('KeyC')) this.overlay.toggleCamcorder();
    if (this.controller.wasPressed('KeyV')) this.overlay.setPip(!this.overlay.pip);
    if (this.controller.wasPressed('KeyG')) this.controller.setMode(this.controller.mode === 'zero' ? 'earth' : 'zero');
    this.controller.update(dt, this.time);

    for (const fn of this.updaters) fn(dt);
    this.seq.update(dt);
    this.repairs.update(dt);

    const playerPos = this.controller.position;
    const forward = this.controller.forward();
    const { maxProximity, eyeContact } = this.swarm.update(dt, { playerPos, playerForward: forward, los: true });
    this._syncKeyMeshes(dt);
    this.lastProximity = maxProximity;

    this.vitals.update(dt, {
      maxKeyProximity: maxProximity,
      eyeContact,
      dark: !!this.flags.dark,
      keysNear: maxProximity > 0,
      powered: !this.flags.dark,
    });

    if (this.flags.whiteout !== undefined) {
      this.flags.whiteout -= dt;
      if (this.flags.whiteout <= 0) {
        this.overlay.whiteout(0);
        delete this.flags.whiteout;
      }
    }
    this.muzzle.intensity = Math.max(0, this.muzzle.intensity - dt * 400);

    const obj = this.csm.objectives().find((o) => !o.done);
    this.overlay.setStress(this.vitals.tier, maxProximity);
    this.overlay.setHud({
      health: this.vitals.health,
      stamina: this.controller.mode === 'zero' ? this.vitals.fuel : this.vitals.stamina,
      stress: this.vitals.stress,
      weapon: this.controller.weapon,
      objective: obj?.label,
      timer: this.csm.timers.get('departure'),
      ship: this.flags.showShip ? this.repairs.state : null,
    });
    this.overlay.update(dt);
    this.audio.setKeyProximity(maxProximity);
    this.audio.setStress(this.vitals.stress, this.vitals.tier.heartbeat || (this.vitals.health <= 30 ? 90 : 0));
    this.audio.update();

    this.renderer.render(this.scene, this.camera);
    if (this.overlay.pip && this.cam03) this._renderPip();
    this.controller.endFrame();
  }

  // CAM-03 picture-in-picture: a fixed security camera drawn into a corner viewport.
  _renderPip() {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const w = Math.round(W * 0.24);
    const h = Math.round(w * 0.5625);
    const x = W - w - 16;
    const yTop = H - h - 110;
    this.overlay.layoutPip({ x, y: yTop, w, h });
    const r = this.renderer;
    r.setScissorTest(true);
    r.setScissor(x, H - yTop - h, w, h);
    r.setViewport(x, H - yTop - h, w, h);
    this.cam03.aspect = w / h;
    this.cam03.updateProjectionMatrix();
    r.render(this.scene, this.cam03);
    r.setScissorTest(false);
    r.setViewport(0, 0, W, H);
  }

  _debugSkip() {
    for (const o of this.csm.objectives()) if (!o.done) this.csm.completeObjective(o.id);
  }

  // ---------------------------------------------------------------- keys
  _spawnKeyMesh(key) {
    const mesh = key.form === 'A' ? makeFaceKey(1.3) : makeHunter();
    mesh.userData.shootable = true;
    mesh.userData.keyId = key.id;
    mesh.position.copy(key.position);
    if (key.form === 'B') {
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.12, 0.35, 1, 10, 1, true),
        new THREE.MeshBasicMaterial({ color: 0xeef4ff, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false })
      );
      beam.visible = false;
      this.stage.add(beam);
      mesh.userData.beam = beam;
    }
    this.stage.add(mesh);
    this.controller.shootables.push(mesh);
    this.keyMeshes.set(key.id, mesh);
  }

  _despawnKeyMesh(key) {
    const mesh = this.keyMeshes.get(key.id);
    if (!mesh) return;
    this.stage.remove(mesh);
    if (mesh.userData.beam) this.stage.remove(mesh.userData.beam);
    this.controller.shootables = this.controller.shootables.filter((m) => m !== mesh);
    this.keyMeshes.delete(key.id);
  }

  _syncKeyMeshes(dt) {
    const cam = this.camera.position;
    for (const key of this.swarm.keys) {
      const mesh = this.keyMeshes.get(key.id);
      if (!mesh) continue;
      if (mesh.userData.dying !== undefined) {
        mesh.userData.dying += dt;
        const s = Math.max(0, 1 - mesh.userData.dying / 0.4);
        mesh.scale.multiplyScalar(s > 0 ? 0.9 : 0);
        if (s === 0) mesh.visible = false;
        if (mesh.userData.beam) mesh.userData.beam.visible = false;
        continue;
      }
      mesh.position.copy(key.position);
      if (key.form === 'A') {
        mesh.lookAt(cam);
        mesh.rotateZ(Math.sin(this.time * 0.7 + mesh.id) * 0.3);
        const open = key.eyesOpen ? 1 : 0.05;
        for (const e of mesh.userData.face.userData.eyes) e.scale.y += (open - e.scale.y) * Math.min(1, dt * 6);
        if (key.state === KeyState.Stagger) mesh.rotateX(Math.sin(this.time * 40) * 0.2);
      } else {
        mesh.lookAt(cam.x, key.position.y, cam.z);
        animateHunter(mesh, this.time, key.state === KeyState.Lunge ? 2 : key.state === KeyState.Stalk ? 1 : 0.2);
        const head = mesh.userData.face;
        head.userData.glow.intensity = key.state === KeyState.BeamCharge ? 6 + key.stateTime * 40 : 6;
        const beam = mesh.userData.beam;
        if (key.state === KeyState.Beam && key.beamDir) {
          const origin = new THREE.Vector3();
          head.getWorldPosition(origin);
          const dir = new THREE.Vector3(key.beamDir.x, key.beamDir.y, key.beamDir.z);
          const len = 14;
          beam.visible = true;
          beam.scale.set(1, len, 1);
          beam.position.copy(origin).addScaledVector(dir, len / 2);
          beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        } else beam.visible = false;
      }
    }
  }

  _onShotHit(obj, point, { head, damage }) {
    const spark = new THREE.Mesh(new THREE.SphereGeometry(0.05, 6, 6), new THREE.MeshBasicMaterial({ color: 0xffdd88 }));
    spark.position.copy(point);
    this.stage.add(spark);
    setTimeout(() => this.stage.remove(spark), 90);
    if (obj.userData.keyId) {
      const key = this.swarm.byId(obj.userData.keyId);
      key?.takeDamage(damage, { head });
      this.audio.burst({ freq: 4200, dur: 0.06, gain: 0.25 });
    } else if (obj.userData.onShot) obj.userData.onShot(damage);
  }

  // ---------------------------------------------------------------- shared pieces
  _lights({ hemi = 0.5, color = 0xffffff, ground = 0x222222 } = {}) {
    const h = new THREE.HemisphereLight(color, ground, hemi);
    this.add(h);
    return h;
  }

  _breachAt(task, pos, normalX = 1) {
    const crack = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.35), Materials.flat(0x050505, { emissive: 0x220000 }));
    crack.position.copy(pos);
    crack.rotation.y = normalX > 0 ? Math.PI / 2 : -Math.PI / 2;
    this.add(crack);
    const box = new THREE.Box3(V(pos.x - 0.2, pos.y - 0.3, pos.z - 0.4), V(pos.x + normalX * 1.6, pos.y + 0.5, pos.z + 0.4));
    const mist = this.add(makeParticles(260, 0.05, 0xe8eef2, box, 0.45));
    this.every((dt) => {
      const open = !task.fixed;
      mist.visible = open;
      if (open) driftParticles(mist, dt, { x: -normalX * 1.2, y: 0.25, z: 0 });
      const d = this.controller.position.distanceTo(pos);
      this.audio.setHiss(open ? Math.max(0, 1 - d / 10) * task.severity : 0);
      this.repairs.setBlocked(task.id, this.swarm.near(pos, 4).length > 0);
    });
    this.interact(crack, {
      label: () => {
        const step = this.repairs.currentStep(task.id);
        if (!step) return 'Sealed';
        if (task.blocked) return 'A Key is too close — repair paused';
        return `${step.label} (hold) ${Math.round(this.repairs.progress(task.id) * 100)}%`;
      },
      onHold: (dt) => this.repairs.hold(task.id, dt),
      get enabled() {
        return !task.fixed;
      },
    });
    return crack;
  }

  // ======================================================== PHASE 1: HomePacking
  _buildHomePacking() {
    this.scene.background = new THREE.Color(0x0d1016);
    this._lights({ hemi: 0.35, color: 0xbfc8ff, ground: 0x3a2c22 });
    const lamp = new THREE.PointLight(0xffc48a, 25, 12, 2);
    lamp.position.set(1.5, 2.6, 0.5);
    lamp.castShadow = true;
    this.add(lamp);

    this.add(makeRoom(7, 3, 6, Materials.flat(0xb7a993, { side: THREE.BackSide })));
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(7, 6), Materials.flat(0x5a3c26, { roughness: 0.6 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.01;
    floor.receiveShadow = true;
    this.add(floor);

    const desk = new THREE.Mesh(new THREE.BoxGeometry(2, 0.8, 0.8), Materials.flat(0x2b2b2e));
    desk.position.set(-2.4, 0.4, -2.4);
    desk.castShadow = true;
    this.add(desk);
    const monitor = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.62), new THREE.MeshStandardMaterial({ color: 0x0b1530, emissive: 0x3355aa, emissiveIntensity: 1.2 }));
    monitor.position.set(-2.4, 1.2, -2.75);
    this.add(monitor);
    const beanbag = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 12), Materials.flat(0x6b1f1f));
    beanbag.scale.y = 0.6;
    beanbag.position.set(0.5, 0.35, 1.5);
    this.add(beanbag);
    const duffel = new THREE.Mesh(new THREE.CapsuleGeometry(0.25, 0.6, 4, 10), Materials.flat(0x1f3326));
    duffel.rotation.z = Math.PI / 2;
    duffel.position.set(1.8, 0.3, -2.2);
    this.add(duffel);

    // Phone (scene 1.2) rings until answered.
    const phone = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.02, 0.16), new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x44aaff, emissiveIntensity: 0.8 }));
    phone.position.set(-2.0, 0.81, -2.3);
    this.add(phone);
    let ring = 0;
    this.every((dt) => {
      if (this.done('answer_call')) return;
      ring -= dt;
      if (ring <= 0) {
        ring = 1.6;
        this.audio.tone({ freq: 880, dur: 0.25, gain: 0.08, type: 'square' });
        setTimeout(() => this.audio.tone({ freq: 660, dur: 0.25, gain: 0.08, type: 'square' }), 280);
      }
      phone.material.emissiveIntensity = 0.5 + Math.abs(Math.sin(this.time * 6));
    });
    this.interact(phone, {
      label: () => (this.done('answer_call') ? 'Phone' : 'Answer the phone'),
      onUse: () => {
        if (this.done('answer_call')) return;
        this.complete('answer_call');
        phone.material.emissiveIntensity = 0;
        this.overlay.say("RENNICK: Ship's ready. Clearance is live. You have about seven minutes to get to the airport.", 6);
      },
    });

    // Scene 1.3: five items into the duffel.
    const items = [
      { id: 'pack_camcorder', name: 'camcorder', color: 0x222222, pos: V(-2.8, 0.88, -2.2), size: [0.18, 0.12, 0.1] },
      { id: 'pack_comms', name: 'comms headset', color: 0x445566, pos: V(2.9, 0.9, 1.6), size: [0.2, 0.08, 0.2] },
      { id: 'pack_snacks', name: 'snack bag', color: 0xd18b1e, pos: V(0.6, 0.72, 1.4), size: [0.3, 0.15, 0.2] },
      { id: 'pack_charger', name: 'charger', color: 0xeeeeee, pos: V(-3.2, 0.1, 2.4), size: [0.1, 0.05, 0.1] },
      { id: 'pack_beanie', name: 'lucky beanie', color: 0x8a1c2b, pos: V(2.2, 1.2, -2.85), size: [0.22, 0.12, 0.22] },
    ];
    const shelf = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.05, 0.3), Materials.flat(0x6b4a2e));
    shelf.position.set(2.2, 1.12, -2.85);
    const stool = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.85, 12), Materials.flat(0x333333));
    stool.position.set(2.9, 0.42, 1.6);
    this.add(shelf, stool);
    for (const it of items) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(...it.size), Materials.flat(it.color));
      m.position.copy(it.pos);
      m.castShadow = true;
      this.add(m);
      this.interact(m, {
        label: `Pack the ${it.name}`,
        onUse: () => {
          if (!this.done('answer_call')) return this.overlay.say("TANK: Dude, the phone's ringing.", 2);
          m.visible = false;
          this.complete(it.id);
          this.audio.burst({ freq: 600, dur: 0.2, gain: 0.25 });
          this.overlay.say(`Packed: ${it.name}`, 1.5);
        },
      });
    }

    // Scene 1.4: mirror selfie = Retrieved Footage 1.
    const mirror = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 1.4), new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 1, roughness: 0.05 }));
    mirror.position.set(3.48, 1.5, -0.5);
    mirror.rotation.y = -Math.PI / 2;
    this.add(mirror);
    this.interact(mirror, {
      label: 'Film yourself (Retrieved Footage 1)',
      onUse: () => {
        this.overlay.setMode(OverlayMode.RetrievedFootage, { footageIndex: 1 });
        this.overlay.say("TANK: Chat. Chat. We're going to JUPITER.", 4);
        this.seq.at(4.5, () => this.overlay.setMode(OverlayMode.Standard3D));
      },
    });

    // Scene 1.5: key bowl with one brass key that wasn't there before.
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.1, 0.07, 16), Materials.flat(0x333333));
    bowl.position.set(-1.3, 0.85, 2.7);
    const table = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.82, 0.4), Materials.flat(0x2b2b2e));
    table.position.set(-1.3, 0.41, 2.75);
    const omen = makeFaceKey(0.14);
    omen.position.set(-1.3, 0.9, 2.7);
    omen.rotation.x = -Math.PI / 2;
    this.add(bowl, table, omen);

    const door = new THREE.Mesh(new THREE.BoxGeometry(1, 2.1, 0.08), Materials.flat(0x4a3424));
    door.position.set(-2.4, 1.05, 2.96);
    this.add(door);
    this.interact(door, {
      label: 'Grab your keys and leave',
      onUse: () => {
        const missing = this.csm.objectives().filter((o) => !o.done && o.id !== 'leave_home');
        if (missing.length) return this.overlay.say(`Still need: ${missing.map((o) => o.label.replace(/^Pack the /, '')).join(', ')}`, 3);
        this.audio.sting();
        this.controller.fovTarget = 58;
        this.overlay.say('TANK: ...that\'s not my key.', 2.5);
        this.seq.at(2.0, () => this.complete('leave_home'));
      },
    });

    this.controller.teleport(V(0.5, 1.7, 0.6), Math.PI * 0.85);
    this.controller.setBounds(V(-3.2, 0, -2.7), V(3.2, 10, 2.7));
  }

  // ======================================================== PHASE 2: TaxiAirport
  _buildTaxiAirport() {
    this.scene.background = new THREE.Color(0x05070c);
    this.scene.fog = new THREE.Fog(0x05070c, 10, 70);
    this._lights({ hemi: 0.15, color: 0x8899ff });

    // Taxi interior (open sides = windows).
    const car = new THREE.Group();
    const dark = Materials.flat(0x141414);
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.1, 3.2), dark);
    floor.position.y = 0.3;
    const roof = floor.clone();
    roof.position.y = 1.55;
    roof.material = Materials.flat(0xd8b21c);
    const dash = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.4, 0.5), dark);
    dash.position.set(0, 0.85, -1.3);
    const seatFront = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.9, 0.2), Materials.flat(0x2a2016));
    seatFront.position.set(0, 0.8, -0.35);
    const driver = makeCrew(0x334433);
    driver.scale.setScalar(0.75);
    driver.position.set(-0.4, 0.3, -0.8);
    for (const pillar of [-1.55, 1.55]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.25, 0.06), dark);
      p.position.set(0.82, 0.93, pillar);
      const p2 = p.clone();
      p2.position.x = -0.82;
      car.add(p, p2);
    }
    car.add(floor, roof, dash, seatFront, driver);
    this.add(car);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.6), new THREE.MeshPhysicalMaterial({ color: 0x99aabb, transmission: 0.9, roughness: 0.05, transparent: true, opacity: 0.3 }));
    glass.position.set(0, 1.25, -1.5);
    glass.rotation.x = -0.4;
    this.add(glass);

    // City scrolls past to fake motion.
    const city = new THREE.Group();
    this.add(city);
    const road = new THREE.Mesh(new THREE.PlaneGeometry(14, 400), Materials.flat(0x121316, { roughness: 0.25, metalness: 0.3 }));
    road.rotation.x = -Math.PI / 2;
    road.position.z = -150;
    this.add(road);
    const props = [];
    for (let i = 0; i < 40; i++) {
      const side = i % 2 ? 1 : -1;
      const z = -i * 9;
      const b = new THREE.Mesh(new THREE.BoxGeometry(6, 8 + Math.random() * 25, 8), Materials.flat(0x1b1e26));
      b.position.set(side * 12, b.geometry.parameters.height / 2, z);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 5, 6), dark);
      pole.position.set(side * 6.5, 2.5, z);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 8), new THREE.MeshStandardMaterial({ emissive: 0xffbb66, emissiveIntensity: 3, color: 0x000000 }));
      bulb.position.set(side * 6.0, 5, z);
      city.add(b, pole, bulb);
      props.push(b, pole, bulb);
    }
    const sweep = [0, 1, 2].map((i) => {
      const l = new THREE.PointLight(0xffbb66, 20, 14, 2);
      l.position.set(i % 2 ? 4 : -4, 4.5, -i * 12);
      this.add(l);
      return l;
    });
    const rain = this.add(makeParticles(1500, 0.03, 0x9fb3c8, new THREE.Box3(V(-10, 0, -30), V(10, 12, 5)), 0.6));

    // Scene 2.2: radio, 3 stations.
    const radio = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.1, 0.05), new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x22ff88, emissiveIntensity: 0.6 }));
    radio.position.set(0.2, 1.0, -1.05);
    this.add(radio);
    let station = -1;
    const stations = [
      () => this.overlay.say('RADIO (Shenanigans News): First expedition to Jupiter launch; 3 years of planning says Dr. Rennick, Engineer at NASA... heavy rain in Shenanigansville.', 7),
      () => this.overlay.say('RADIO: ♪ late-night synthwave ♪', 3),
      () => this.overlay.say('RADIO: [static] ...keys... [static]', 3),
    ];
    this.interact(radio, {
      label: 'Change radio station',
      onUse: () => {
        station = (station + 1) % stations.length;
        this.audio.setStatic(station === 2 ? 0.5 : 0);
        this.audio.squelch();
        stations[station]();
      },
    });

    // Ride with a detour choice (scene 2.3).
    let speed = 14;
    let rideLeft = 22;
    let choice = null;
    let jam = 0;
    this.controller.shakeBase = 0.12;
    this.audio.setRumble(0.25);
    this.seq.at(1.5, () => this.overlay.say('DRIVER: Airport, right? Buckle up, big guy.', 3));
    this.seq.at(8, () => {
      this.flags.choosing = true;
      this.overlay.say('DRIVER: Jam ahead. [1] Highway (fast, risky)   [2] Side streets (slower, safe)', 6);
    });
    this.seq.at(14, () => {
      if (this.flags.choosing) {
        this.flags.choosing = false;
        choice = 'side';
        rideLeft += 5;
        this.overlay.say('DRIVER: Side streets it is.', 2);
      }
    });
    this.every((dt) => {
      if (this.flags.choosing) {
        if (this.controller.wasPressed('Digit1')) {
          this.flags.choosing = false;
          choice = 'highway';
          rideLeft -= 6;
          if (Math.random() < 0.4) {
            jam = 6;
            const t = this.csm.timers.get('departure');
            if (t !== undefined) this.csm.timers.set('departure', Math.max(20, t - 45));
            this.overlay.say("DRIVER: Oh come ON. Highway's jammed too.", 3);
          } else this.overlay.say('DRIVER: Highway! Hold on.', 2);
        } else if (this.controller.wasPressed('Digit2')) {
          this.flags.choosing = false;
          choice = 'side';
          rideLeft += 5;
          this.overlay.say('DRIVER: Side streets it is.', 2);
        }
      }
      jam = Math.max(0, jam - dt);
      const v = jam > 0 ? 0 : choice === 'highway' ? 22 : speed;
      for (const p of props) {
        p.position.z += v * dt;
        if (p.position.z > 12) p.position.z -= 360;
      }
      sweep.forEach((l) => {
        l.position.z += v * dt;
        if (l.position.z > 6) l.position.z -= 36;
      });
      driftParticles(rain, dt, { x: 0, y: -11, z: v * 0.6 });
      rideLeft -= dt;
      if (rideLeft <= 0 && !this.done('arrive_airport')) {
        this.complete('arrive_airport');
        this.overlay.say('DRIVER: Staging airport. Good luck up there.', 3);
      }
    });

    this.controller.seatYaw = 0;
    this.controller.teleport(V(0.4, 1.2, 0.3), 0);
  }

  // ======================================================== PHASE 3: HeliLaunchPad
  _buildHeliLaunchPad() {
    this.scene.background = new THREE.Color(0x6b7f99);
    this._lights({ hemi: 0.7, color: 0xdde6ff, ground: 0x333333 });
    const sun = new THREE.DirectionalLight(0xffeedd, 2.2);
    sun.position.set(10, 20, 5);
    sun.castShadow = true;
    this.add(sun);

    const hangar = new THREE.Group();
    hangar.add(makeRoom(24, 9, 24, Materials.flat(0x8a8f96, { side: THREE.BackSide, metalness: 0.4, roughness: 0.6 })));
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), Materials.flat(0x55585c, { roughness: 0.5 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.01;
    floor.receiveShadow = true;
    hangar.add(floor);
    this.add(hangar);

    const crew = [
      { id: 'greet_algo', name: 'Mateo', color: 0x1d2a4a, pos: V(-3, 0, -4), line: 'MATEO: Got my lucky key, bro. Look.', omen: true },
      { id: 'greet_dash', name: 'Dash', color: 0x1d2a4a, pos: V(-1, 0, -5), line: 'DASH: JUPITERRRRR! Chat is NOT ready!' },
      { id: 'greet_felix', name: 'Felix', color: 0x1d2a4a, pos: V(1, 0, -5), line: 'FELIX: I triple-checked the O2 math. It\'s... probably fine.', glasses: true },
      { id: 'greet_nico', name: 'Nico', color: 0x1d2a4a, pos: V(3, 0, -4), line: "NICO: I packed potatoes. Don't ask." },
    ];
    for (const c of crew) {
      const m = makeCrew(c.color, { glasses: c.glasses });
      m.position.copy(c.pos);
      m.lookAt(0, 0, 4);
      m.traverse((o) => (o.castShadow = true));
      this.add(m);
      if (c.omen) {
        const fob = makeFaceKey(0.12);
        fob.position.set(0, 1.25, 0.3);
        m.add(fob);
      }
      this.interact(m, {
        label: () => (this.done(c.id) ? c.name : `Greet ${c.name}`),
        onUse: () => {
          if (this.done(c.id)) return;
          this.complete(c.id);
          this.overlay.say(c.line, 3.5);
          if (c.omen) {
            this.controller.fovTarget = 55; // micro-zoom on the fob
            this.audio.sting();
          }
        },
      });
    }

    const heli = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(1.3, 3, 6, 16), Materials.flat(0x2b3440, { metalness: 0.5 }));
    body.rotation.z = Math.PI / 2;
    body.position.y = 1.6;
    const rotor = new THREE.Mesh(new THREE.BoxGeometry(9, 0.05, 0.3), Materials.flat(0x111111));
    rotor.position.y = 3.1;
    heli.add(body, rotor);
    heli.position.set(0, 0, 6);
    this.add(heli);
    this.interact(body, {
      label: 'Board the helicopter',
      onUse: () => {
        const missing = ['greet_algo', 'greet_dash', 'greet_felix', 'greet_nico'].filter((id) => !this.done(id));
        if (missing.length) return this.overlay.say('TANK: Gotta say hi to the squad first.', 2);
        if (this.done('board_heli')) return;
        this.complete('board_heli');
        this._heliFlight(rotor);
      },
    });

    this.controller.teleport(V(0, 1.7, 4), Math.PI);
    this.controller.setBounds(V(-11.5, 0, -11.5), V(11.5, 9, 11.5));
  }

  _heliFlight(rotor) {
    // Scene 3.3: over the coastline toward the pad. Hide the hangar set.
    for (const c of [...this.stage.children]) c.visible = false;
    this._lights({ hemi: 0.8, color: 0xdde6ff, ground: 0x223344 });
    const flightSun = new THREE.DirectionalLight(0xffeedd, 2.0);
    flightSun.position.set(50, 60, -20);
    this.add(flightSun);
    rotor = rotor.clone();
    rotor.position.set(-1.3, 2.1, 0);
    this.add(rotor);
    this.scene.background = new THREE.Color(0x8aa4c2);
    this.scene.fog = new THREE.Fog(0x8aa4c2, 40, 400);
    const ocean = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000, 1, 1), new THREE.MeshPhysicalMaterial({ color: 0x1b3d5c, roughness: 0.15, metalness: 0.1, clearcoat: 1 }));
    ocean.rotation.x = -Math.PI / 2;
    ocean.position.y = -120;
    this.add(ocean);
    const coast = [];
    for (let i = 0; i < 12; i++) {
      const hill = new THREE.Mesh(new THREE.ConeGeometry(30 + Math.random() * 30, 40 + Math.random() * 40, 7), Materials.flat(0x3f5a34));
      hill.position.set(140 + Math.random() * 80, -110, -i * 90);
      this.add(hill);
      coast.push(hill);
    }
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2, 3.6), Materials.flat(0x22282f, { side: THREE.BackSide }));
    cabin.position.set(0, 1, 0);
    this.add(cabin);
    this.controller.setMode('seated');
    this.controller.seatYaw = -Math.PI / 2;
    this.controller.teleport(V(0, 1.3, 0), -Math.PI / 2);
    this.controller.setBounds(null, null);
    // Open-door side: move cabin wall away by shifting cabin so x>0 is open air.
    cabin.scale.x = 1;
    cabin.position.x = -1.3;
    this.controller.shakeBase = 0.22;
    this.audio.setRumble(0.55);
    let rotorT = 0;
    this.every((dt) => {
      rotor.rotation.y += dt * 30;
      for (const h of coast) {
        h.position.z += dt * 45;
        if (h.position.z > 200) h.position.z -= 1080;
      }
      rotorT -= dt;
      if (rotorT <= 0) {
        rotorT = 1 / 4.5;
        this.audio.burst({ freq: 140, dur: 0.12, gain: 0.25 });
      }
    });
    this.seq.at(2, () => this.overlay.say('DASH (headset): Can we do a barrel roll?!', 3));
    this.seq.at(6, () => this.overlay.say('PILOT: Negative. Launch pad in sight.', 3));
    this.seq.at(10, () => this.overlay.say('MATEO (headset): ...anyone else hear that? Like... jingling?', 3));
    this.seq.at(14, () => this.complete('land_pad'));
  }

  // ======================================================== PHASE 4: CombatLiftoff
  _buildCombatLiftoff() {
    this.scene.background = new THREE.Color(0x2a2236);
    this.scene.fog = new THREE.Fog(0x2a2236, 30, 220);
    this._lights({ hemi: 0.4, color: 0xffb08a, ground: 0x221a22 });
    const sun = new THREE.DirectionalLight(0xff9a66, 1.6);
    sun.position.set(-30, 18, 10);
    sun.castShadow = true;
    this.add(sun);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), Materials.flat(0x5b5b58, { roughness: 0.9 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.add(ground);
    const rocket = new THREE.Group();
    const stack = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 40, 24), Materials.flat(0xeeeeea, { roughness: 0.4 }));
    stack.position.y = 20;
    const nose = new THREE.Mesh(new THREE.ConeGeometry(2.2, 6, 24), Materials.flat(0xeeeeea));
    nose.position.y = 43;
    rocket.add(stack, nose);
    rocket.position.set(0, 0, -20);
    this.add(rocket);
    const gantry = new THREE.Mesh(new THREE.BoxGeometry(4, 44, 4), Materials.flat(0x8a2a1a, { metalness: 0.6 }));
    gantry.position.set(6, 22, -20);
    this.add(gantry);

    const alarms = [V(-6, 3, -10), V(6, 3, -10), V(0, 3, 4)].map((p) => {
      const l = new THREE.PointLight(0xff2020, 0, 16, 2);
      l.position.copy(p);
      this.add(l);
      return l;
    });
    this.every(() => {
      const on = Math.sin(this.time * 7) > 0 && !this.done('ignition');
      for (const l of alarms) l.intensity = on ? 40 : 0;
    });
    this.seq.at(0.5, () => this.overlay.say('PA: Power surge on Pad 39! Security drones are not responding! Crew, board immediately!', 4));

    const pistol = new Weapon(this.bus, 'pistol');
    this.controller.equip(pistol);

    // Scene 4.1–4.2: rogue drones.
    const drones = [];
    for (let i = 0; i < 8; i++) {
      const m = makeDrone();
      const d = { mesh: m, hp: 36, alive: true, angle: (i / 8) * Math.PI * 2, radius: 14 + (i % 3) * 3, h: 3 + (i % 4) };
      m.userData.shootable = true;
      m.userData.onShot = (dmg) => {
        if (!d.alive) return;
        d.hp -= dmg;
        if (d.hp <= 0) {
          d.alive = false;
          m.visible = false;
          this.audio.burst({ freq: 400, dur: 0.4, gain: 0.5 });
          if (drones.every((x) => !x.alive)) {
            this.complete('clear_drones');
            this.overlay.say('PA: Crew boarded! Hollister, get to the capsule console!', 4);
          }
        }
      };
      this.add(m);
      this.controller.shootables.push(m);
      drones.push(d);
    }
    this.every((dt) => {
      const p = this.controller.position;
      for (const d of drones) {
        if (!d.alive) continue;
        d.angle += dt * 0.6;
        d.radius = Math.max(3, d.radius - dt * 0.8);
        d.mesh.position.set(p.x + Math.cos(d.angle) * d.radius, d.h + Math.sin(this.time * 2 + d.angle) * 0.5, p.z + Math.sin(d.angle) * d.radius);
        d.mesh.lookAt(p);
        if (d.mesh.position.distanceTo(p) < 3.2) this.vitals.damage(4 * dt, 'drone');
      }
    });

    // Scene 4.3: console with 3 guarded switches + IGNITION.
    const consoleBox = new THREE.Mesh(new THREE.BoxGeometry(2, 1.1, 0.8), Materials.flat(0x2b2f36, { metalness: 0.5 }));
    consoleBox.position.set(0, 0.55, -12);
    this.add(consoleBox);
    for (let i = 1; i <= 3; i++) {
      const sw = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, 0.2), Materials.flat(0xaa2222));
      sw.position.set(-0.6 + (i - 1) * 0.4, 1.15, -11.75);
      this.add(sw);
      const id = `switch_${i}`;
      this.interact(sw, {
        label: () => (this.done(id) ? `Switch ${i} armed` : `Arm guarded switch ${i}`),
        onUse: () => {
          if (!this.done('clear_drones')) return this.overlay.say('TANK: Drones first!', 1.5);
          if (this.done(id)) return;
          this.complete(id);
          sw.material = Materials.flat(0x22aa44);
          this.audio.click();
        },
      });
    }
    const ign = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.08, 16), new THREE.MeshStandardMaterial({ color: 0xff3300, emissive: 0xff2200, emissiveIntensity: 1 }));
    ign.position.set(0.75, 1.15, -11.75);
    this.add(ign);
    this.interact(ign, {
      label: 'Press IGNITION',
      onUse: () => {
        if (!['switch_1', 'switch_2', 'switch_3'].every((id) => this.done(id))) return this.overlay.say('Arm all three switches first.', 2);
        if (this.done('ignition')) return;
        this.complete('ignition');
        this._liftoff(rocket);
      },
    });

    this.controller.teleport(V(0, 1.7, 6), Math.PI);
    this.controller.setBounds(V(-25, 0, -16), V(25, 50, 20));
  }

  _liftoff(rocket) {
    // Scene 4.4: strap in, countdown, ascent shake, FOV shift, sky to black.
    this.controller.weapon = null;
    this.controller.setMode('seated');
    this.controller.seatYaw = 0;
    this.controller.lookOnly = true;
    this.controller.setBounds(null, null);
    const capsule = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.1, 2.6, 20, 1, true), Materials.quilted());
    capsule.material.side = THREE.DoubleSide;
    capsule.position.set(0, 41.5, -20);
    this.add(capsule);
    this.controller.teleport(V(0, 41.4, -19.3), 0, 0.5);
    const stars = this.add(makeParticles(1500, 0.6, 0xffffff, new THREE.Box3(V(-400, -100, -400), V(400, 400, 400)), 0));
    const sky0 = new THREE.Color(0x2a2236);
    const black = new THREE.Color(0x000004);
    let ascent = -1;
    this.seq.at(0.5, () => this.overlay.say('MISSION CONTROL: T-minus 3... 2... 1...', 3));
    this.seq.at(3.5, () => {
      ascent = 0;
      this.controller.shakeBase = 0.8;
      this.controller.baseFov = 78;
      this.audio.setRumble(1);
      this.overlay.say('CREW: [screaming-laughing]', 3);
    });
    this.seq.at(7.5, () => {
      this.overlay.setMode(OverlayMode.RetrievedFootage, { footageIndex: 2 });
      this.overlay.say("TANK: CHAT, I CAN'T FEEL MY FACE", 3);
    });
    this.seq.at(11.5, () => this.overlay.setMode(OverlayMode.Standard3D));
    this.seq.at(16, () => {
      ascent = -2;
      this.controller.shakeBase = 0;
      this.controller.baseFov = 75;
      this.audio.setRumble(0.05);
      this.overlay.say("TANK: ...we're floating. WE'RE FLOATING!", 3);
    });
    this.seq.at(19, () => this.complete('reach_orbit'));
    this.every((dt) => {
      if (ascent < 0) return;
      ascent += dt;
      const t = Math.min(1, ascent / 12);
      const climb = 8 * ascent * ascent;
      rocket.position.y = climb;
      capsule.position.y = 41.5 + climb;
      this.controller.position.y = 41.4 + climb;
      this.scene.background = sky0.clone().lerp(black, t);
      this.scene.fog.color.copy(this.scene.background);
      stars.material.opacity = t;
      this.controller.shakeBase = 0.8 * (1 - t * 0.6);
    });
  }

  // ======================================================== PHASE 5: SpaceRepairs
  _buildSpaceRepairs() {
    this.scene.background = new THREE.Color(0x000002);
    this.flags.showShip = true;
    this._lights({ hemi: 0.25, color: 0xe6f0ff, ground: 0x666666 });
    const quilt = Materials.quilted();
    quilt.side = THREE.DoubleSide;
    this.add(
      buildModule({
        w: 4,
        h: 3,
        z0: 2,
        z1: -14,
        material: quilt,
        holes: { right: { cx: 3, cy: 1.6, w: 1.0, h: 0.9 }, front: { cx: 0, cy: 1.5, w: 2.0, h: 1.6 } },
      })
    );
    const ringR = new THREE.Mesh(new THREE.TorusGeometry(0.6, 0.06, 8, 32), Materials.aluminium());
    ringR.rotation.y = Math.PI / 2;
    ringR.position.set(1.98, 1.6, -3);
    this.add(ringR);
    const earth = makeEarth(60);
    earth.position.set(110, -30, -3);
    const jupiter = makeJupiter(140);
    jupiter.position.set(0, 20, -420);
    const sunLight = new THREE.DirectionalLight(0xffe2b8, 2.0);
    sunLight.position.set(80, 30, 100);
    this.add(earth, jupiter, sunLight);
    this.add(makeParticles(2000, 0.8, 0xffffff, new THREE.Box3(V(-900, -900, -900), V(900, 900, 900)), 0.9));

    // Ceiling strip lights; Module A lights depend on breaker power.
    const lights = [];
    for (let z = 1; z >= -13; z -= 3.5) {
      const l = new THREE.PointLight(0xeef4ff, 14, 8, 2);
      l.position.set(0, 2.8, z);
      l.userData.moduleA = z < -8.5;
      this.add(l);
      lights.push(l);
    }

    // Crew life (scenes 5.3, 5.6): Dash upside-down, Felix by bunks, Nico's potatoes.
    const dash = makeCrew(0x1d2a4a);
    dash.position.set(-0.8, 0.9, -5);
    dash.rotation.z = Math.PI;
    dash.position.y = 2.6;
    const felix = makeCrew(0x1d2a4a, { glasses: true });
    felix.position.set(1.2, 0.5, 0.2);
    felix.rotation.x = -1.2;
    const mateo = makeCrew(0x1d2a4a);
    mateo.position.set(-1.1, 0.3, -9);
    const nico = makeCrew(0x1d2a4a);
    nico.position.set(0.9, 0.3, -6.5);
    this.add(dash, felix, mateo, nico);
    const basket = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.015, 6, 20), Materials.aluminium());
    basket.position.set(0.9, 1.3, -6.1);
    basket.rotation.x = Math.PI / 2;
    this.add(basket);
    const potatoes = [];
    for (let i = 0; i < 7; i++) {
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), Materials.flat(0x9a7442));
      p.scale.set(1.3, 1, 1);
      p.position.set(0.9 + (Math.random() - 0.5) * 0.3, 1.35, -6.1 + (Math.random() - 0.5) * 0.3);
      p.userData.v = V((Math.random() - 0.5) * 0.15, Math.random() * 0.1, (Math.random() - 0.5) * 0.15);
      this.add(p);
      potatoes.push(p);
    }
    this.every((dt) => {
      dash.rotation.y += dt * 0.4;
      felix.position.y = 0.5 + Math.sin(this.time * 0.8) * 0.08;
      for (const p of potatoes) {
        p.position.addScaledVector(p.userData.v, dt);
        p.rotation.x += dt;
        if (p.position.y > 2.8 || p.position.y < 0.2) p.userData.v.y *= -1;
        if (Math.abs(p.position.x) > 1.8) p.userData.v.x *= -1;
      }
    });
    this.seq.at(2, () => this.overlay.say('MISSION CONTROL: Hollister, we read a pressure drop in Node 1. And a breaker trip in Module A.', 5));

    // Mission: hull breach.
    const breach = this.repairs.addFault(FaultKind.HullBreach, 'Node1', 1, { objectiveId: 'fix_breach' });
    this._breachAt(breach, V(-1.94, 2.0, -7.5), 1);

    // Mission: breakers — 3 fuses, then A→B→C.
    const breaker = this.repairs.addFault(FaultKind.BlownBreaker, 'ModuleA', 1, { objectiveId: 'fix_breaker' });
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.8, 1.0), Materials.flat(0x30343a, { metalness: 0.6 }));
    panel.position.set(1.95, 1.4, -10.5);
    this.add(panel);
    const tokens = ['fuse1', 'fuse2', 'fuse3', 'A', 'B', 'C'];
    const buttons = [];
    tokens.forEach((tok, i) => {
      const btn = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.12, 0.12), Materials.flat(i < 3 ? 0x552222 : 0x444444));
      buttons.push(btn);
      btn.position.set(1.9, 1.6 - Math.floor(i / 3) * 0.35, -10.8 + (i % 3) * 0.3);
      this.add(btn);
      this.interact(btn, {
        label: () => (i < 3 ? `Replace fuse ${i + 1}` : `Reset breaker ${tok}`),
        onUse: () => {
          if (breaker.fixed) return;
          const ok = this.repairs.press(breaker.id, tok);
          if (ok) {
            btn.material = Materials.flat(0x22aa44, { emissive: 0x115522 });
            this.audio.click();
          } else {
            // Arc flash reset the current step: un-green its buttons.
            const stepTokens = this.repairs.currentStep(breaker.id).tokens;
            buttons.forEach((b, j) => {
              if (stepTokens.includes(tokens[j])) b.material = Materials.flat(j < 3 ? 0x552222 : 0x444444);
            });
          }
        },
      });
    });

    // Mission: O2 valve dial (hold to turn, tap to lock).
    const o2 = this.repairs.addFault(FaultKind.O2Valve, 'Node1', 1, { objectiveId: 'fix_o2' });
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.03, 8, 24), Materials.flat(0x2266cc, { metalness: 0.5 }));
    wheel.rotation.y = Math.PI / 2;
    wheel.position.set(-1.92, 1.0, -12);
    this.add(wheel);
    this.interact(wheel, {
      label: () => (o2.fixed ? 'O2 nominal' : `O2 valve ${Math.round(o2.dialValue * 100)}% — hold F to turn, tap F to lock (green 62–74%)`),
      onHold: (dt) => {
        if (o2.fixed) return;
        this.repairs.setDial(o2.id, (o2.dialValue + dt * 0.25) % 1);
        wheel.rotation.x = o2.dialValue * Math.PI * 4;
      },
      onUse: () => {
        if (o2.fixed || o2.dialValue < 0.05) return;
        if (!this.repairs.confirmDial(o2.id)) this.overlay.say('Not in the green. Keep turning.', 2);
        else this.overlay.say('O2 valve locked.', 2);
      },
    });

    // Scene 5.5: Day 212 log at the big front porthole.
    const tripod = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.1), Materials.flat(0x222222));
    tripod.position.set(0.3, 1.2, -13.4);
    this.add(tripod);
    this.interact(tripod, {
      label: 'Record the Day 212 log (Retrieved Footage 4)',
      onUse: () => {
        if (this.done('day212_log') || this.flags.recording) return;
        this.flags.recording = true;
        this.overlay.setMode(OverlayMode.RetrievedFootage, { footageIndex: 4 });
        this.overlay.say(`TANK: ${STATUS_LOGS.day212[0]}`, 3);
        this.seq.at(3.2, () => this.overlay.say(`TANK: ${STATUS_LOGS.day212[1]}`, 3));
        this.seq.at(6.5, () => {
          this.overlay.setMode(OverlayMode.Standard3D);
          this.complete('day212_log');
        });
        // Scene 5.8: a single face-Key drifts past the side porthole.
        this.seq.at(10, () => {
          const omen = makeFaceKey(1.2);
          omen.position.set(4, 1.6, -1);
          this.add(omen);
          this.audio.sting();
          let t = 0;
          this.every((dt) => {
            if (!omen.visible) return;
            t += dt;
            omen.position.z = -1 - t * 1.2;
            omen.lookAt(this.camera.position);
            if (t > 4) omen.visible = false;
          });
        });
      },
    });

    // Scene 5.8 exit: bunk.
    const bunk = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.5, 0.9), Materials.flat(0x3a4a6a));
    bunk.position.set(-1.3, 0.6, 1.3);
    this.add(bunk);
    this.interact(bunk, {
      label: 'Rest in your bunk',
      onUse: () => {
        const left = ['fix_breach', 'fix_breaker', 'fix_o2', 'day212_log'].filter((id) => !this.done(id));
        if (left.length) return this.overlay.say("TANK: Can't sleep with the ship falling apart.", 2);
        this.complete('sleep');
      },
    });

    this.every(() => {
      const aPowered = this.repairs.state.modulePower.ModuleA > 0;
      for (const l of lights) if (l.userData.moduleA) l.intensity = aPowered ? 14 : 0;
      this.flags.dark = !aPowered && this.controller.position.z < -8.5;
    });

    this.controller.teleport(V(0, 1.6, 0), Math.PI * 0.0);
    this.controller.setBounds(V(-1.6, 0.6, -13.4), V(1.6, 2.6, 1.4));
  }

  // ======================================================== PHASE 6: KeysIncidentCombat
  _buildKeysIncidentCombat() {
    this.scene.background = new THREE.Color(0x000002);
    this.scene.fog = new THREE.FogExp2(0x2a2d31, 0.08);
    this.flags.showShip = true;
    this._lights({ hemi: 0.12, color: 0xbfd0ff, ground: 0x222222 });
    const quilt = Materials.quilted();
    quilt.side = THREE.DoubleSide;
    quilt.color = new THREE.Color(0x8a8a86);
    // Corridor z 2 → -10, Module B z -10 → -26.
    this.add(buildModule({ w: 3, h: 3, z0: 2, z1: -10, material: quilt, holes: { front: { cx: 0, cy: 1.5, w: 2.4, h: 2.4 } } }));
    this.add(
      buildModule({
        w: 6,
        h: 4,
        z0: -10,
        z1: -26,
        material: quilt,
        holes: {
          back: { cx: 0, cy: 1.5, w: 2.4, h: 2.4 },
          left: { cx: -2, cy: 2.2, w: 2.5, h: 1.4 },
          right: { cx: 2, cy: 2.2, w: 2.5, h: 1.4 },
        },
      })
    );
    const jupiter = makeJupiter(160);
    jupiter.position.set(300, 0, -18);
    const jlight = new THREE.DirectionalLight(0xffa04a, 1.6);
    jlight.position.set(300, 0, -18);
    this.add(jupiter, jlight);

    // Face-Keys multiplying outside the windows (escalation stage 1).
    const outside = [];
    for (let i = 0; i < 26; i++) {
      const k = makeFaceKey(1 + Math.random());
      const side = i % 2 ? 1 : -1;
      k.position.set(side * (5 + Math.random() * 8), Math.random() * 5 - 0.5, -12 - Math.random() * 14);
      k.visible = false;
      k.userData.reveal = 3 + i * 0.6;
      this.add(k);
      outside.push(k);
    }

    const lights = [];
    for (const z of [0, -5, -13, -18, -23]) {
      const l = new THREE.PointLight(0xdfe8ff, 7, 9, 2);
      l.position.set(0, z < -10 ? 3.7 : 2.8, z);
      this.add(l);
      lights.push(l);
    }
    let flick = 0;
    this.every((dt) => {
      flick -= dt;
      if (flick <= 0) {
        flick = 0.05 + Math.random() * (this.vitals.stress > 60 ? 0.3 : 1.2);
        const on = Math.random() > 0.25;
        for (const l of lights) l.intensity = on ? 7 * (0.6 + Math.random() * 0.4) : 0.3;
        this.flags.dark = !on;
      }
      for (const k of outside) {
        if (this.time - this.flags.t0 > k.userData.reveal) k.visible = true;
        k.position.y += Math.sin(this.time * 0.5 + k.id) * dt * 0.1;
        k.lookAt(this.camera.position);
      }
      // Corridor is narrower than Module B.
      const inB = this.controller.position.z < -10.2;
      if (inB) this.controller.setBounds(V(-2.6, 0.6, -25.5), V(2.6, 3.4, -10.4));
      else this.controller.setBounds(V(-1.1, 0.6, -10.6), V(1.1, 2.4, 1.4));
    });
    this.flags.t0 = this.time;

    // Fixed CAM-03 security camera in Module B's ceiling corner (PiP + scene 6.2).
    this.cam03 = new THREE.PerspectiveCamera(78, 16 / 9, 0.05, 600);
    this.cam03.position.set(2.7, 3.8, -10.7);
    this.cam03.lookAt(0, 1, -20);
    const camBody = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.15, 0.3), Materials.flat(0x222222));
    camBody.position.copy(this.cam03.position);
    const camLed = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 6), new THREE.MeshBasicMaterial({ color: 0xff0000 }));
    camLed.position.copy(this.cam03.position).add(V(-0.08, -0.05, -0.16));
    this.add(camBody, camLed);

    // Scene 6.1: the card, tape-stop and static.
    this.controller.enabled = false;
    this.overlay.showCard('2 HOURS LATER..', 2.5);
    this.audio.tapeStop();
    this.audio.setStatic(0.15);
    this.seq.at(2.6, () => {
      this.controller.enabled = true;
      this.controller.flashlight.intensity = 60;
      this.overlay.say('TANK: Guys? ...Why is it so foggy in here?', 3);
    });

    // Scene 6.2–6.3: CAM-03 and Mateo's blackbox.
    this.every(() => {
      if (!this.done('reach_module_b') && this.controller.position.z < -11) {
        this.complete('reach_module_b');
        this.overlay.setMode(OverlayMode.Cam03ModuleB);
        this.seq.at(1.5, () => this.overlay.queueBlackbox('algo'));
      }
    });

    // Scene 6.4: weapon locker.
    const locker = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.8, 0.5), Materials.flat(0x3b4048, { metalness: 0.7 }));
    locker.position.set(2.65, 0.9, -14);
    this.add(locker);
    this.interact(locker, {
      label: () => (this.done('get_gun') ? 'Empty locker' : 'Break open the weapon locker'),
      onUse: () => {
        if (this.done('get_gun')) return;
        if (!this.flags.killed_algo) return this.overlay.say("TANK: It's locked... Mateo has the code. MATEO?!", 2.5);
        const carbine = new Weapon(this.bus, 'carbine');
        this.controller.equip(carbine);
        this.overlay.returnMode = OverlayMode.Standard3D;
        if (!this.overlay.blackbox) this.overlay.setMode(OverlayMode.Standard3D);
        this.overlay.setPip(true);
        this.overlay.say(`TANK: ${STATUS_LOGS.gun}`, 3);
        this.controller.addShake(0.4);
        this.audio.burst({ freq: 300, dur: 0.3, gain: 0.6 });
        this.complete('get_gun');
        this.seq.at(1.5, () => this._wave(1));
      },
    });

    // Waves (scenes 6.5–6.7) and the closing blackbox.
    this.flags.wave = 0;
    this.every(() => {
      const w = this.flags.wave;
      if (w === 0 || this.swarm.alive.length > 0 || this.flags.waveSpawning) return;
      if (w < 3) {
        this.flags.waveSpawning = true;
        this.seq.at(1.5, () => {
          this.flags.waveSpawning = false;
          this._wave(w + 1);
        });
      } else if (!this.done('survive_waves')) {
        this.complete('survive_waves');
        this.overlay.queueBlackbox('nico');
        this.overlay.say('TANK: Pod bay. GET TO THE POD.', 3);
      }
    });

    // Scene 6.9 exit: pod bay door.
    const podDoor = new THREE.Mesh(new THREE.BoxGeometry(2, 2.6, 0.1), new THREE.MeshStandardMaterial({ color: 0x553311, emissive: 0x331100 }));
    podDoor.position.set(0, 1.4, -25.9);
    this.add(podDoor);
    this.interact(podDoor, {
      label: 'Open the pod bay',
      onUse: () => {
        if (!this.done('survive_waves')) return this.overlay.say('Pod bay sealed during combat lockdown.', 2);
        if (this.overlay.blackboxBusy) return;
        this.complete('reach_pod');
      },
    });

    this.controller.teleport(V(0, 1.6, 0.5), 0);
  }

  _wave(n) {
    this.flags.wave = n;
    const center = { x: 0, y: 2, z: -21 };
    if (n === 1) {
      this.swarm.spawnWave('A', 4, center, 3.5);
      this.overlay.say('Keys breaching Module B!', 2);
    } else if (n === 2) {
      this.swarm.spawnWave('A', 6, center, 4.5);
      const breach = this.repairs.addFault(FaultKind.HullBreach, 'ModuleB', 0.8);
      this._breachAt(breach, V(2.94, 1.4, -18), -1);
      this.overlay.queueBlackbox('dash');
    } else if (n === 3) {
      this.swarm.spawn('B', { x: -1.6, y: 0.3, z: -25 }, { floorY: 0.3 });
      this.swarm.spawn('B', { x: 1.6, y: 0.3, z: -25 }, { floorY: 0.3 });
      this.overlay.queueBlackbox('felix');
      this.audio.sting();
    }
  }

  // ======================================================== PHASE 7: EscapeAftermath
  _buildEscapeAftermath() {
    this.scene.background = new THREE.Color(0x000002);
    this._lights({ hemi: 0.3 });
    const pod = new THREE.Group();
    const shell = new THREE.Mesh(new THREE.SphereGeometry(1.6, 24, 18), Materials.quilted());
    shell.material.side = THREE.BackSide;
    shell.position.y = 1.4;
    pod.add(shell);
    const podLight = new THREE.PointLight(0xff3322, 6, 5, 2);
    podLight.position.set(0, 2.5, 0);
    pod.add(podLight);
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.03, 8, 16, Math.PI), Materials.flat(0xffcc00, { emissive: 0x332200 }));
    handle.position.set(0, 1.3, -1.0);
    pod.add(handle);
    const hammer = [0, 1, 2].map((i) => {
      const k = makeFaceKey(0.9);
      k.position.set(-0.5 + i * 0.5, 1.6, -1.8);
      pod.add(k);
      return k;
    });
    this.add(pod);
    this.every(() => {
      if (!pod.visible) return;
      hammer.forEach((k, i) => {
        k.position.z = -1.75 - Math.abs(Math.sin(this.time * 5 + i)) * 0.3;
        k.lookAt(this.camera.position);
      });
      if (Math.sin(this.time * 5) > 0.97) this.audio.burst({ freq: 300, dur: 0.1, gain: 0.4 });
    });
    this.controller.seatYaw = 0;
    this.controller.teleport(V(0, 1.4, 0.3), 0, -0.1);
    this.controller.setMode('seated');

    // Aftermath sets, hidden until their beat.
    const beach = new THREE.Group();
    beach.visible = false;
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(400, 400, 80, 80), new THREE.MeshPhysicalMaterial({ color: 0x2a4a5e, roughness: 0.2, clearcoat: 1 }));
    sea.rotation.x = -Math.PI / 2;
    sea.position.set(0, -0.1, -200);
    const sand = new THREE.Mesh(new THREE.PlaneGeometry(400, 60), Materials.flat(0x9c8b6a));
    sand.rotation.x = -Math.PI / 2;
    sand.position.set(0, 0, 25);
    const wreck = new THREE.Mesh(new THREE.SphereGeometry(1.6, 20, 16), Materials.flat(0xdddddd, { metalness: 0.4 }));
    wreck.position.set(-3, 0.3, -6);
    beach.add(sea, sand, wreck);
    const flashes = [];
    for (let i = 0; i < 10; i++) {
      const agent = makeCrew(i % 3 ? 0x111111 : 0x3a3a44);
      const a = (i / 10) * Math.PI * 1.4 - 0.2;
      agent.position.set(Math.cos(a) * 2.6, 0, 2.5 - Math.sin(a) * 2.6);
      agent.lookAt(0, 0, 2);
      beach.add(agent);
      const f = new THREE.PointLight(0xffffff, 0, 6, 2);
      f.position.set(agent.position.x, 1.7, agent.position.z);
      beach.add(f);
      flashes.push(f);
    }
    const tiled = new THREE.Group();
    tiled.visible = false;
    const room = makeRoom(4, 3, 4, Materials.tiles());
    const tube = new THREE.PointLight(0xe8fff4, 10, 8, 2);
    tube.position.set(0, 2.9, 0);
    tiled.add(room, tube);
    tiled.position.set(0, 0, 100);
    const lounge = new THREE.Group();
    lounge.visible = false;
    lounge.add(makeRoom(5, 2.8, 5, Materials.flat(0x5c5348, { side: THREE.BackSide })));
    const couch = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.5, 0.9), Materials.flat(0x3c2a22));
    couch.position.set(0, 0.25, 0);
    const table = new THREE.Mesh(new THREE.BoxGeometry(1, 0.4, 0.6), Materials.flat(0x2b2018));
    table.position.set(0, 0.2, -1.2);
    const lastKey = makeFaceKey(0.25);
    lastKey.position.set(0, 0.45, -1.2);
    lastKey.rotation.x = -Math.PI / 2;
    const tv = new THREE.PointLight(0x8899ff, 3, 6, 2);
    tv.position.set(1.5, 1, -2);
    lounge.add(couch, table, lastKey, tv);
    lounge.position.set(0, 0, 200);
    this.add(beach, tiled, lounge);

    this.every((dt) => {
      if (beach.visible) {
        const a = sea.geometry.attributes.position;
        for (let i = 0; i < a.count; i++) a.setZ(i, Math.sin(a.getX(i) * 0.15 + this.time * 1.6) * 0.35 + Math.cos(a.getY(i) * 0.2 + this.time) * 0.25);
        a.needsUpdate = true;
        for (const f of flashes) f.intensity = Math.random() < dt * 2.5 ? 60 : Math.max(0, f.intensity - dt * 600);
      }
    });

    this.interact(handle, {
      label: 'Pull the pod launch handle',
      onUse: () => {
        if (this.done('launch_pod')) return;
        this.complete('launch_pod');
        this.controller.lookOnly = true;
        const s = this.seq;
        s.at(0, () => {
          this.audio.burst({ freq: 120, dur: 1.4, gain: 0.9 });
          this.controller.shakeBase = 1.0;
          this.audio.setRumble(1);
        });
        s.at(1.5, () => {
          hammer.forEach((k) => (k.visible = false));
          this.overlay.setMode(OverlayMode.RetrievedFootage, { footageIndex: 5 });
          this.scene.background = new THREE.Color(0xff6a1a);
          podLight.color.set(0xff8833);
          podLight.intensity = 20;
        });
        s.at(6, () => {
          this.audio.burst({ freq: 900, dur: 0.3, gain: 0.7 });
          this.controller.shakeBase = 0.3;
          this.overlay.say('[parachute deploys]', 2);
        });
        s.at(8.5, () => {
          pod.visible = false;
          beach.visible = true;
          this.overlay.setMode(OverlayMode.Standard3D);
          this.scene.background = new THREE.Color(0x8c9aa6);
          this.scene.fog = new THREE.Fog(0x8c9aa6, 20, 260);
          this.audio.setRumble(0.1);
          this.controller.shakeBase = 0.08;
          this.controller.seatYaw = Math.PI;
          this.controller.teleport(V(0, 0.8, 2), Math.PI, -0.15);
          this.overlay.say('AGENT: Sir! Sir, can you hear me? Get him out of the water!', 4);
        });
        s.at(12.5, () => this.overlay.say('REPORTERS: Mr. Hollister! What happened up there? Where is the rest of the crew?', 4));
        s.at(17, () => this.overlay.showNews('post', 9));
        s.at(26, () => {
          beach.visible = false;
          tiled.visible = true;
          this.scene.fog = null;
          this.scene.background = new THREE.Color(0x000000);
          this.controller.shakeBase = 0;
          this.audio.setRumble(0);
          this.controller.seatYaw = 0;
          this.controller.teleport(V(0, 1.2, 101.2), 0, -0.1);
          this.audio.tone({ freq: 120, dur: 8, gain: 0.03, type: 'sawtooth' });
        });
        s.at(34, () => {
          tiled.visible = false;
          lounge.visible = true;
          this.controller.teleport(V(0, 0.6, 200), 0, 1.35);
        });
        s.at(40, () => {
          this.overlay.showMemorial();
          this.audio.pianoNote();
        });
        s.at(50, () => {
          this.overlay.setMode(OverlayMode.Standard3D);
          this.controller.teleport(V(0, 0.75, 200.2), 0, -0.55);
          for (const e of lastKey.userData.face.userData.eyes) e.scale.y = 1;
          this.audio.sting();
        });
        s.at(55, () => this.complete('aftermath_done'));
      },
    });
  }
}
