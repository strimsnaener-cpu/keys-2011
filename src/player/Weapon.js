// Data-driven weapons (bible section 6). Engine-agnostic: fire() returns what
// the controller should apply (recoil, zero-g impulse) and the renderer shows.
export const WEAPONS = {
  pistol: {
    name: 'Pad security pistol',
    damage: 18,
    mag: 12,
    reserve: 36,
    rps: 4,
    auto: false,
    recoilPitch: 1.6,
    recoilYaw: 0.5,
    zeroGImpulse: 0.15,
    reloadTime: 1.4,
    range: 60,
  },
  carbine: {
    name: 'Module B carbine',
    damage: 28,
    mag: 30,
    reserve: 90,
    rps: 10,
    auto: true,
    recoilPitch: 0.9,
    recoilYaw: 0.7,
    zeroGImpulse: 0.08,
    reloadTime: 2.0,
    range: 80,
  },
};

export class Weapon {
  constructor(bus, id, rng = Math.random) {
    const def = WEAPONS[id];
    if (!def) throw new Error(`Unknown weapon ${id}`);
    this.bus = bus;
    this.id = id;
    this.def = def;
    this.inMag = def.mag;
    this.reserve = def.reserve;
    this.lastShot = -Infinity;
    this.reloadingUntil = 0;
    this.rng = rng;
  }

  canFire(now) {
    return now >= this.reloadingUntil && this.inMag > 0 && now - this.lastShot >= 1 / this.def.rps;
  }

  // Returns null if it did not fire.
  fire(now) {
    if (now < this.reloadingUntil) return null;
    if (this.inMag <= 0) {
      this.bus.emit('weapon:dry', { weapon: this });
      this.lastShot = now;
      return null;
    }
    if (now - this.lastShot < 1 / this.def.rps) return null;
    this.lastShot = now;
    this.inMag -= 1;
    const shot = {
      damage: this.def.damage,
      range: this.def.range,
      recoilPitch: this.def.recoilPitch,
      recoilYaw: (this.rng() * 2 - 1) * this.def.recoilYaw,
      impulse: this.def.zeroGImpulse,
    };
    this.bus.emit('weapon:fired', { weapon: this, shot });
    return shot;
  }

  reload(now) {
    if (this.inMag === this.def.mag || this.reserve === 0 || now < this.reloadingUntil) return false;
    const take = Math.min(this.def.mag - this.inMag, this.reserve);
    this.reserve -= take;
    this.inMag += take;
    this.reloadingUntil = now + this.def.reloadTime;
    this.bus.emit('weapon:reload', { weapon: this });
    return true;
  }

  addAmmo(n) {
    this.reserve += n;
  }
}
