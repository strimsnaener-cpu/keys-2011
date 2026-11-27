// Tiny synchronous pub/sub used by every system. Engine-agnostic.
export class EventBus {
  constructor() {
    this.handlers = new Map();
    this.debug = false;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
    return () => this.off(type, fn);
  }

  once(type, fn) {
    const off = this.on(type, (payload) => {
      off();
      fn(payload);
    });
    return off;
  }

  off(type, fn) {
    const set = this.handlers.get(type);
    if (set) set.delete(fn);
  }

  emit(type, payload = {}) {
    if (this.debug) console.log(`[bus] ${type}`, payload);
    const set = this.handlers.get(type);
    if (set) for (const fn of [...set]) fn(payload);
    const any = this.handlers.get('*');
    if (any) for (const fn of [...any]) fn({ type, payload });
  }
}
