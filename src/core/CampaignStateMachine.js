import { PHASE_ORDER, PHASE_DEFS } from '../data/phases.js';

// Drives the seven campaign phases. A phase advances only when every
// objective is complete. Timers (e.g. the departure countdown) persist
// across phases until a phase stops them; expiry fails the current phase.
//
// Events: phase:enter, phase:exit, objective:complete, phase:ready,
//         timer:tick, timer:expired, campaign:failed, campaign:complete
export class CampaignStateMachine {
  constructor(bus, { order = PHASE_ORDER, defs = PHASE_DEFS } = {}) {
    this.bus = bus;
    this.order = order;
    this.defs = defs;
    this.index = -1;
    this.done = new Set();
    this.timers = new Map(); // name -> seconds remaining
    this.finished = false;
  }

  get current() {
    return this.order[this.index] ?? null;
  }

  get def() {
    return this.defs[this.current];
  }

  start(phase = this.order[0]) {
    const i = this.order.indexOf(phase);
    if (i < 0) throw new Error(`Unknown phase: ${phase}`);
    this.finished = false;
    this.timers.clear(); // chapter select starts clean
    this._enter(i);
  }

  _enter(i) {
    if (this.index >= 0 && this.current) this.bus.emit('phase:exit', { phase: this.current });
    this.index = i;
    this.done.clear();
    const def = this.def;
    for (const [name, secs] of Object.entries(def.startTimers ?? {})) this.timers.set(name, secs);
    for (const name of def.stopTimers ?? []) this.timers.delete(name);
    this.bus.emit('phase:enter', { phase: this.current, def, index: i });
  }

  objectives() {
    return this.def.objectives.map((o) => ({ ...o, done: this.done.has(o.id) }));
  }

  isComplete(id) {
    return this.done.has(id);
  }

  completeObjective(id) {
    if (!this.def.objectives.some((o) => o.id === id)) return false;
    if (this.done.has(id)) return false;
    this.done.add(id);
    this.bus.emit('objective:complete', { phase: this.current, id });
    if (this.canAdvance()) this.bus.emit('phase:ready', { phase: this.current });
    return true;
  }

  canAdvance() {
    return this.def.objectives.every((o) => this.done.has(o.id));
  }

  advance() {
    if (!this.canAdvance()) return false;
    if (this.index >= this.order.length - 1) {
      this.finished = true;
      this.bus.emit('phase:exit', { phase: this.current });
      this.bus.emit('campaign:complete', {});
      return true;
    }
    this._enter(this.index + 1);
    return true;
  }

  // Debug / chapter select.
  jumpTo(phase) {
    this.start(phase);
  }

  fail(reason) {
    this.bus.emit('campaign:failed', { phase: this.current, reason });
    const restartTimers = this.def.startTimers ?? {};
    for (const [name, secs] of Object.entries(restartTimers)) this.timers.set(name, secs);
    // A timer that started in an earlier phase restarts from that phase.
    if (reason?.startsWith('timer:')) {
      const name = reason.slice(6);
      const origin = this.order.findIndex((p) => this.defs[p].startTimers?.[name] !== undefined);
      if (origin >= 0) return this._enter(origin);
    }
    this._enter(this.index);
  }

  update(dt) {
    if (this.finished) return;
    for (const [name, left] of this.timers) {
      const next = left - dt;
      if (next <= 0) {
        this.timers.delete(name);
        this.bus.emit('timer:expired', { name });
        this.fail(`timer:${name}`);
        return;
      }
      this.timers.set(name, next);
      this.bus.emit('timer:tick', { name, seconds: next });
    }
  }
}
