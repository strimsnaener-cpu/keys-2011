import { clamp } from '../core/vec.js';

// Health, stamina, suit fuel and Stress (bible section 6). Engine-agnostic.
// Events: vitals:damaged, vitals:died, vitals:stressTier
export const STRESS_TIERS = [
  { min: 0, vignette: 0, heartbeat: 0, sway: 1, chroma: 0, staticEvery: 0, hallucinate: false, interactMul: 1 },
  { min: 30, vignette: 0.25, heartbeat: 70, sway: 1.3, chroma: 0, staticEvery: 0, hallucinate: false, interactMul: 1 },
  { min: 60, vignette: 0.4, heartbeat: 110, sway: 1.8, chroma: 1, staticEvery: 6, hallucinate: false, interactMul: 1 },
  { min: 85, vignette: 0.55, heartbeat: 130, sway: 2.4, chroma: 1.6, staticEvery: 3, hallucinate: true, interactMul: 1.4 },
];

export class PlayerVitals {
  constructor(bus) {
    this.bus = bus;
    this.reset();
  }

  reset() {
    this.health = 100;
    this.stamina = 100;
    this.fuel = 100;
    this.stress = 0;
    this.idle = 0;
    this.tierIndex = 0;
    this.dead = false;
  }

  get tier() {
    return STRESS_TIERS[this.tierIndex];
  }

  get suitBreached() {
    return this.health < 40;
  }

  damage(amount, source = 'unknown') {
    if (this.dead || amount <= 0) return;
    this.health = clamp(this.health - amount, 0, 100);
    this.bus.emit('vitals:damaged', { amount, source, health: this.health });
    if (this.health === 0) {
      this.dead = true;
      this.bus.emit('vitals:died', { source });
    }
  }

  addStress(amount) {
    this.stress = clamp(this.stress + amount, 0, 100);
  }

  // Returns false when out of stamina/fuel.
  spend(kind, perSecond, dt) {
    const cost = perSecond * dt;
    if (this[kind] < cost) return false;
    this[kind] -= cost;
    this.idle = 0;
    return true;
  }

  // env: { maxKeyProximity 0..1, eyeContact, dark, keysNear (within 15 m), powered }
  update(dt, env) {
    if (this.dead) return;
    this.idle += dt;
    if (this.idle > 1.2) this.stamina = clamp(this.stamina + 12 * dt, 0, 100);

    let ds = 0;
    // Up to +20/s inside 3 m: proximity 0.8 = 3 m of the 15 m radius.
    if (env.maxKeyProximity > 0) ds += 20 * clamp(env.maxKeyProximity / 0.8, 0, 1) * dt;
    if (env.eyeContact) ds += 8 * dt;
    if (env.dark) ds += 2 * dt;
    if (!env.keysNear && env.powered) ds -= 6 * dt;
    this.stress = clamp(this.stress + ds, 0, 100);

    let idx = 0;
    for (let i = 0; i < STRESS_TIERS.length; i++) if (this.stress >= STRESS_TIERS[i].min) idx = i;
    if (idx !== this.tierIndex) {
      this.tierIndex = idx;
      this.bus.emit('vitals:stressTier', { tier: this.tier, index: idx });
    }
  }
}
