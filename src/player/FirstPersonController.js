import * as THREE from 'three';

// First-person controller: earth walking, seated look, zero-g/EVA 6DOF float,
// interaction raycasts, weapon firing with recoil and Newtonian zero-g push,
// camera shake and FOV kicks (bible sections 4 and 6).
//
// Controls: WASD move · mouse look · Shift sprint/boost · Space jump/up ·
// Ctrl down (zero-g) · Q/E roll (zero-g) · B brace (hold, zero-g) ·
// F interact (press/hold) · LMB fire · R reload · T flashlight ·
// C camcorder · V CAM-03 PiP · G toggle zero-g (debug)
export class FirstPersonController {
  constructor({ camera, dom, bus, vitals }) {
    this.camera = camera;
    this.dom = dom;
    this.bus = bus;
    this.vitals = vitals;

    this.mode = 'earth'; // 'earth' | 'seated' | 'zero'
    this.enabled = true;
    this.lookOnly = false;
    this.position = new THREE.Vector3(0, 1.7, 0);
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.quat = new THREE.Quaternion(); // zero-g orientation
    this.eyeHeight = 1.7;
    this.floorY = 0;
    this.bounds = null; // { min: Vector3, max: Vector3 }
    this.onGround = true;
    this.braced = false;
    this.seatYaw = 0;

    this.keys = new Set();
    this.pressed = new Set(); // keys pressed this frame
    this.mouseDown = false;
    this.mouseClicked = false;
    this.lookDelta = { x: 0, y: 0 };
    this.sensitivity = 0.0022;

    this.interactables = [];
    this.shootables = [];
    this.raycaster = new THREE.Raycaster();
    this.focus = null;
    this.interactRange = 2.6;

    this.weapon = null;
    this.onShotHit = () => {};
    this.recoil = { pitch: 0, yaw: 0 };

    this.shake = 0;
    this.shakeBase = 0;
    this.baseFov = camera.fov;
    this.fovTarget = camera.fov;
    this.swayMul = 1;
    this.time = 0;

    this.flashlight = new THREE.SpotLight(0xfff2dd, 0, 28, Math.PI / 7, 0.45, 1.4);
    this.flashlight.position.set(0, 0, 0);
    this.flashlight.target.position.set(0, 0, -1);
    camera.add(this.flashlight);
    camera.add(this.flashlight.target);

    this._bindInput();
  }

  _bindInput() {
    const d = this.dom;
    d.addEventListener('click', () => {
      if (document.pointerLockElement !== d) d.requestPointerLock?.();
    });
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      this.pressed.add(e.code);
      if (['Space', 'ControlLeft', 'KeyF'].includes(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('mousedown', (e) => {
      if (e.button === 0 && document.pointerLockElement === d) {
        this.mouseDown = true;
        this.mouseClicked = true;
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
    });
    window.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== d) return;
      this.lookDelta.x += e.movementX;
      this.lookDelta.y += e.movementY;
    });
  }

  wasPressed(code) {
    return this.pressed.has(code);
  }

  setMode(mode) {
    if (mode === this.mode) return;
    if (mode === 'zero') {
      // Carry the current view orientation into the quaternion.
      this.quat.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    } else if (this.mode === 'zero') {
      const e = new THREE.Euler().setFromQuaternion(this.quat, 'YXZ');
      this.yaw = e.y;
      this.pitch = THREE.MathUtils.clamp(e.x, -1.45, 1.45);
    }
    this.mode = mode;
    this.velocity.set(0, 0, 0);
    this.bus.emit('player:mode', { mode });
  }

  teleport(pos, yaw = 0, pitch = 0) {
    this.position.copy(pos);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = pitch;
    this.quat.setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
  }

  setBounds(min, max) {
    this.bounds = min && max ? { min: min.clone(), max: max.clone() } : null;
  }

  addShake(amount) {
    this.shake = Math.min(1.5, this.shake + amount);
  }

  forward(out = new THREE.Vector3()) {
    return this.camera.getWorldDirection(out);
  }

  equip(weapon) {
    this.weapon = weapon;
  }

  applyRecoil(shot) {
    this.recoil.pitch += THREE.MathUtils.degToRad(shot.recoilPitch);
    this.recoil.yaw += THREE.MathUtils.degToRad(shot.recoilYaw);
    this.fovTarget = this.baseFov - 1.2;
    if (this.mode === 'zero' && !this.braced) {
      this.velocity.addScaledVector(this.forward(), -shot.impulse);
    }
  }

  update(dt, now) {
    this.time += dt;
    const k = (c) => this.keys.has(c);
    const active = this.enabled;

    // Look.
    const sens = this.sensitivity;
    const dx = active ? this.lookDelta.x * sens : 0;
    const dy = active ? this.lookDelta.y * sens : 0;
    this.lookDelta.x = this.lookDelta.y = 0;

    // Recoil recovers 8/s.
    const rp = this.recoil.pitch;
    const ry = this.recoil.yaw;
    this.recoil.pitch *= Math.max(0, 1 - 8 * dt);
    this.recoil.yaw *= Math.max(0, 1 - 8 * dt);
    const recoilDp = rp - this.recoil.pitch;
    const recoilDy = ry - this.recoil.yaw;

    if (this.mode === 'zero') {
      const qYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -dx);
      const qPitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -dy);
      let roll = 0;
      if (active && k('KeyQ')) roll += 1.4 * dt;
      if (active && k('KeyE')) roll -= 1.4 * dt;
      const qRoll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll);
      this.quat.multiply(qYaw).multiply(qPitch).multiply(qRoll);
      // Recoil in zero-g kicks along local pitch.
      this.quat.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), recoilDp));
      this.quat.normalize();
      this.camera.quaternion.copy(this.quat);
    } else {
      this.yaw -= dx + recoilDy;
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy + recoilDp, -1.45, 1.45);
      if (this.mode === 'seated') this.yaw = THREE.MathUtils.clamp(this.yaw, this.seatYaw - 1.6, this.seatYaw + 1.6);
      this.camera.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    }

    // Move.
    if (active && !this.lookOnly) {
      if (this.mode === 'earth') this._moveEarth(dt, k);
      else if (this.mode === 'zero') this._moveZero(dt, k);
    }
    if (this.mode === 'earth' && !this.lookOnly) this._gravity(dt);

    this.position.addScaledVector(this.velocity, dt);
    this._clampBounds();

    // Shake + sway (sway scales with Stress tier).
    this.shake = Math.max(this.shakeBase, this.shake - dt * 1.6);
    const s = this.shake * 0.04;
    const sway = 0.0025 * this.swayMul;
    this.camera.position.set(
      this.position.x + (Math.random() - 0.5) * s,
      this.position.y + (Math.random() - 0.5) * s + Math.sin(this.time * 1.3) * sway,
      this.position.z + (Math.random() - 0.5) * s
    );
    this.camera.rotateZ((Math.random() - 0.5) * s * 0.3 + Math.sin(this.time * 0.9) * sway * 0.5);

    this.camera.fov += (this.fovTarget - this.camera.fov) * Math.min(1, dt * 6);
    this.fovTarget += (this.baseFov - this.fovTarget) * Math.min(1, dt * 3);
    this.camera.updateProjectionMatrix();

    if (active) {
      if (this.wasPressed('KeyT')) this.flashlight.intensity = this.flashlight.intensity > 0 ? 0 : 60;
      this._interact(dt);
      this._weapon(now);
    }
  }

  // Call once at the very end of the frame so every system can read wasPressed().
  endFrame() {
    this.pressed.clear();
    this.mouseClicked = false;
  }

  _moveEarth(dt, k) {
    const f = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const r = new THREE.Vector3(-f.z, 0, f.x);
    const wish = new THREE.Vector3();
    if (k('KeyW')) wish.add(f);
    if (k('KeyS')) wish.sub(f);
    if (k('KeyD')) wish.add(r);
    if (k('KeyA')) wish.sub(r);
    const moving = wish.lengthSq() > 0;
    wish.normalize();
    let speed = 3.2;
    if (moving && k('ShiftLeft') && this.vitals.spend('stamina', 18, dt)) speed = 5.6;
    this.velocity.x = wish.x * speed;
    this.velocity.z = wish.z * speed;
    if (this.onGround && this.wasPressed('Space')) {
      this.velocity.y = 4.2;
      this.onGround = false;
    }
  }

  _gravity(dt) {
    this.velocity.y -= 9.81 * dt;
    const ground = this.floorY + this.eyeHeight;
    if (this.position.y + this.velocity.y * dt <= ground) {
      this.position.y = ground;
      this.velocity.y = 0;
      this.onGround = true;
    }
  }

  _moveZero(dt, k) {
    const local = new THREE.Vector3();
    if (k('KeyW')) local.z -= 1;
    if (k('KeyS')) local.z += 1;
    if (k('KeyD')) local.x += 1;
    if (k('KeyA')) local.x -= 1;
    if (k('Space')) local.y += 1;
    if (k('ControlLeft')) local.y -= 1;
    this.braced = k('KeyB');
    let accel = 1.6; // handrail pushes
    if (local.lengthSq() > 0 && k('ShiftLeft') && this.vitals.spend('fuel', 18, dt)) accel = 4.2; // suit RCS
    local.normalize().applyQuaternion(this.quat);
    this.velocity.addScaledVector(local, accel * dt);
    const damping = this.braced ? 6 : 0.35;
    this.velocity.multiplyScalar(Math.max(0, 1 - damping * dt));
    if (this.velocity.length() > 4.5) this.velocity.setLength(4.5);
  }

  _clampBounds() {
    if (!this.bounds) return;
    const { min, max } = this.bounds;
    for (const a of ['x', 'y', 'z']) {
      if (this.position[a] < min[a]) {
        this.position[a] = min[a];
        if (this.mode === 'zero') this.velocity[a] *= -0.3; // soft bounce off quilted walls
      } else if (this.position[a] > max[a]) {
        this.position[a] = max[a];
        if (this.mode === 'zero') this.velocity[a] *= -0.3;
      }
    }
  }

  _ray(range) {
    this.raycaster.set(this.camera.position, this.forward());
    this.raycaster.far = range;
  }

  _interact(dt) {
    this._ray(this.interactRange);
    const hits = this.raycaster.intersectObjects(this.interactables.filter((o) => o.visible), true);
    let target = null;
    for (const h of hits) {
      let o = h.object;
      while (o && !o.userData.interact) o = o.parent;
      if (o && o.userData.interact && !(o.userData.interact.enabled === false)) {
        target = o;
        break;
      }
    }
    this.focus = target;
    const it = target?.userData.interact;
    this.bus.emit('player:focus', { label: it ? `[F] ${typeof it.label === 'function' ? it.label() : it.label}` : null });
    if (!it) return;
    const mul = this.vitals.tier.interactMul;
    if (this.wasPressed('KeyF')) it.onUse?.(this, target);
    if (this.keys.has('KeyF')) it.onHold?.(dt / mul, this, target);
  }

  _weapon(now) {
    const w = this.weapon;
    if (!w) return;
    if (this.wasPressed('KeyR')) w.reload(now);
    const trigger = w.def.auto ? this.mouseDown : this.mouseClicked;
    if (!trigger) return;
    const shot = w.fire(now);
    if (!shot) return;
    this.applyRecoil(shot);
    this._ray(shot.range);
    const hits = this.raycaster.intersectObjects(this.shootables.filter((o) => o.visible), true);
    if (hits.length) {
      const h = hits[0];
      let o = h.object;
      let head = false;
      while (o && !o.userData.shootable) {
        if (o.userData.part === 'head') head = true;
        o = o.parent;
      }
      if (o?.userData.part === 'head') head = true;
      if (o) this.onShotHit(o, h.point, { head, damage: shot.damage });
    }
  }
}
