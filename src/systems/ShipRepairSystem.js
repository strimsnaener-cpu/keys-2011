// Modular ship fault + repair simulation (bible section 5). Engine-agnostic.
//
// Each fault is a RepairTask with ordered steps:
//   { type: 'hold',    seconds }          hold interact (sealant, patch)
//   { type: 'ordered', tokens: [...] }    press tokens in order (fuses, breakers)
//   { type: 'dial',    min, max }         set a dial into a band, then confirm
//
// Events: fault:started, fault:progress, fault:fixed, repair:arcFlash,
//         ship:critical, ship:recovered

export const FaultKind = Object.freeze({
  HullBreach: 'HullBreach',
  BlownBreaker: 'BlownBreaker',
  O2Valve: 'O2Valve',
  CoolantValve: 'CoolantValve',
  WiringPanel: 'WiringPanel',
});

const FAULT_TEMPLATES = {
  [FaultKind.HullBreach]: {
    label: 'Hull breach',
    steps: () => [
      { type: 'hold', seconds: 3, label: 'Hold sealant on the crack' },
      { type: 'hold', seconds: 1.5, label: 'Press the patch plate' },
    ],
    effect: (s, sev, dt) => {
      s.pressure -= 0.8 * sev * dt;
    },
  },
  [FaultKind.BlownBreaker]: {
    label: 'Blown breaker',
    steps: () => [
      { type: 'ordered', tokens: ['fuse1', 'fuse2', 'fuse3'], label: 'Replace the 3 fuses' },
      { type: 'ordered', tokens: ['A', 'B', 'C'], label: 'Reset breakers A, B, C in order' },
    ],
    effect: (s, sev, dt, task) => {
      s.modulePower[task.module] = 0;
    },
  },
  [FaultKind.O2Valve]: {
    label: 'O2 valve',
    steps: () => [{ type: 'dial', min: 0.62, max: 0.74, label: 'Turn the valve to the green arc' }],
    effect: (s, sev, dt) => {
      s.o2 -= 0.15 * sev * dt;
    },
  },
  [FaultKind.CoolantValve]: {
    label: 'Coolant valve',
    steps: () => [
      { type: 'hold', seconds: 1.5, label: 'Bleed pressure' },
      { type: 'dial', min: 0.4, max: 0.5, label: 'Rotate to the 40–50 °C band' },
    ],
    effect: (s, sev, dt) => {
      s.coolant += 0.5 * sev * dt;
    },
  },
  [FaultKind.WiringPanel]: {
    label: 'Wiring panel',
    steps: () => [{ type: 'ordered', tokens: ['red', 'blue', 'yellow', 'green'], label: 'Match the leads to the pins' }],
    effect: (s, sev, dt) => {
      s.comms = Math.max(0, s.comms - 0.2 * sev * dt);
    },
  },
};

const NOMINAL = { pressure: 101.3, o2: 21, coolant: 40, comms: 1 };
const LIMITS = { pressure: 60, o2: 16, coolant: 90 };

let nextId = 1;

export class ShipRepairSystem {
  constructor(bus, modules = ['Node1', 'ModuleA', 'ModuleB']) {
    this.bus = bus;
    this.tasks = new Map();
    this.state = {
      pressure: NOMINAL.pressure,
      o2: NOMINAL.o2,
      coolant: NOMINAL.coolant,
      comms: NOMINAL.comms,
      modulePower: Object.fromEntries(modules.map((m) => [m, 100])),
    };
    this.critical = new Set();
  }

  addFault(kind, module, severity = 1, { objectiveId = null } = {}) {
    const tpl = FAULT_TEMPLATES[kind];
    if (!tpl) throw new Error(`Unknown fault kind: ${kind}`);
    const task = {
      id: `fault_${nextId++}`,
      kind,
      label: tpl.label,
      module,
      severity,
      objectiveId,
      steps: tpl.steps(),
      stepIndex: 0,
      stepProgress: 0, // seconds for hold, token index for ordered
      dialValue: 0,
      blocked: false,
      fixed: false,
    };
    this.tasks.set(task.id, task);
    this.bus.emit('fault:started', { task });
    return task;
  }

  activeTasks() {
    return [...this.tasks.values()].filter((t) => !t.fixed);
  }

  currentStep(taskId) {
    const t = this.tasks.get(taskId);
    return t && !t.fixed ? t.steps[t.stepIndex] : null;
  }

  progress(taskId) {
    const t = this.tasks.get(taskId);
    if (!t) return 0;
    if (t.fixed) return 1;
    const step = t.steps[t.stepIndex];
    let within = 0;
    if (step.type === 'hold') within = t.stepProgress / step.seconds;
    if (step.type === 'ordered') within = t.stepProgress / step.tokens.length;
    return (t.stepIndex + within) / t.steps.length;
  }

  // Keys within 4 m pause repairs (bible 5, "Under fire").
  setBlocked(taskId, blocked) {
    const t = this.tasks.get(taskId);
    if (t) t.blocked = blocked;
  }

  hold(taskId, dt) {
    const t = this.tasks.get(taskId);
    const step = this.currentStep(taskId);
    if (!step || step.type !== 'hold' || t.blocked) return false;
    t.stepProgress += dt;
    this._progressed(t);
    if (t.stepProgress >= step.seconds) this._nextStep(t);
    return true;
  }

  press(taskId, token) {
    const t = this.tasks.get(taskId);
    const step = this.currentStep(taskId);
    if (!step || step.type !== 'ordered' || t.blocked) return false;
    if (step.tokens[t.stepProgress] === token) {
      t.stepProgress += 1;
      this._progressed(t);
      if (t.stepProgress >= step.tokens.length) this._nextStep(t);
      return true;
    }
    // Wrong order: arc flash, step resets (progress on earlier steps is kept).
    t.stepProgress = 0;
    this.bus.emit('repair:arcFlash', { task: t, damage: 10 });
    return false;
  }

  setDial(taskId, value) {
    const t = this.tasks.get(taskId);
    if (t) t.dialValue = Math.min(1, Math.max(0, value));
  }

  confirmDial(taskId) {
    const t = this.tasks.get(taskId);
    const step = this.currentStep(taskId);
    if (!step || step.type !== 'dial' || t.blocked) return false;
    if (t.dialValue >= step.min && t.dialValue <= step.max) {
      this._nextStep(t);
      return true;
    }
    return false;
  }

  _progressed(t) {
    this.bus.emit('fault:progress', { task: t, progress: this.progress(t.id) });
  }

  _nextStep(t) {
    t.stepIndex += 1;
    t.stepProgress = 0;
    if (t.stepIndex >= t.steps.length) {
      t.fixed = true;
      if (t.kind === FaultKind.BlownBreaker) this.state.modulePower[t.module] = 100;
      this.bus.emit('fault:fixed', { task: t });
    } else {
      this._progressed(t);
    }
  }

  update(dt) {
    const s = this.state;
    const open = this.activeTasks();
    for (const t of open) FAULT_TEMPLATES[t.kind].effect(s, t.severity, dt, t);

    // Life support slowly restores nominal values for systems with no open fault.
    const has = (k) => open.some((t) => t.kind === k);
    if (!has(FaultKind.HullBreach)) s.pressure = Math.min(NOMINAL.pressure, s.pressure + 0.5 * dt);
    if (!has(FaultKind.O2Valve)) s.o2 = Math.min(NOMINAL.o2, s.o2 + 0.1 * dt);
    if (!has(FaultKind.CoolantValve)) s.coolant = Math.max(NOMINAL.coolant, s.coolant - 0.4 * dt);
    if (!has(FaultKind.WiringPanel)) s.comms = Math.min(1, s.comms + 0.1 * dt);
    s.pressure = Math.max(0, s.pressure);
    s.o2 = Math.max(0, s.o2);

    this._checkLimit('pressure', s.pressure < LIMITS.pressure);
    this._checkLimit('o2', s.o2 < LIMITS.o2);
    this._checkLimit('coolant', s.coolant > LIMITS.coolant);
  }

  _checkLimit(system, breached) {
    if (breached && !this.critical.has(system)) {
      this.critical.add(system);
      this.bus.emit('ship:critical', { system, state: this.state });
    } else if (!breached && this.critical.has(system)) {
      this.critical.delete(system);
      this.bus.emit('ship:recovered', { system, state: this.state });
    }
  }
}
