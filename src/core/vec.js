// Minimal plain-object vector math so gameplay logic runs without Three.js
// (node tests, UE5 port reference). Three.Vector3 instances also satisfy {x,y,z}.
export const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
export const add = (a, b) => v3(a.x + b.x, a.y + b.y, a.z + b.z);
export const sub = (a, b) => v3(a.x - b.x, a.y - b.y, a.z - b.z);
export const scale = (a, s) => v3(a.x * s, a.y * s, a.z * s);
export const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
export const len = (a) => Math.hypot(a.x, a.y, a.z);
export const dist = (a, b) => len(sub(a, b));
export const norm = (a) => {
  const l = len(a);
  return l > 1e-6 ? scale(a, 1 / l) : v3(0, 0, 0);
};
export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const copyInto = (target, src) => {
  target.x = src.x;
  target.y = src.y;
  target.z = src.z;
  return target;
};
