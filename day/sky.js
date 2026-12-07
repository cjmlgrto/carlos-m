// Time-of-day sky: pale morning, noon blue, golden hour, dusk, night. Shared by host and phones.
const SKY = [ // minutes, top rgb, bottom rgb
  [390, [255, 214, 180], [255, 238, 222]], [450, [188, 216, 238], [244, 240, 234]], [570, [165, 205, 238], [238, 244, 250]],
  [720, [124, 185, 238], [226, 240, 252]], [870, [140, 194, 236], [244, 238, 222]], [1050, [244, 184, 110], [253, 230, 196]],
  [1170, [38, 42, 92], [196, 120, 92]], [1260, [18, 22, 48], [44, 48, 90]]];
const SKY_MINS = t => { const m = /(\d+):(\d+)\s*(AM|PM)/i.exec(t || ""); return m ? ((+m[1] % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0)) * 60 + +m[2] : 450; };
function skyAt(m) {
  m = Math.max(SKY[0][0], Math.min(SKY[SKY.length - 1][0], m));
  let i = 0; while (i < SKY.length - 2 && m > SKY[i + 1][0]) i++;
  const [a, ta, ba] = SKY[i], [b, tb, bb] = SKY[i + 1], f = (m - a) / (b - a), mix = (x, y) => x.map((v, k) => Math.round(v + (y[k] - v) * f));
  return { top: mix(ta, tb), bot: mix(ba, bb) };
}
function applySky(m) {
  const { top, bot } = skyAt(m), rgb = c => `rgb(${c})`, lum = c => .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
  const dark = lum(top) * .6 + lum(bot) * .4 < 120, r = document.documentElement.style;
  r.setProperty("--sky", `linear-gradient(180deg,${rgb(top)},${rgb(bot)})`);
  r.setProperty("--fg", dark ? "#fff" : "#1d1d1f"); r.setProperty("--dim", dark ? "rgba(255,255,255,.62)" : "rgba(29,29,31,.55)");
  r.setProperty("--tile", dark ? "rgba(255,255,255,.14)" : "rgba(255,255,255,.62)"); r.setProperty("--line", dark ? "rgba(255,255,255,.22)" : "rgba(29,29,31,.14)");
  r.setProperty("--btnfg", dark ? rgb(top) : "#fff"); r.setProperty("--shadow", dark ? "0 24px 60px rgba(0,0,0,.35)" : "0 24px 60px rgba(40,70,110,.16)");
}
function tweenSky(m0, m1, ms) { return new Promise(res => { const t0 = performance.now(), e = t => t < .5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
  (function f(now) { const t = Math.min(1, (now - t0) / ms); applySky(m0 + (m1 - m0) * e(t)); t < 1 ? requestAnimationFrame(f) : res(); })(t0); }); }
