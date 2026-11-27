import { v3, add, sub, scale, dot, dist, norm, copyInto } from '../core/vec.js';

// Key entity brain (bible sections 3 and 6). Engine-agnostic: it owns a plain
// {x,y,z} position the renderer copies onto its mesh every frame.
//
// Form 'A' = floating brass face-Key (zero-g stalker, only moves unseen).
// Form 'B' = eldritch arachnid Key Hunter (beam, lunge, pack hunter).
//
// Events: key:state, key:pressTick, key:beamCharge, key:beamTick, key:lungeHit,
//         key:staggered, key:died

export const KeyState = Object.freeze({
  Dormant: 'Dormant',
  Drift: 'Drift',
  Stalk: 'Stalk',
  PressAttack: 'PressAttack',
  BeamCharge: 'BeamCharge',
  Beam: 'Beam',
  Lunge: 'Lunge',
  Stagger: 'Stagger',
  Dead: 'Dead',
});

export const KEY_FORMS = {
  A: {
    health: 75,
    aggroRange: 18,
    attackRange: 2.5,
    driftSpeed: 0.4,
    pressDps: 6,
    pressStress: 20,
    staggerTime: 0.6,
    seenDot: 0.85,
  },
  B: {
    health: 220,
    aggroRange: 30,
    stalkSpeed: 3.5,
    beamRange: 12,
    beamCharge: 0.8,
    beamTime: 1.5,
    beamDps: 15,
    beamConeDeg: 6,
    beamCooldown: 4,
    lungeRange: 4,
    lungeSpeed: 7,
    lungeTime: 0.8,
    lungeDamage: 25,
    lungeCooldown: 3,
    staggerTime: 1.2,
    limpTime: 3,
    limpFactor: 0.6,
  },
};

export const PROXIMITY_RADIUS = 15;

let nextKeyId = 1;

export class KeyEntityAI {
  constructor(bus, { form = 'A', position = v3(), floorY = null } = {}) {
    if (!KEY_FORMS[form]) throw new Error(`Unknown key form ${form}`);
    this.bus = bus;
    this.id = `key_${nextKeyId++}`;
    this.form = form;
    this.cfg = KEY_FORMS[form];
    this.position = { ...position };
    this.floorY = floorY;
    this.health = this.cfg.health;
    this.state = KeyState.Dormant;
    this.prevState = KeyState.Dormant;
    this.stateTime = 0;
    this.eyesOpen = false;
    this.facing = v3(0, 0, 1);
    this.tumble = v3(Math.random() * 0.3, Math.random() * 0.3, Math.random() * 0.3);
    this.beamDir = null;
    this.lungeDir = null;
    this.cooldowns = { beam: 0, lunge: 0 };
    this.limp = 0;
    this.lungeLanded = false;
  }

  get alive() {
    return this.state !== KeyState.Dead;
  }

  proximity(playerPos) {
    if (!this.alive) return 0;
    return Math.max(0, 1 - dist(this.position, playerPos) / PROXIMITY_RADIUS);
  }

  _set(state) {
    if (state === this.state) return;
    if (state === KeyState.Stagger) this.prevState = this.state === KeyState.Stagger ? this.prevState : this.state;
    this.state = state;
    this.stateTime = 0;
    this.bus.emit('key:state', { key: this, state });
  }

  // ctx: { playerPos, playerForward, los: boolean }
  update(dt, ctx) {
    if (!this.alive) {
      this.stateTime += dt;
      return;
    }
    this.stateTime += dt;
    for (const k of Object.keys(this.cooldowns)) this.cooldowns[k] = Math.max(0, this.cooldowns[k] - dt);
    this.limp = Math.max(0, this.limp - dt);

    const toPlayer = sub(ctx.playerPos, this.position);
    const d = Math.hypot(toPlayer.x, toPlayer.y, toPlayer.z);
    const dir = norm(toPlayer);
    const fromPlayer = scale(dir, -1);
    const seen = ctx.los && dot(ctx.playerForward, fromPlayer) > (this.cfg.seenDot ?? 0.85);

    // Face always re-orients toward the player (~2 s to settle).
    this.facing = norm(add(scale(this.facing, 1 - Math.min(1, dt * 1.5)), scale(dir, Math.min(1, dt * 1.5))));

    if (this.state === KeyState.Stagger) {
      if (this.stateTime >= this.cfg.staggerTime) this._set(this.prevState === KeyState.Dormant ? KeyState.Dormant : this.form === 'A' ? KeyState.Drift : KeyState.Stalk);
      return;
    }

    if (this.form === 'A') this._updateA(dt, ctx, d, dir, seen);
    else this._updateB(dt, ctx, d, dir);

    if (this.floorY !== null) this.position.y = Math.max(this.floorY, this.position.y);
  }

  _updateA(dt, ctx, d, dir, seen) {
    const c = this.cfg;
    this.eyesOpen = !seen;
    switch (this.state) {
      case KeyState.Dormant:
        if (d < c.aggroRange) this._set(KeyState.Drift);
        break;
      case KeyState.Drift:
        if (!seen) copyInto(this.position, add(this.position, scale(dir, c.driftSpeed * dt)));
        if (d < c.attackRange) this._set(KeyState.PressAttack);
        else if (d > c.aggroRange * 1.5) this._set(KeyState.Dormant);
        break;
      case KeyState.PressAttack:
        // Cling to the visor: hold ~0.6 m from the player's face.
        copyInto(this.position, add(ctx.playerPos, scale(dir, -0.6)));
        this.bus.emit('key:pressTick', { key: this, damage: c.pressDps * dt, stress: c.pressStress * dt });
        break;
      default:
        this._set(KeyState.Drift);
    }
  }

  _updateB(dt, ctx, d, dir) {
    const c = this.cfg;
    this.eyesOpen = true;
    const speed = c.stalkSpeed * (this.limp > 0 ? c.limpFactor : 1);
    switch (this.state) {
      case KeyState.Dormant:
        if (d < c.aggroRange && ctx.los) this._set(KeyState.Stalk);
        break;
      case KeyState.Stalk:
        if (d > 2) copyInto(this.position, add(this.position, scale(dir, speed * dt)));
        if (d < c.lungeRange && this.cooldowns.lunge === 0) {
          this.lungeDir = dir;
          this.lungeLanded = false;
          this._set(KeyState.Lunge);
        } else if (d < c.beamRange && ctx.los && this.cooldowns.beam === 0) {
          this._set(KeyState.BeamCharge);
          this.bus.emit('key:beamCharge', { key: this });
        }
        break;
      case KeyState.BeamCharge:
        if (this.stateTime >= c.beamCharge) {
          this.beamDir = dir; // locked at fire time: players can dodge
          this._set(KeyState.Beam);
        }
        break;
      case KeyState.Beam: {
        const cosCone = Math.cos((c.beamConeDeg * Math.PI) / 180);
        if (ctx.los && dot(this.beamDir, dir) > cosCone) {
          this.bus.emit('key:beamTick', { key: this, damage: c.beamDps * dt });
        }
        if (this.stateTime >= c.beamTime) {
          this.cooldowns.beam = c.beamCooldown;
          this.beamDir = null;
          this._set(KeyState.Stalk);
        }
        break;
      }
      case KeyState.Lunge:
        copyInto(this.position, add(this.position, scale(this.lungeDir, c.lungeSpeed * dt)));
        if (!this.lungeLanded && d < 1.2) {
          this.lungeLanded = true;
          this.bus.emit('key:lungeHit', { key: this, damage: c.lungeDamage });
        }
        if (this.stateTime >= c.lungeTime) {
          this.cooldowns.lunge = c.lungeCooldown;
          this._set(KeyState.Stalk);
        }
        break;
      default:
        this._set(KeyState.Stalk);
    }
  }

  // hit: { head: boolean }
  takeDamage(amount, { head = false } = {}) {
    if (!this.alive) return;
    this.health -= amount;
    if (this.health <= 0) {
      this.health = 0;
      this._set(KeyState.Dead);
      this.bus.emit('key:died', { key: this });
      return;
    }
    const staggers = this.form === 'A' ? amount >= 20 || head : head;
    if (this.form === 'B' && !head) this.limp = this.cfg.limpTime;
    if (staggers) {
      if (this.state === KeyState.Beam || this.state === KeyState.BeamCharge) this.cooldowns.beam = this.cfg.beamCooldown;
      this._set(KeyState.Stagger);
      this.bus.emit('key:staggered', { key: this });
    }
  }
}

// Owns all live Keys, spawns waves, and reports the strongest horror signal.
export class KeySwarmDirector {
  constructor(bus, { onSpawn = () => {}, onDespawn = () => {} } = {}) {
    this.bus = bus;
    this.keys = [];
    this.onSpawn = onSpawn;
    this.onDespawn = onDespawn;
    this.kills = 0;
    bus.on('key:died', () => (this.kills += 1));
  }

  spawn(form, position, opts = {}) {
    const key = new KeyEntityAI(this.bus, { form, position, ...opts });
    this.keys.push(key);
    this.onSpawn(key);
    return key;
  }

  spawnWave(form, count, center, radius, opts = {}) {
    const out = [];
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      const p = v3(center.x + Math.cos(a) * radius, center.y + ((i % 3) - 1) * 0.8, center.z + Math.sin(a) * radius);
      out.push(this.spawn(form, p, opts));
    }
    return out;
  }

  get alive() {
    return this.keys.filter((k) => k.alive);
  }

  byId(id) {
    return this.keys.find((k) => k.id === id) ?? null;
  }

  update(dt, ctx) {
    let maxProximity = 0;
    let eyeContact = false;
    for (const k of this.keys) {
      k.update(dt, typeof ctx.losFor === 'function' ? { ...ctx, los: ctx.losFor(k) } : ctx);
      maxProximity = Math.max(maxProximity, k.proximity(ctx.playerPos));
      if (k.alive && k.eyesOpen && k.proximity(ctx.playerPos) > 0.3) eyeContact = true;
    }
    // Despawn corpses after 8 s.
    for (const k of this.keys.filter((k) => !k.alive && k.stateTime > 8)) this.onDespawn(k);
    this.keys = this.keys.filter((k) => k.alive || k.stateTime <= 8);
    return { maxProximity, eyeContact };
  }

  // Keys within `radius` of a point (used to block repairs).
  near(point, radius) {
    return this.alive.filter((k) => dist(k.position, point) < radius);
  }

  clear() {
    for (const k of this.keys) this.onDespawn(k);
    this.keys = [];
  }
}
