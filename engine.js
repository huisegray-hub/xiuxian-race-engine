/* 修仙赛跑引擎 · 核心（故事作者不用改这个文件，只写 stories/*.js）
 *
 * 画面 = 顶部（标题 / 章节牌 / 剧情字幕 / 总进度条）+ N 条跑道（每人一条）+ 底部署名。
 * 每一帧只由时间 t 决定（没有状态、没有随机数），所以可以多台机器分段并行渲染。
 *
 * 对外接口（render.py 用）：
 *   window.whenReady()  -> Promise<bool>   字体和故事都就绪
 *   window.renderFrame(t)                  画第 t 秒
 *   M.inspect()                            片长、音效登记、字幕、故事报错
 */
(function () {
  "use strict";
  const W = 1080, H = 1920;
  const cv = document.getElementById("c");
  const g = cv.getContext("2d");
  const SANS = '"Noto Sans SC", sans-serif';
  const SERIF = '"Noto Serif SC", "Noto Sans SC", serif';   // 跑道名字、境界名：粗宋体
  const BRUSH = '"Ma Shan Zheng", "Noto Sans SC", serif';
  const TAU = Math.PI * 2;
  const errors = [], warnings = [];

  // ---------------- 小工具 ----------------
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const lerp = (a, b, u) => a + (b - a) * u;
  const smooth = (u) => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); };
  const easeOut = (u) => { u = clamp(u, 0, 1); return 1 - Math.pow(1 - u, 3); };
  const easeBack = (u) => { u = clamp(u, 0, 1); const c = 1.7; return 1 + (c + 1) * Math.pow(u - 1, 3) + c * Math.pow(u - 1, 2); };
  const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  const frac = (x) => x - Math.floor(x);
  function hexA(hex, a) {
    const h = hex.replace("#", "");
    const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  function rr(x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  // 一次性出现的东西：0→1 进场，1→0 退场
  function life(t, t0, dur, fin, fout) {
    if (t < t0 || t >= t0 + dur) return 0;
    const a = fin ? clamp((t - t0) / fin, 0, 1) : 1;
    const b = fout ? clamp((t0 + dur - t) / fout, 0, 1) : 1;
    return Math.min(a, b);
  }

  // ---------------- 主题（跑道背景） ----------------
  const THEMES = {
    night:  { kind: "mount",  top: "#07142a", bottom: "#173a5c", far: "#14365a", near: "#0a1d33", accent: "#5fb4ff", glow: "#3d7bd9" },
    aurora: { kind: "aurora", top: "#12082a", bottom: "#3b1766", far: "#2a1150", near: "#1a0a33", accent: "#d47bff", glow: "#9b4dff", ribbon: ["#ff5ce1", "#5cf2ff"] },
    gold:   { kind: "cloud",  top: "#140c03", bottom: "#4a3108", far: "#6b4810", near: "#2b1c05", accent: "#ffd36b", glow: "#ffb02e" },
    blood:  { kind: "mount",  top: "#1a0406", bottom: "#4a0d12", far: "#4a1016", near: "#22060a", accent: "#ff6a6a", glow: "#ff2a2a" },
    jade:   { kind: "aurora", top: "#03140f", bottom: "#0b3b2c", far: "#0e3a2b", near: "#062419", accent: "#6dffc4", glow: "#2ee59d", ribbon: ["#5cffb0", "#5cc8ff"] },
    ice:    { kind: "mount",  top: "#051521", bottom: "#11425a", far: "#1d5a78", near: "#0c3044", accent: "#9fe8ff", glow: "#58d0ff" },
    void:   { kind: "aurora", top: "#020205", bottom: "#140a22", far: "#120a1e", near: "#08050f", accent: "#b38cff", glow: "#7a4dff", ribbon: ["#7a4dff", "#ff4d8d"] },
  };

  function drawTheme(th, x, y, w, h, scroll, t, seed) {
    const gr = g.createLinearGradient(0, y, 0, y + h);
    gr.addColorStop(0, th.top); gr.addColorStop(1, th.bottom);
    g.fillStyle = gr; g.fillRect(x, y, w, h);
    // 远处的小星点
    for (let i = 0; i < 26; i++) {
      const sx = x + frac(hash(i + seed * 17) - scroll * 0.00004 * (1 + (i % 3))) * w;
      const sy = y + 8 + hash(i * 3.1 + seed) * h * 0.45;
      const a = 0.25 + 0.5 * Math.abs(Math.sin(t * (0.8 + hash(i) * 1.5) + i));
      g.fillStyle = `rgba(255,255,255,${a * 0.6})`;
      g.fillRect(sx, sy, 2, 2);
    }
    if (th.kind === "mount") drawMount(th, x, y, w, h, scroll, seed);
    else if (th.kind === "aurora") drawAurora(th, x, y, w, h, scroll, t, seed);
    else drawCloud(th, x, y, w, h, scroll, t, seed);
  }

  function ridge(px, s, amp, base) {
    return base - amp * (0.55 + 0.25 * Math.sin(px * 0.006 + s) + 0.13 * Math.sin(px * 0.017 + s * 2.3) + 0.07 * Math.sin(px * 0.041 + s * 3.7));
  }
  function drawMount(th, x, y, w, h, scroll, seed) {
    const layers = [[th.far, 0.12, h * 0.42, h * 0.82], [th.near, 0.3, h * 0.3, h * 0.92]];
    layers.forEach(([col, k, amp, base], li) => {
      g.fillStyle = col;
      g.beginPath(); g.moveTo(x, y + h);
      for (let px = 0; px <= w; px += 12) g.lineTo(x + px, y + ridge(px + scroll * k, seed + li * 5, amp, base));
      g.lineTo(x + w, y + h); g.closePath(); g.fill();
      if (li === 0) { // 远山边缘一点受光
        g.strokeStyle = hexA(th.accent, 0.18); g.lineWidth = 2; g.beginPath();
        for (let px = 0; px <= w; px += 12) { const yy = y + ridge(px + scroll * k, seed, amp, base); px ? g.lineTo(x + px, yy) : g.moveTo(x + px, yy); }
        g.stroke();
      }
    });
    // 薄雾
    const fg = g.createLinearGradient(0, y + h * 0.55, 0, y + h);
    fg.addColorStop(0, hexA(th.glow, 0)); fg.addColorStop(1, hexA(th.glow, 0.18));
    g.fillStyle = fg; g.fillRect(x, y + h * 0.55, w, h * 0.45);
  }
  function drawAurora(th, x, y, w, h, scroll, t, seed) {
    g.save(); g.globalCompositeOperation = "lighter";
    for (let k = 0; k < 3; k++) {
      const col = th.ribbon[k % th.ribbon.length];
      const y0 = y + h * (0.28 + 0.14 * k);
      for (const [lw, a] of [[46, 0.10], [18, 0.16], [4, 0.35]]) {
        g.strokeStyle = hexA(col, a); g.lineWidth = lw; g.beginPath();
        for (let px = -10; px <= w + 10; px += 14) {
          const yy = y0 + 26 * Math.sin((px + scroll * (0.12 + 0.05 * k)) * 0.005 + t * 0.6 + k * 2 + seed) + 10 * Math.sin(px * 0.013 + k);
          px > -10 ? g.lineTo(x + px, yy) : g.moveTo(x + px, yy);
        }
        g.stroke();
      }
    }
    g.restore();
    // 悬浮的倒三角山石
    for (let i = 0; i < 6; i++) {
      const span = w + 360;
      const rx = x + ((i * 260 + hash(i + seed) * 120 - scroll * 0.32) % span + span) % span - 180;
      const ry = y + h * (0.5 + 0.18 * hash(i * 7 + seed));
      const s = 0.7 + 0.6 * hash(i * 13 + seed);
      g.fillStyle = th.near;
      g.beginPath(); g.moveTo(rx - 70 * s, ry); g.lineTo(rx - 30 * s, ry - 14 * s); g.lineTo(rx + 20 * s, ry - 10 * s); g.lineTo(rx + 75 * s, ry);
      g.lineTo(rx + 10 * s, ry + 34 * s); g.closePath(); g.fill();
      g.strokeStyle = hexA(th.accent, 0.35); g.lineWidth = 2;
      g.beginPath(); g.moveTo(rx - 70 * s, ry); g.lineTo(rx - 30 * s, ry - 14 * s); g.lineTo(rx + 20 * s, ry - 10 * s); g.lineTo(rx + 75 * s, ry); g.stroke();
    }
  }
  function drawCloud(th, x, y, w, h, scroll, t, seed) {
    // 中间一团暖光
    const rg = g.createRadialGradient(x + w * 0.5, y + h * 0.6, 10, x + w * 0.5, y + h * 0.6, w * 0.6);
    rg.addColorStop(0, hexA(th.glow, 0.28)); rg.addColorStop(1, hexA(th.glow, 0));
    g.fillStyle = rg; g.fillRect(x, y, w, h);
    // 远处宫阙剪影
    for (let i = 0; i < 7; i++) {
      const span = w + 300;
      const bx = x + ((i * 210 + hash(i + seed) * 80 - scroll * 0.1) % span + span) % span - 150;
      const bh = h * (0.18 + 0.18 * hash(i * 5 + seed)), by = y + h * 0.78 - bh, bw = 46 + 30 * hash(i * 9);
      g.fillStyle = hexA(th.far, 0.9); g.fillRect(bx, by, bw, bh + h * 0.3);
      g.beginPath(); g.moveTo(bx - 14, by + 4); g.quadraticCurveTo(bx + bw / 2, by - 30, bx + bw + 14, by + 4); g.closePath(); g.fill();
    }
    // 金色云纹
    g.save(); g.globalCompositeOperation = "lighter";
    for (let k = 0; k < 6; k++) {
      g.strokeStyle = hexA(th.accent, 0.08 + 0.05 * (k % 3)); g.lineWidth = 3 + (k % 2) * 3; g.beginPath();
      const y0 = y + h * (0.42 + 0.09 * k);
      for (let px = 0; px <= w; px += 14) {
        const yy = y0 + 9 * Math.sin((px + scroll * (0.08 + 0.05 * k)) * 0.012 + k * 1.7 + t * 0.4);
        px ? g.lineTo(x + px, yy) : g.moveTo(x + px, yy);
      }
      g.stroke();
    }
    for (let i = 0; i < 18; i++) {
      const lt = frac(t * 0.25 + hash(i + seed));
      const sx = x + hash(i * 2.7 + seed) * w, sy = y + h * (0.9 - 0.7 * lt);
      g.fillStyle = hexA(th.accent, 0.6 * Math.sin(lt * Math.PI));
      g.beginPath(); g.arc(sx, sy, 2.2, 0, TAU); g.fill();
    }
    g.restore();
  }

  // ---------------- 故事数据 ----------------
  let S = null;
  window.STORY = function (def) { window.__storyDef = def; };

  function resolveTheme(th) {
    if (!th) return THEMES.night;
    if (typeof th === "string") {
      if (!THEMES[th]) errors.push(`没有主题「${th}」（可用：${Object.keys(THEMES).join(" ")}）`);
      return THEMES[th] || THEMES.night;
    }
    const o = Object.assign({}, THEMES[th.base] || THEMES.night, th);
    if (!o.ribbon) o.ribbon = [o.accent, o.glow];   // 改成 aurora 却没给极光色时，用主题自己的颜色
    return o;
  }

  function resolveRealm(v, from, who) {
    if (typeof v === "number") return v;
    let s = String(v), add = 0;
    const m = s.match(/^(.*?)\s*\+\s*([\d.]+)$/);
    if (m) { s = m[1]; add = parseFloat(m[2]); }
    if (s === S.goal) return S.N + add;
    let i = S.realms.findIndex((r, k) => k >= Math.floor(from) && r.name === s);
    if (i < 0) i = S.realms.findIndex((r) => r.name === s);
    if (i < 0) { errors.push(`${who}：没有这个境界「${s}」`); return from; }
    return i + add;
  }

  function normalize(d) {
    S = {
      title: d.title || "谁能修成{{道祖}}？",
      footer: d.footer || "",
      goal: d.goal || "道祖",
      out: d.out || "成片",
      bgm: d.bgm === undefined ? "assets/bgm.mp3" : d.bgm,
      bgmGain: d.bgmGain === undefined ? 0.8 : d.bgmGain,
      sfxGain: d.sfxGain === undefined ? 1.0 : d.sfxGain,
      realms: [], worlds: [], racers: [], events: [],
    };
    (d.worlds || []).forEach((w, wi) => {
      const o = { name: w.name, sub: w.sub || "", t: w.t === undefined ? (wi ? null : 0) : w.t, banner: w.banner === undefined ? w.name : w.banner,
        theme: resolveTheme(w.theme), start: S.realms.length, color: w.color || null };
      if (o.t === null) errors.push(`世界「${w.name}」缺开始时间 t`);
      (w.realms || []).forEach((r) => S.realms.push({ name: r, w: wi }));
      o.end = S.realms.length;
      if (o.end === o.start) errors.push(`世界「${w.name}」没有境界 realms`);
      o.color = o.color || o.theme.accent;
      S.worlds.push(o);
    });
    S.N = S.realms.length;
    if (!S.worlds.length) errors.push("故事没有 worlds");
    (d.racers || []).forEach((r, ri) => {
      const o = { id: r.id || "r" + ri, name: r.name || "无名", color: r.color || "#ffffff", face: r.face || "calm", band: r.band || (r.look && r.look.band) || null, look: Object.assign({}, r.look || {}),
        idx: ri, keys: [], td: null, dieText: "" };
      let last = 0;
      (r.path || [[0, 0]]).forEach((k) => {
        const v = resolveRealm(k[1], last, o.name);
        o.keys.push([k[0], v]); last = v;
      });
      o.keys.sort((a, b) => a[0] - b[0]);
      S.racers.push(o);
    });
    if (S.racers.length < 2 || S.racers.length > 6) errors.push(`跑道数 ${S.racers.length}：要 2–6 人`);
    const byId = {}; S.racers.forEach((r) => (byId[r.id] = r)); S.byId = byId;
    (d.events || []).forEach((e, k) => {
      const o = Object.assign({}, e, { k });
      if (typeof o.t !== "number") { errors.push(`事件 #${k + 1} 缺时间 t`); return; }
      if (o.who && !byId[o.who]) { errors.push(`事件 #${k + 1}（t=${o.t}）：没有人物 id「${o.who}」`); return; }
      S.events.push(o);
    });
    S.events.sort((a, b) => a.t - b.t || a.k - b.k);
    S.events.forEach((e) => { if (e.fx === "die") { const r = byId[e.who]; if (r && r.td === null) { r.td = e.t; r.dieText = e.text || ""; r.stamp = e.stamp || "陨落"; } } });
    const lastT = S.events.reduce((m, e) => Math.max(m, e.t + (e.dur || 0)), 0);
    S.total = d.total || Math.ceil(lastT + 3);
    S.caps = S.events.filter((e) => e.cap !== undefined);
    S.finale = S.events.find((e) => e.fx === "finale") || null;
    // 布局
    const n = Math.max(1, S.racers.length);
    S.LH = Math.min(260, Math.floor(1040 / n));
    S.LY = 450;
    S.sc = S.LH / 260;
    S.stack0 = S.LH * n; // 跑道总高度不变：合并后少了跑道，每条跑道按比例加高
    // 字幕检查
    S.caps.forEach((c) => {
      for (const line of String(c.cap).split("\n")) {
        const z = plain(line);
        if (z.length > 24) warnings.push(`字幕 t=${c.t}「${z}」${z.length} 字 > 24`);
      }
    });
  }

  // ---------------- 人物进度 ----------------
  function rawProg(r, t) {
    const k = r.keys;
    if (!k.length) return 0;
    if (t <= k[0][0]) return k[0][1];
    for (let i = 0; i < k.length - 1; i++) {
      if (t < k[i + 1][0]) {
        const u = (t - k[i][0]) / (k[i + 1][0] - k[i][0]);
        return lerp(k[i][1], k[i + 1][1], u * 0.55 + smooth(u) * 0.45);
      }
    }
    return k[k.length - 1][1];
  }
  const prog = (r, t) => rawProg(r, r.td !== null ? Math.min(t, r.td) : t);
  const alive = (r, t) => r.td === null || t < r.td;
  const speed = (r, t) => (prog(r, t + 0.1) - prog(r, t - 0.1)) / 0.2;
  function realmName(p) { const i = clamp(Math.floor(p + 1e-6), 0, S.N); return i >= S.N ? S.goal : S.realms[i].name; }
  function worldOf(p) { const i = clamp(Math.floor(p + 1e-6), 0, S.N - 1); return S.realms[i].w; }
  function leaderP(t) {
    let m = -1e9;
    S.racers.forEach((r) => { const v = alive(r, t) ? prog(r, t) : prog(r, t) - (t - r.td) * 4; m = Math.max(m, v); });
    return m;
  }
  function leader(t) {
    let best = null, bp = -1e9;
    S.racers.forEach((r) => { if (alive(r, t)) { const p = prog(r, t); if (p > bp + 1e-6) { bp = p; best = r; } } });
    return best;
  }
  function sceneWorld(t) { let w = 0; S.worlds.forEach((o, i) => { if (o.t !== null && t >= o.t) w = i; }); return w; }

  // ---------------- 文字（带标记） ----------------
  // {{金色}}  [[红色]]  <<绿色>>  {人物id|人物色}
  function parseMark(s) {
    const out = [], re = /\{\{(.+?)\}\}|\[\[(.+?)\]\]|<<(.+?)>>|\{(\w+)\|(.+?)\}/g;
    let i = 0, m;
    while ((m = re.exec(s))) {
      if (m.index > i) out.push({ s: s.slice(i, m.index), c: null });
      if (m[1]) out.push({ s: m[1], c: "gold" });
      else if (m[2]) out.push({ s: m[2], c: "#ff4d5e" });
      else if (m[3]) out.push({ s: m[3], c: "#4dffa6" });
      else out.push({ s: m[5], c: (S.byId[m[4]] || {}).color || "#fff" });
      i = re.lastIndex;
    }
    if (i < s.length) out.push({ s: s.slice(i), c: null });
    return out;
  }
  function plain(s) { return parseMark(s).map((x) => x.s).join(""); }
  function goldFill(y, size) {
    const gr = g.createLinearGradient(0, y - size * 0.8, 0, y + size * 0.2);
    gr.addColorStop(0, "#fff6b0"); gr.addColorStop(0.55, "#ffd23a"); gr.addColorStop(1, "#ff9d00");
    return gr;
  }
  // 居中画一行带标记文字；返回宽度
  function markLine(s, cx, y, size, weight, base, stroke) {
    g.font = `${weight} ${size}px ${SANS}`;
    const segs = parseMark(s);
    const wTot = segs.reduce((a, x) => a + g.measureText(x.s).width, 0);
    let x = cx - wTot / 2;
    g.textAlign = "left"; g.textBaseline = "alphabetic"; g.lineJoin = "round";
    for (const sg of segs) {
      const ww = g.measureText(sg.s).width;
      if (stroke) { g.strokeStyle = stroke; g.lineWidth = size * 0.16; g.strokeText(sg.s, x, y); }
      g.fillStyle = sg.c === "gold" ? goldFill(y, size) : sg.c || base;
      g.fillText(sg.s, x, y);
      x += ww;
    }
    return wTot;
  }
  function textW(s, size, weight) { g.font = `${weight} ${size}px ${SANS}`; return g.measureText(plain(s)).width; }

  // ---------------- 背景太空 + 顶部 ----------------
  function drawSpace(t) {
    g.fillStyle = "#04050c"; g.fillRect(0, 0, W, H);
    const neb = g.createRadialGradient(W * 0.7, 260, 20, W * 0.7, 260, 700);
    neb.addColorStop(0, "rgba(80,60,160,0.16)"); neb.addColorStop(1, "rgba(80,60,160,0)");
    g.fillStyle = neb; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 220; i++) {
      const x = hash(i * 1.37) * W, y = hash(i * 2.91 + 5) * H;
      const a = 0.25 + 0.6 * Math.abs(Math.sin(t * (0.5 + hash(i) * 1.6) + i * 1.7));
      const s = hash(i * 7.7) > 0.92 ? 2.6 : 1.6;
      g.fillStyle = `rgba(255,255,255,${a * 0.7})`;
      g.fillRect(x, y, s, s);
    }
  }

  function drawTitle(t) {
    const y = 172;
    g.save();
    g.shadowColor = "rgba(255,200,60,0.35)"; g.shadowBlur = 30;
    markLine(S.title, W / 2, y, 78, 900, "#ffffff", "#140d02");
    g.restore();
    // 章节牌（世界切换时淡入新字）
    const wi = sceneWorld(t), w = S.worlds[wi];
    const u = w.t ? clamp((t - w.t) / 0.5, 0, 1) : 1;
    drawChip(w.sub, w.color, 245, u);
  }
  function drawChip(text, col, y, a) {
    if (!text) return;
    g.save(); g.globalAlpha = a;
    const tw = textW(text, 26, 700) + 44;
    rr(W / 2 - tw / 2, y - 23, tw, 46, 23);
    g.fillStyle = hexA(col, 0.16); g.fill();
    g.strokeStyle = hexA(col, 0.85); g.lineWidth = 2.5; g.stroke();
    markLine(text, W / 2, y + 9, 26, 700, "#f3ecff", null);
    g.restore();
  }

  function drawCaption(t) {
    let cur = null;
    for (const c of S.caps) if (c.t <= t) cur = c;
    if (!cur || !cur.cap) return;
    const lines = String(cur.cap).split("\n");
    const size = lines.length > 1 ? 30 : 34;
    const wMax = Math.max(...lines.map((l) => textW(l, size, 800))) + 60;
    const h = lines.length * (size + 12) + 22;
    const y = 330 - h / 2 + (lines.length > 1 ? 6 : 0);
    const u = easeBack((t - cur.t) / 0.28);
    g.save();
    g.translate(W / 2, 330); g.scale(lerp(0.85, 1, u), lerp(0.85, 1, u)); g.translate(-W / 2, -330);
    g.globalAlpha = clamp((t - cur.t) / 0.15, 0, 1);
    rr(W / 2 - wMax / 2, y, wMax, h, 18);
    g.fillStyle = "rgba(10,10,24,0.82)"; g.fill();
    g.strokeStyle = "rgba(255,255,255,0.22)"; g.lineWidth = 2; g.stroke();
    lines.forEach((l, i) => markLine(l, W / 2, y + 18 + size * 0.86 + i * (size + 12), size, 800, "#ffffff", null));
    g.restore();
  }

  function drawWorldBar(t) {
    const x0 = 60, x1 = W - 120, y = 410, n = S.worlds.length, seg = (x1 - x0) / n;
    const cw = sceneWorld(t);
    S.worlds.forEach((w, i) => {
      const a = i === cw ? 1 : 0.55;
      g.strokeStyle = hexA(w.color, a); g.lineWidth = i === cw ? 5 : 3;
      g.beginPath(); g.moveTo(x0 + seg * i + 3, y); g.lineTo(x0 + seg * (i + 1) - 3, y); g.stroke();
      g.fillStyle = hexA(w.color, a); g.font = `700 24px ${SANS}`; g.textAlign = "center";
      g.fillText(w.name, x0 + seg * (i + 0.5), y - 16);
      g.fillStyle = "rgba(255,255,255,0.7)"; g.fillRect(x0 + seg * i - 1, y - 10, 2, 20);
    });
    g.fillRect(x1 - 1, y - 10, 2, 20);
    g.fillStyle = goldFill(y + 9, 26); g.font = `900 26px ${SANS}`; g.textAlign = "left";
    g.fillText(S.goal, x1 + 12, y + 9);
    S.racers.forEach((r) => {
      if (!alive(r, t)) return;
      const p = prog(r, t);
      let pos;
      if (p >= S.N) pos = n;
      else { const wi = worldOf(p), w = S.worlds[wi]; pos = wi + clamp((p - w.start) / (w.end - w.start), 0, 1); }
      const x = x0 + seg * pos, yy = y + (r.idx - (S.racers.length - 1) / 2) * 3;
      g.save(); g.shadowColor = r.color; g.shadowBlur = 14;
      g.fillStyle = r.color; g.beginPath(); g.arc(x, yy, 7, 0, TAU); g.fill();
      g.fillStyle = "#fff"; g.beginPath(); g.arc(x, yy, 3, 0, TAU); g.fill();
      g.restore();
    });
  }

  // ---------------- 火柴人 ----------------
  // 角度：0 = 竖直向下，正 = 向前（画面右边）
  const POSES = {
    run(ph) {
      const s = Math.sin(ph), c = Math.cos(ph);
      return { lean: 0.2, bob: 7 * Math.abs(c), lt: 0.7 * s, ls: 0.7 * s - 0.25 - 1.1 * Math.max(0, c), rt: -0.7 * s, rs: -0.7 * s - 0.25 - 1.1 * Math.max(0, -c),
        lu: -0.9 * s, lf: -0.9 * s + 1.3, ru: 0.9 * s, rf: 0.9 * s + 1.3, lift: 0 };
    },
    sprint(ph) {
      const s = Math.sin(ph), c = Math.cos(ph);
      return { lean: 0.48, bob: 9 * Math.abs(c), lt: 0.95 * s, ls: 0.95 * s - 0.3 - 1.5 * Math.max(0, c), rt: -0.95 * s, rs: -0.95 * s - 0.3 - 1.5 * Math.max(0, -c),
        lu: -1.2 * s - 0.3, lf: -1.2 * s + 1.0, ru: 1.2 * s - 0.3, rf: 1.2 * s + 1.0, lift: 0 };
    },
    stand(ph) {
      const b = Math.sin(ph * 0.35);
      return { lean: 0.02, bob: 2 * b, lt: 0.1, ls: 0.1, rt: -0.08, rs: -0.08, lu: 0.18, lf: 0.45, ru: -0.15, rf: 0.25, lift: 0 };
    },
    push(ph) {
      const k = Math.sin(ph * 2.2) * 0.04;
      return { lean: 0.62, bob: 1, lt: 0.35, ls: 0.05, rt: -0.75 + k, rs: -0.85 + k, lu: 1.45 + k, lf: 1.6, ru: 1.35 - k, rf: 1.6, lift: 0 };
    },
    sit(ph) {
      // 侧面盘坐：大腿向前、小腿收回交叉，双手放膝上
      return { lean: -0.04, bob: 6 * Math.sin(ph * 0.4), lt: 1.2, ls: -1.95, rt: 1.5, rs: -1.55, lu: 0.55, lf: 1.45, ru: 0.4, rf: 1.3, lift: 40 };
    },
    cheer(ph) {
      const s = Math.abs(Math.sin(ph * 0.8));
      return { lean: -0.05, bob: -16 * s, lt: 0.25, ls: -0.1, rt: -0.25, rs: -0.4, lu: 2.6, lf: 2.9, ru: -2.6 + 0.2 * s, rf: -2.9, lift: 0 };
    },
    hurt(ph) {
      const s = Math.sin(ph * 2);
      return { lean: -0.35, bob: 0, lt: 0.5, ls: 0.3, rt: -0.2, rs: -0.5, lu: 2.2 + 0.3 * s, lf: 2.6, ru: -1.6 - 0.3 * s, rf: -1.2, lift: 0 };
    },
    fly(ph) {
      const s = Math.sin(ph * 0.7);
      return { lean: 0.9, bob: 6 * s, lt: -0.3, ls: -0.5, rt: -0.55, rs: -0.8, lu: -0.6, lf: -0.4, ru: -0.9, rf: -0.6, lift: 40 };
    },
  };
  const POSE_HZ = { run: 2.4, sprint: 3.6, stand: 1, push: 1, sit: 1, cheer: 1, hurt: 1, fly: 1 };
  const FX_POSE = { wall: "push", dash: "sprint", finale: "sit", fly: "fly", chains: "hurt", seal: "hurt" };

  function poseAt(r, t) {
    // 找到 t 时刻生效的姿势（最后开始的那个），返回 {name, t0}
    let cur = { name: "run", t0: -1e9, t1: 1e9 };
    for (const e of S.events) {
      if (e.t > t) continue;
      const hit = e.fx === "strike" && e.target === r.id;
      if (e.who !== r.id && !hit) continue;
      const nm = hit ? "hurt" : (e.pose || FX_POSE[e.fx]);
      if (!nm) continue;
      const dur = hit ? 1.2 : e.fx === "finale" ? 1e9 : (e.dur || FX_DUR[e.fx] || 2);
      if (t < e.t + dur) cur = { name: nm, t0: e.t, t1: e.t + dur };
    }
    return cur;
  }
  function joints(r, t) {
    const cur = poseAt(r, t);
    const name = POSES[cur.name] ? cur.name : "run";
    const J = POSES[name](t * TAU * POSE_HZ[name] + r.idx);
    // 进入姿势时从 run 过渡；离开时过渡回 run
    let u = 1, other = null;
    if (cur.t0 > -1e8 && t - cur.t0 < 0.22) { u = (t - cur.t0) / 0.22; other = POSES.run(t * TAU * 2.4 + r.idx); }
    else if (cur.name === "run") {
      // 刚结束的姿势
      let last = null;
      for (const e of S.events) {
        const hit = e.fx === "strike" && e.target === r.id;
        const nm = hit ? "hurt" : e.who === r.id && (e.pose || FX_POSE[e.fx]);
        if (!nm || e.fx === "finale") continue;
        const end = e.t + (hit ? 1.2 : (e.dur || FX_DUR[e.fx] || 2));
        if (end <= t && t - end < 0.22) last = { name: nm, end };
      }
      if (last && POSES[last.name]) { u = (t - last.end) / 0.22; other = POSES[last.name](t * TAU * POSE_HZ[last.name] + r.idx); }
    }
    if (other) { u = smooth(u); for (const k in J) J[k] = lerp(other[k], J[k], u); }
    return J;
  }

  function limb(x, y, a1, l1, a2, l2) {
    const kx = x + Math.sin(a1) * l1, ky = y + Math.cos(a1) * l1;
    return [kx, ky, kx + Math.sin(a2) * l2, ky + Math.cos(a2) * l2];
  }
  // ---------------- 外形：头发、胡子、背上的东西、披风、翅膀、脚下的剑 ----------------
  // look: { hair: "spiky"|"long"|"ponytail"|"bun"|"short", hairColor, outline, beard: 颜色, back: "ruler"|"sword", backColor,
  //         cape: 颜色, sash: 颜色, band: 颜色 }
  function inHead(x, y, sc, lean, fn) { g.save(); g.translate(x, y); g.rotate(lean * 0.6); g.scale(sc, sc); fn(); g.restore(); }
  function hairFill(lk, col) {
    g.fillStyle = lk.hairColor || "#15151c"; g.fill();
    g.strokeStyle = lk.outline || col; g.lineWidth = 2.5; g.stroke();
  }
  function hairCap() {
    g.beginPath();
    g.moveTo(16, -14);
    g.quadraticCurveTo(9, -27, -6, -25);
    g.quadraticCurveTo(-25, -20, -25, -2);
    g.quadraticCurveTo(-23, 10, -15, 15);
    g.quadraticCurveTo(-13, 0, -4, -12);
    g.quadraticCurveTo(6, -16, 16, -14);
    g.closePath();
  }
  // 头发在身体后面的部分（长发、马尾）——在世界坐标里画，随速度和时间飘
  function hairBehind(lk, hx, hy, sc, t, col, sway) {
    if (lk.hair !== "long" && lk.hair !== "ponytail") return;
    g.save(); g.lineCap = "round"; g.lineJoin = "round";
    const strands = lk.hair === "long" ? [[-14, -16, 0], [-20, -6, 1], [-18, 6, 2]] : [[-22, -12, 0]];
    for (const [sx, sy, k] of strands) {
      const w1 = Math.sin(t * 7 + k * 1.3) * 7 * sc, w2 = Math.sin(t * 7 + k * 1.3 + 1.4) * 10 * sc;
      const len = (lk.hair === "long" ? 62 : 54) * sc * (1 + 0.35 * sway);
      const x0 = hx + sx * sc, y0 = hy + sy * sc;
      g.beginPath(); g.moveTo(x0, y0);
      g.quadraticCurveTo(x0 - len * 0.55, y0 + 8 * sc + w1, x0 - len, y0 + (lk.hair === "long" ? 46 : 22) * sc * (1 - 0.5 * sway) + w2);
      g.strokeStyle = lk.outline || col; g.lineWidth = (lk.hair === "long" ? 11 : 15) * sc; g.stroke();
      g.strokeStyle = lk.hairColor || "#15151c"; g.lineWidth = (lk.hair === "long" ? 6 : 10) * sc; g.stroke();
    }
    if (lk.hair === "ponytail") { g.beginPath(); g.arc(hx - 22 * sc, hy - 12 * sc, 4.5 * sc, 0, TAU); g.fillStyle = lk.tie || col; g.fill(); }
    g.restore();
  }
  function hairTop(lk, col) {
    if (!lk.hair) return;
    if (lk.hair === "spiky") {
      g.beginPath();
      const pts = [[16, -14], [14, -30], [4, -22], [-2, -38], [-8, -24], [-20, -34], [-18, -20], [-34, -18], [-24, -8], [-30, 4], [-22, 2], [-15, 15], [-13, 0], [-4, -12]];
      pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath(); hairFill(lk, col);
    } else {
      hairCap(); hairFill(lk, col);
    }
    if (lk.hair === "bun") {
      g.beginPath(); g.arc(-12, -27, 9, 0, TAU); hairFill(lk, col);
      g.strokeStyle = lk.pin || "#ffd36b"; g.lineWidth = 3; g.beginPath(); g.moveTo(-26, -33); g.lineTo(4, -24); g.stroke();
    }
    // 小王冠：look.crown = 颜色
    if (lk.crown) {
      g.beginPath();
      const pts = [[-13, -15], [-15, -31], [-7, -22], [-1, -35], [5, -23], [13, -31], [11, -15]];
      pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath(); g.fillStyle = lk.crown; g.fill();
      g.strokeStyle = "rgba(0,0,0,0.45)"; g.lineWidth = 1.5; g.stroke();
      g.beginPath(); g.arc(-1, -20, 2.6, 0, TAU); g.fillStyle = "#ff3b6b"; g.fill();
    }
  }
  function beard(lk, t) {
    if (!lk.beard) return;
    const w = Math.sin(t * 4) * 1.5;
    g.beginPath();
    g.moveTo(-1, 5); g.lineTo(20, 4); g.quadraticCurveTo(19, 20, 12 + w, 42); g.lineTo(8 + w, 30); g.lineTo(2 + w, 36); g.quadraticCurveTo(-3, 18, -1, 5);
    g.closePath(); g.fillStyle = lk.beard; g.fill(); g.strokeStyle = "rgba(0,0,0,0.35)"; g.lineWidth = 1.5; g.stroke();
  }
  function backItem(lk, shX, shY, sc, lean, col) {
    if (!lk.back) return;
    g.save(); g.translate(shX - 10 * sc, shY + 26 * sc); g.rotate(lean - 0.62);
    if (lk.back === "ruler") {          // 又黑又大的重尺
      rr(-11 * sc, -82 * sc, 22 * sc, 120 * sc, 5 * sc);
      g.shadowColor = col; g.shadowBlur = 14 * sc; g.fillStyle = lk.backColor || "#141418"; g.fill(); g.shadowBlur = 0;
      g.strokeStyle = col; g.lineWidth = 2.5; g.stroke();
      g.strokeStyle = hexA(col, 0.55); g.lineWidth = 2;
      for (let k = 0; k < 4; k++) { g.beginPath(); g.moveTo(-6 * sc, (-62 + k * 22) * sc); g.lineTo(6 * sc, (-62 + k * 22) * sc); g.stroke(); }
    } else {                            // 剑
      g.fillStyle = lk.backColor || "#dfe8ff"; g.shadowColor = col; g.shadowBlur = 12 * sc;
      g.beginPath(); g.moveTo(-3 * sc, 30 * sc); g.lineTo(-3 * sc, -70 * sc); g.lineTo(0, -82 * sc); g.lineTo(3 * sc, -70 * sc); g.lineTo(3 * sc, 30 * sc); g.closePath(); g.fill();
      g.shadowBlur = 0; g.fillStyle = col; g.fillRect(-11 * sc, 28 * sc, 22 * sc, 5 * sc); g.fillRect(-3 * sc, 33 * sc, 6 * sc, 16 * sc);
    }
    g.restore();
  }
  function flutter(fromX, fromY, len, drop, wid, col, a, t, k, sc) {
    const w1 = Math.sin(t * 8 + k) * 8 * sc, w2 = Math.sin(t * 8 + k + 1.6) * 12 * sc;
    g.beginPath(); g.moveTo(fromX, fromY);
    g.quadraticCurveTo(fromX - len * 0.5, fromY + drop * 0.3 + w1, fromX - len, fromY + drop + w2);
    g.quadraticCurveTo(fromX - len * 0.5, fromY + drop * 0.3 + wid + w1, fromX, fromY + wid);
    g.closePath(); g.fillStyle = hexA(col, a); g.fill();
  }
  function wings(shX, shY, sc, t, col) {
    const f = Math.sin(t * 9) * 18 * sc; sc *= 1.45;
    g.save(); g.globalCompositeOperation = "lighter";
    for (const k of [0, 1]) {
      const o = k * 14 * sc;
      g.beginPath(); g.moveTo(shX, shY);
      g.quadraticCurveTo(shX - 50 * sc - o, shY - 80 * sc - f, shX - 120 * sc - o, shY - 54 * sc - f);
      g.quadraticCurveTo(shX - 82 * sc - o, shY - 30 * sc, shX - 104 * sc - o, shY - 6 * sc);
      g.quadraticCurveTo(shX - 60 * sc, shY - 6 * sc, shX - 2 * sc, shY + 10 * sc);
      g.closePath(); g.fillStyle = hexA(col, 0.62 - k * 0.2); g.fill();
      g.strokeStyle = hexA(col, 0.9); g.lineWidth = 2.5; g.stroke();
    }
    g.restore();
  }
  function swordRide(x, y, sc, col) {
    g.save(); g.shadowColor = col; g.shadowBlur = 22 * sc;
    g.beginPath(); g.moveTo(x - 80 * sc, y - 3 * sc); g.lineTo(x + 70 * sc, y - 3 * sc); g.lineTo(x + 92 * sc, y); g.lineTo(x + 70 * sc, y + 3 * sc); g.lineTo(x - 80 * sc, y + 3 * sc); g.closePath();
    g.fillStyle = "#eef6ff"; g.fill(); g.shadowBlur = 0;
    g.fillStyle = col; g.fillRect(x - 84 * sc, y - 9 * sc, 6 * sc, 18 * sc); g.fillRect(x - 104 * sc, y - 3 * sc, 20 * sc, 6 * sc);
    g.restore();
  }

  function drawStick(r, x, feetY, sc, J, alpha, t, opt) {
    opt = opt || {};
    const lk = r.look || {};
    const L = { th: 40, sh: 40, to: 54, ua: 30, fa: 30, hr: 21 };
    const hipX = x, hipY = feetY - (L.th + L.sh - 4) * sc - J.bob * sc - J.lift * sc;
    const nkX = hipX + Math.sin(J.lean) * L.to * sc, nkY = hipY - Math.cos(J.lean) * L.to * sc;
    const shX = lerp(hipX, nkX, 0.9), shY = lerp(hipY, nkY, 0.9);
    const hdX = nkX + Math.sin(J.lean) * (L.hr + 4) * sc, hdY = nkY - Math.cos(J.lean) * (L.hr + 4) * sc;
    const legs = [limb(hipX, hipY, J.lt, L.th * sc, J.ls, L.sh * sc), limb(hipX, hipY, J.rt, L.th * sc, J.rs, L.sh * sc)];
    const arms = [limb(shX, shY, J.lu, L.ua * sc, J.lf, L.fa * sc), limb(shX, shY, J.ru, L.ua * sc, J.rf, L.fa * sc)];
    const path = () => {
      g.beginPath();
      g.moveTo(hipX, hipY); g.lineTo(nkX, nkY);
      for (const [kx, ky, ex, ey] of legs) { g.moveTo(hipX, hipY); g.lineTo(kx, ky); g.lineTo(ex, ey); }
      for (const [kx, ky, ex, ey] of arms) { g.moveTo(shX, shY); g.lineTo(kx, ky); g.lineTo(ex, ey); }
    };
    const sway = clamp(opt.speed || 0, 0, 1);
    g.save();
    g.globalAlpha = alpha; g.lineCap = "round"; g.lineJoin = "round";
    // 身后的东西：翅膀、披风、背上的兵器、长发
    if (opt.wings) wings(shX, shY, sc, t, opt.wings);
    if (lk.cape) flutter(shX, shY, (70 + 40 * sway) * sc, (60 - 25 * sway) * sc, 34 * sc, lk.cape, 0.85, t, r.idx, sc);
    backItem(lk, shX, shY, sc, J.lean, r.color);
    hairBehind(lk, hdX, hdY, sc, t, r.color, sway);
    // 光晕（两层：大而淡 + 小而亮）
    g.shadowColor = r.color; g.shadowBlur = 42 * sc;
    g.strokeStyle = hexA(r.color, 0.5); g.lineWidth = 24 * sc; path(); g.stroke();
    g.beginPath(); g.arc(hdX, hdY, (L.hr + 8) * sc, 0, TAU); g.fillStyle = hexA(r.color, 0.5); g.fill();
    g.shadowBlur = 16 * sc;
    g.strokeStyle = hexA(r.color, 0.95); g.lineWidth = 16 * sc; path(); g.stroke();
    g.beginPath(); g.arc(hdX, hdY, (L.hr + 4) * sc, 0, TAU); g.fillStyle = hexA(r.color, 0.95); g.fill();
    g.shadowBlur = 0;
    g.strokeStyle = "#ffffff"; g.lineWidth = 10.5 * sc; path(); g.stroke();
    g.beginPath(); g.arc(hdX, hdY, L.hr * sc, 0, TAU); g.fillStyle = "#ffffff"; g.fill();
    // 腰带飘带
    if (lk.sash) flutter(hipX - 4 * sc, hipY - 6 * sc, (46 + 30 * sway) * sc, (16 - 6 * sway) * sc, 8 * sc, lk.sash, 0.95, t, r.idx + 2, sc);
    inHead(hdX, hdY, sc, J.lean, () => hairTop(lk, r.color));
    // 头带
    if (r.band) {
      g.strokeStyle = r.band; g.lineWidth = 6 * sc;
      g.beginPath(); g.arc(hdX, hdY, L.hr * sc, Math.PI * 1.05, Math.PI * 1.75); g.stroke();
      g.lineWidth = 5 * sc; g.beginPath(); g.moveTo(hdX - L.hr * sc * 0.95, hdY - 3 * sc);
      for (let k = 1; k <= 6; k++) g.lineTo(hdX - L.hr * sc - k * 9 * sc, hdY - 3 * sc + Math.sin(t * 14 + k) * 5 * sc + k * 1.5 * sc);
      g.stroke();
    }
    drawFace(r.face, hdX, hdY, sc, J.lean, t);
    inHead(hdX, hdY, sc, J.lean, () => beard(lk, t));
    if (opt.sword) swordRide(hipX, Math.max(legs[0][3], legs[1][3]) + 8 * sc, sc, opt.sword);
    g.restore();
    return { headX: hdX, headY: hdY, hipX, hipY };
  }
  function drawFace(face, x, y, sc, lean, t) {
    g.save(); g.translate(x, y); g.rotate(lean * 0.6); g.scale(sc, sc);
    const eye = face === "evil" ? "#e0102a" : "#111";
    const blink = frac(t * 0.31) < 0.025 ? 0.2 : 1;
    g.fillStyle = eye;
    for (const ex of [3, 13]) { g.beginPath(); g.ellipse(ex, -1, 3, 3.6 * blink, 0, 0, TAU); g.fill(); }
    g.strokeStyle = "#111"; g.lineWidth = 3; g.lineCap = "round";
    const brow = { calm: [[-1, -9, 7, -9], [10, -9, 18, -9]], proud: [[-1, -11, 7, -8], [10, -8, 18, -11]],
      evil: [[-1, -12, 8, -6], [9, -6, 18, -12]], smug: [[-1, -9, 7, -9], [10, -10, 18, -14]],
      panic: [[-1, -9, 7, -13], [10, -13, 18, -9]], sleepy: [[-1, -6, 7, -6], [10, -6, 18, -6]] }[face] || [[-1, -9, 7, -9], [10, -9, 18, -9]];
    for (const [a, b, c, d] of brow) { g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.stroke(); }
    g.beginPath();
    if (face === "panic") g.arc(9, 9, 3.5, 0, TAU);
    else if (face === "smug" || face === "proud") { g.moveTo(3, 8); g.quadraticCurveTo(9, 12, 15, 7); }
    else if (face === "evil") { g.moveTo(3, 9); g.lineTo(15, 7); }
    else { g.moveTo(5, 9); g.lineTo(13, 9); }
    g.stroke();
    g.restore();
  }

  // ---------------- 特效 ----------------
  function evFor(r, t, fx) { return S.events.filter((e) => e.who === r.id && e.fx === fx && t >= e.t && t < e.t + (e.dur || FX_DUR[fx] || 2)); }
  const FX_DUR = { strike: 0.9, giant: 10, ghost: 3, absorb: 1.4, throw: 1.2, chains: 6, seal: 2.6, stele: 3, sky: 3, cutin: 1.8, dash: 2.5, thunder: 0.9, aura: 1.3, shield: 3, wall: 3, burst: 2, item: 3, fly: 2 };

  function trail(r, x, y, sc, t, strength, col) {
    g.save(); g.globalCompositeOperation = "lighter";
    const n = Math.round(10 + 14 * strength);
    for (let i = 0; i < n; i++) {
      const lt = frac(t * (1.1 + hash(i) * 0.8) + hash(i * 3.3));
      const px = x - 30 * sc - lt * (120 + 120 * strength) * sc + hash(i * 5) * 20;
      const py = y - (20 + 110 * hash(i * 9.1)) * sc + Math.sin(lt * 6 + i) * 6;
      g.fillStyle = hexA(col || r.color, 0.7 * (1 - lt));
      const s = (2 + 4 * hash(i * 1.9)) * sc * (1 - lt * 0.5);
      g.fillRect(px - s / 2, py - s / 2, s, s);
    }
    g.restore();
  }
  function speedLines(ly, lh, t, seed, a) {
    g.save(); g.globalCompositeOperation = "lighter";
    for (let i = 0; i < 16; i++) {
      const lt = frac(t * (2.2 + hash(i + seed) * 1.5) + hash(i * 2 + seed));
      const y = ly + 70 + hash(i * 7 + seed) * (lh - 110);
      const x = W * (1.1 - lt * 1.4), len = 120 + 220 * hash(i * 3);
      g.strokeStyle = `rgba(255,255,255,${0.45 * a * Math.sin(lt * Math.PI)})`; g.lineWidth = 2 + 3 * hash(i * 11);
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + len, y); g.stroke();
    }
    g.restore();
  }
  function bolt(x0, y0, x1, y1, seed, w, col) {
    const pts = [[x0, y0]], n = 9;
    for (let i = 1; i < n; i++) { const u = i / n; pts.push([lerp(x0, x1, u) + (hash(seed + i) - 0.5) * 60, lerp(y0, y1, u)]); }
    pts.push([x1, y1]);
    g.save(); g.globalCompositeOperation = "lighter"; g.lineJoin = "round";
    for (const [lw, a, c] of [[w * 4, 0.25, col], [w * 1.8, 0.6, col], [w * 0.7, 1, "#ffffff"]]) {
      g.strokeStyle = hexA(c, a); g.lineWidth = lw; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
    }
    g.restore();
  }
  function ring(x, y, rad, col, a, lw) { g.strokeStyle = hexA(col, a); g.lineWidth = lw; g.beginPath(); g.arc(x, y, rad, 0, TAU); g.stroke(); }

  function bubble(text, x, y, col, u, kind) {
    const size = 26;
    g.font = `800 ${size}px ${SANS}`;
    const tw = textW(text, size, 800) + 30, th = size + 20;
    const s = lerp(0.5, 1, easeBack(u.in));
    g.save(); g.globalAlpha = u.a; g.translate(x, y); g.scale(s, s);
    if (kind === "tag") {
      rr(-tw / 2, -th / 2, tw, th, 8);
      g.fillStyle = "rgba(14,8,10,0.88)"; g.fill();
      g.shadowColor = col; g.shadowBlur = 10; g.strokeStyle = col; g.lineWidth = 3; g.stroke(); g.shadowBlur = 0;
      markLine(text, 0, size * 0.36, size, 800, col, null);
    } else {
      rr(-tw / 2, -th / 2, tw, th, 14);
      g.fillStyle = "rgba(8,18,20,0.88)"; g.fill();
      g.strokeStyle = col; g.lineWidth = 3; g.stroke();
      g.beginPath(); g.moveTo(-tw / 2 + 18, th / 2 - 1); g.lineTo(-tw / 2 + 6, th / 2 + 16); g.lineTo(-tw / 2 + 34, th / 2 - 1);
      g.fillStyle = "rgba(8,18,20,0.88)"; g.fill(); g.stroke();
      markLine(text, 0, size * 0.36, size, 800, "#ffffff", null);
    }
    g.restore();
  }

  function drawStamp(text, cx, cy, u, sc) {
    const s = lerp(2.4, 1, easeOut(u / 0.3));
    g.save(); g.globalAlpha *= clamp(u / 0.12, 0, 1);
    g.translate(cx, cy); g.rotate(-0.06); g.scale(s * sc, s * sc);
    g.font = `400 64px ${BRUSH}`; g.textAlign = "center"; g.textBaseline = "middle";
    g.lineJoin = "round"; g.strokeStyle = "rgba(20,0,0,0.9)"; g.lineWidth = 10; g.strokeText(text, 0, 0);
    g.shadowColor = "#ff1a2e"; g.shadowBlur = 18; g.fillStyle = "#ff3347"; g.fillText(text, 0, 0);
    g.restore();
  }

  // ---------------- 一条跑道 ----------------
  function laneX(r, t) {
    const gap = Math.max(0, leaderP(t) - prog(r, t));
    return 700 - 470 * (1 - Math.exp(-gap / 4));
  }

  // ---------------- 跑道合并 / 分开 ----------------
  // { t, who, fx: "merge", into: "对方id" }：这人的跑道收起来，人挤进对方跑道（在对方身后）
  // { t, who, fx: "split" }：重新分出自己的跑道
  const MERGE_T = 0.8;
  function mergeSpans(r) {
    if (r._spans) return r._spans;
    const sp = []; let cur = null;
    for (const e of S.events) {
      if (e.who !== r.id) continue;
      if (e.fx === "merge" && !cur && S.byId[e.into] && e.into !== r.id) { cur = { t0: e.t, t1: 1e9, into: S.byId[e.into] }; sp.push(cur); }
      if (e.fx === "split" && cur) { cur.t1 = e.t; cur = null; }
    }
    return (r._spans = sp);
  }
  function laneW(r, t) {
    for (const m of mergeSpans(r)) {
      if (t >= m.t0 && t < m.t1) return 1 - smooth((t - m.t0) / MERGE_T);
      if (t >= m.t1 && t < m.t1 + MERGE_T) return smooth((t - m.t1) / MERGE_T);
    }
    return 1;
  }
  // 按当前看得见的跑道数重新算跑道高度和人物大小（总高度保持 S.stack0）
  function relayout(t) {
    const wsum = S.racers.reduce((a, o) => a + laneW(o, t), 0) || 1;
    S.LH = S.stack0 / wsum;
    S.sc = S.LH / 260;
  }
  function hostOf(r, t) { for (const m of mergeSpans(r)) if (t >= m.t0 && t < m.t1) return m; return null; }
  function laneY(r, t) { let y = S.LY; for (const o of S.racers) { if (o === r) return y; y += S.LH * laneW(o, t); } return y; }
  function stackH(t) { return S.racers.reduce((a, o) => a + S.LH * laneW(o, t), 0); }
  function guestsOf(h, t) { return S.racers.filter((o) => { const m = hostOf(o, t); return m && m.into === h; }); }

  // ---------------- 一条跑道 ----------------
  function drawLane(r, t) {
    const w = laneW(r, t);
    if (w <= 0.002) { drawGuestBubbles(r, t); return; }
    const LH = S.LH, sc = S.sc, y0 = laneY(r, t), y1 = y0 + LH;
    const tt = r.td !== null ? Math.min(t, r.td + 0.8) : t;   // 陨落后画面冻结
    const p = prog(r, t), live = alive(r, t);
    const scroll = 30 * tt + 190 * prog(r, tt);
    g.save();
    g.beginPath(); g.rect(0, y0, W, LH * w); g.clip();
    if (w < 1) g.globalAlpha = 0.35 + 0.65 * w;
    // 背景（换世界时交叉淡化）
    const wi = sceneWorld(tt), wd = S.worlds[wi];
    drawTheme(S.worlds[wi].theme, 0, y0, W, LH, scroll, tt, wi * 7 + 1);
    const fadeU = wi > 0 ? (tt - wd.t) / 1.0 : 1;
    if (fadeU < 1) { g.save(); g.globalAlpha *= 1 - smooth(fadeU); drawTheme(S.worlds[wi - 1].theme, 0, y0, W, LH, scroll, tt, (wi - 1) * 7 + 1); g.restore(); }
    // 跑道按人物颜色染一层（上沿和地面最浓）
    const tint = g.createLinearGradient(0, y0, 0, y1);
    tint.addColorStop(0, hexA(r.color, 0.30)); tint.addColorStop(0.12, hexA(r.color, 0.10)); tint.addColorStop(0.6, hexA(r.color, 0.06)); tint.addColorStop(1, hexA(r.color, 0.30));
    g.fillStyle = tint; g.fillRect(0, y0, W, LH);
    // 路
    const roadY = y1 - 30 * sc;
    g.fillStyle = "#0b0b14"; g.fillRect(0, roadY, W, 22 * sc);
    g.fillStyle = hexA(r.color, 0.65); g.fillRect(0, roadY, W, 2.5);
    g.fillStyle = "rgba(255,255,255,0.45)";
    const dash = 46, off = ((scroll * 1.0) % (dash * 2) + dash * 2) % (dash * 2);
    for (let x = -off; x < W; x += dash * 2) g.fillRect(x, roadY + 9 * sc, dash, 4 * sc);

    const x = laneX(r, tt) - knock(r, tt);
    const dashE = evFor(r, tt, "dash");
    if (dashE.length) speedLines(y0, LH, tt, r.idx * 31, life(tt, dashE[0].t, dashE[0].dur || FX_DUR.dash, 0.2, 0.3));
    // 同跑道的客人（合并进来的人）画在主人身后
    const guests = guestsOf(r, t);
    const gx = Math.max(120, x - 150 * sc) - guests.reduce((a, o) => Math.max(a, knock(o, t)), 0);
    const guestHeads = guests.map((o) => ({ o, gu: 1 - laneW(o, t), h: drawRacer(o, t, { y0, LH, roadY, x: gx, alpha: 1 - laneW(o, t), guest: true }) }));
    const own = drawRacer(r, t, { y0, LH, roadY, x, alpha: 1 });
    // 终局时，已出局的跑道再压暗一层（还活着的人照常显示，可以接着演尾声）
    if (S.finale && t >= S.finale.t && S.finale.who !== r.id && !live) {
      g.fillStyle = `rgba(4,3,0,${0.45 * clamp((t - S.finale.t) / 1.2, 0, 1)})`; g.fillRect(0, y0, W, LH);
    }

    // 跑道头部
    const top = y0 + 46 * sc;
    g.save();
    if (!live) g.globalAlpha *= 0.55;
    g.font = `900 ${Math.round(42 * sc)}px ${SERIF}`; g.textAlign = "left"; g.lineJoin = "round";
    g.strokeStyle = "rgba(0,0,0,0.85)"; g.lineWidth = 8; g.strokeText(r.name, 30, top);
    g.shadowColor = r.color; g.shadowBlur = 22; g.fillStyle = r.color; g.fillText(r.name, 30, top);
    g.shadowBlur = 6; g.fillText(r.name, 30, top); g.shadowBlur = 0;
    const nameW = g.measureText(r.name).width;
    const ld = leader(t);
    if (ld === r) {
      const since = leadSince(r, t), u = easeBack((t - since) / 0.3);
      g.save(); g.translate(30 + nameW + 52 * sc, top - 13 * sc); g.scale(u, u);
      rr(-38 * sc, -16 * sc, 76 * sc, 32 * sc, 8 * sc); g.fillStyle = "rgba(40,28,0,0.85)"; g.fill();
      g.strokeStyle = "#ffcf3a"; g.lineWidth = 2.5; g.stroke();
      g.font = `900 ${Math.round(22 * sc)}px ${SANS}`; g.textAlign = "center"; g.fillStyle = "#ffcf3a"; g.fillText("NO.1", 0, 8 * sc);
      g.restore();
    }
    // 境界名（变了就跳一下）
    const rn = realmName(p), chT = realmChangeT(r, t);
    const pu = chT === null ? 1 : clamp((t - chT) / 0.3, 0, 1);
    g.save(); g.textAlign = "right";
    g.translate(W - 30, top - 12 * sc); g.scale(lerp(1.25, 1, easeOut(pu)), lerp(1.25, 1, easeOut(pu)));
    g.font = `900 ${Math.round(40 * sc)}px ${SERIF}`;
    g.strokeStyle = "rgba(0,0,0,0.85)"; g.lineWidth = 8; g.strokeText(rn, 0, 13 * sc);
    g.shadowColor = pu < 1 ? "#ffd84a" : "rgba(255,255,255,0.75)"; g.shadowBlur = 14;
    g.fillStyle = pu < 1 ? "#ffd84a" : "#ffffff"; g.fillText(rn, 0, 13 * sc); g.shadowBlur = 0;
    g.restore();
    // 小进度条（当前世界内）
    const by = y0 + 72 * sc, bx0 = 30, bx1 = W - 30;
    g.fillStyle = "rgba(255,255,255,0.14)"; g.fillRect(bx0, by - 2, bx1 - bx0, 4);
    let fr = 1;
    if (p < S.N) { const ww = S.worlds[worldOf(p)]; fr = clamp((p - ww.start) / (ww.end - ww.start), 0, 1); }
    const fx = lerp(bx0, bx1, fr);
    g.fillStyle = r.color; g.fillRect(bx0, by - 2.5, fx - bx0, 5);
    g.shadowColor = r.color; g.shadowBlur = 12; g.fillStyle = "#fff"; g.beginPath(); g.arc(fx, by, 6, 0, TAU); g.fill(); g.shadowBlur = 0;
    // 客人的名字和境界：主人境界名下面一行小字
    guestHeads.forEach(({ o, gu }, k) => {
      const txt = `＋${o.name} · ${realmName(prog(o, t))}`;
      g.save(); g.globalAlpha *= gu; g.textAlign = "right"; g.font = `900 ${Math.round(25 * sc)}px ${SERIF}`;
      g.strokeStyle = "rgba(0,0,0,0.85)"; g.lineWidth = 6; g.strokeText(txt, W - 30, y0 + (106 + 30 * k) * sc);
      g.shadowColor = o.color; g.shadowBlur = 12; g.fillStyle = o.color; g.fillText(txt, W - 30, y0 + (106 + 30 * k) * sc);
      g.restore();
    });
    g.restore();
    // 跑道分隔线
    g.fillStyle = hexA(r.color, 0.5); g.fillRect(0, y0, W, 2);

    // 陨落印章
    if (r.td !== null && t >= r.td + 0.25) {
      const txt = (r.stamp || "陨落") + (r.dieText ? " · " + r.dieText : "");
      g.save();
      if (S.finale && t >= S.finale.t) g.globalAlpha *= 1 - 0.75 * clamp((t - S.finale.t - 0.6) / 0.6, 0, 1);
      drawStamp(txt, W / 2, y0 + LH * 0.58, t - r.td - 0.25, sc);
      g.restore();
    }
    g.restore();
    // 气泡 / 标签（画在最上层，不被裁）
    drawBubbles(r, own, y0, w);
    guestHeads.forEach(({ o, gu, h }) => drawBubbles(o, h, y0, gu));
  }
  function drawGuestBubbles() { /* 完全并入别人跑道时，气泡由主人跑道画 */ }
  function drawBubbles(r, rs, y0, a0) {
    const sc = S.sc, head = rs && rs.head;
    if (!head || a0 <= 0.01) return;
    for (const e of S.events) {
      if (e.who !== r.id || (e.say === undefined && e.tag === undefined)) continue;
      const a = life(rs.tt, e.t, e.dur || 2.2, 0.12, 0.25) * a0;
      if (!a) continue;
      if (e.say !== undefined) bubble(e.say, clamp(head.headX + 140 * sc, 160, W - 160), Math.max(head.headY - 50 * sc, y0 + 112 * sc), r.color, { a, in: (rs.tt - e.t) / 0.22 }, "say");
      else bubble(e.tag, clamp(head.headX - 130 * sc, 140, W - 160), Math.max(head.headY - 20 * sc, y0 + 116 * sc), e.color || r.color, { a, in: (rs.tt - e.t) / 0.22 }, "tag");
    }
  }

  // 画一个人和他身上的特效（在调用方的跑道里）。返回 { head, tt }
  function drawRacer(r, t, L) {
    const sc = S.sc, y0 = L.y0, LH = L.LH, feetY = L.roadY, x = L.x;
    const tt = r.td !== null ? Math.min(t, r.td + 0.8) : t;
    const live = alive(r, t);
    if (L.alpha <= 0.01) return { head: null, tt };
    g.save(); g.globalAlpha *= L.alpha;
    const dashE = evFor(r, tt, "dash");

    // 道具 / 秘境
    for (const e of evFor(r, tt, "item")) {
      const a = life(tt, e.t, e.dur || FX_DUR.item, 0.3, 0.4);
      const ix = e.x || 600, iy = feetY - 70 * sc;
      g.save(); g.globalAlpha *= a; g.globalCompositeOperation = "lighter";
      const col = e.color || "#ff6bd5";
      const rg = g.createRadialGradient(ix, iy, 5, ix, iy, 80 * sc);
      rg.addColorStop(0, hexA(col, 0.7)); rg.addColorStop(1, hexA(col, 0));
      g.fillStyle = rg; g.fillRect(ix - 90 * sc, iy - 90 * sc, 180 * sc, 180 * sc);
      g.strokeStyle = hexA(col, 0.9); g.lineWidth = 4 * sc;
      rr(ix - 30 * sc, iy - 50 * sc, 60 * sc, 100 * sc, 30 * sc); g.stroke();
      g.globalCompositeOperation = "source-over";
      g.font = `800 ${Math.round(26 * sc)}px ${SANS}`; g.textAlign = "center"; g.fillStyle = col;
      g.strokeStyle = "rgba(0,0,0,0.8)"; g.lineWidth = 5; g.strokeText(e.text || "", ix, iy - 64 * sc); g.fillText(e.text || "", ix, iy - 64 * sc);
      g.restore();
    }
    // 石碑（测验魔石碑之类）：从地里升起，上面发光的字，\n 换行
    for (const e of evFor(r, tt, "stele")) {
      const a = life(tt, e.t, e.dur || FX_DUR.stele, 0.15, 0.4), rise = easeOut((tt - e.t) / 0.45);
      const sw = 150 * sc, shh = 170 * sc * rise, sx = Math.min(W - sw / 2 - 20, e.x || x + 230 * sc), col = e.color || "#ffd36b";
      g.save(); g.globalAlpha *= a;
      rr(sx - sw / 2, feetY - shh, sw, shh, 10 * sc);
      g.fillStyle = "#121218"; g.fill(); g.strokeStyle = "#6b6b7a"; g.lineWidth = 3; g.stroke();
      const lines = String(e.text || "").split("\n");
      g.font = `900 ${Math.round(30 * sc)}px ${SERIF}`; g.textAlign = "center"; g.textBaseline = "middle";
      g.shadowColor = col; g.shadowBlur = 16; g.fillStyle = col;
      lines.forEach((l, i) => g.fillText(l, sx, feetY - shh + (40 + i * 44) * sc));
      g.restore();
    }
    // 瓶颈墙
    for (const e of evFor(r, tt, "wall")) {
      const a = life(tt, e.t, e.dur || FX_DUR.wall, 0.25, 0.35);
      const wx = x + 78 * sc, col = e.color || "#bfe6ff";
      g.save(); g.globalAlpha *= a; g.globalCompositeOperation = "lighter";
      const lg = g.createLinearGradient(wx - 26, 0, wx + 26, 0);
      lg.addColorStop(0, hexA(col, 0)); lg.addColorStop(0.5, hexA(col, 0.85)); lg.addColorStop(1, hexA(col, 0));
      g.fillStyle = lg; g.fillRect(wx - 26, y0 + 60 * sc, 52, LH - 60 * sc);
      g.fillStyle = "#ffffff"; g.fillRect(wx - 3, y0 + 60 * sc, 6, LH - 60 * sc);
      for (let k = 0; k < 3; k++) ring(wx, feetY - 60 * sc, (30 + k * 16 + 8 * Math.sin(tt * 5 + k)) * sc, col, 0.35, 2);
      g.restore();
      if (e.text) bubble(e.text, wx + 90 * sc, y0 + 96 * sc, col, { a: a * L.alpha, in: (tt - e.t) / 0.25 }, "tag");
    }

    // 人物
    let head = null;
    if (live || t < r.td + 0.05) {
      const J = joints(r, tt);
      const sp = clamp(speed(r, tt), 0, 3);
      const pose = poseAt(r, tt).name;
      if (pose !== "sit" && pose !== "stand" && pose !== "push" && !L.guest) trail(r, x, feetY, sc, tt, clamp(sp / 1.5, 0, 1) + (dashE.length ? 0.8 : 0));
      for (const e of evFor(r, tt, "burst")) {
        const a = life(tt, e.t, e.dur || FX_DUR.burst, 0.2, 0.4);
        g.save(); g.globalAlpha *= a; trail(r, x + 40 * sc, feetY, sc * 1.3, tt * 1.4, 1, e.color || "#ff2a3a"); g.restore();
      }
      // 灵魂体：半透明、飘起来
      const ghostE = evFor(r, tt, "ghost");
      let alpha = 1;
      if (ghostE.length) {
        const a = life(tt, ghostE[0].t, ghostE[0].dur || FX_DUR.ghost, 0.4, 0.6);
        alpha = 1 - a * (0.45 + 0.08 * Math.sin(tt * 3));
        J.lift += a * (22 + 7 * Math.sin(tt * 2.2));
      }
      // 被锁链吊起来
      for (const e of evFor(r, tt, "chains")) J.lift += 18 * smooth((tt - e.t) / 0.5) * (1 - smooth((tt - e.t - (e.dur || FX_DUR.chains) + 0.4) / 0.4));
      // 骑乘：dash / fly 事件写 ride: "sword"（御剑）或 "wings"（翅膀），rideColor 可改颜色
      const opt = { speed: clamp(sp / 1.5, 0, 1) + (dashE.length ? 0.6 : 0) };
      for (const e of S.events) {
        if (e.who !== r.id || !e.ride || tt < e.t || tt >= e.t + (e.dur || FX_DUR[e.fx] || 2)) continue;
        if (e.ride === "sword") { opt.sword = e.rideColor || r.color; J.lift = Math.max(J.lift, 26); }
        if (e.ride === "wings") opt.wings = e.rideColor || "#b27bff";
      }
      head = drawStick(r, x, feetY, sc, J, alpha * g.globalAlpha, tt, opt);
      const cx0 = head.hipX, cy0 = head.hipY - 20 * sc;
      // 护盾
      for (const e of evFor(r, tt, "shield")) {
        const a = life(tt, e.t, e.dur || FX_DUR.shield, 0.25, 0.4), col = e.color || r.color;
        const cx = head.hipX + 4, cy = head.hipY - 18 * sc, R = 96 * sc * lerp(0.6, 1, easeBack((tt - e.t) / 0.3));
        g.save(); g.globalAlpha *= a; g.globalCompositeOperation = "lighter";
        const rg = g.createRadialGradient(cx, cy, R * 0.6, cx, cy, R);
        rg.addColorStop(0, hexA(col, 0)); rg.addColorStop(1, hexA(col, 0.35));
        g.fillStyle = rg; g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.fill();
        ring(cx, cy, R, col, 0.9, 3);
        for (let k = 0; k < 6; k++) { const an = tt * 1.5 + (k * TAU) / 6; g.fillStyle = hexA("#ffffff", 0.8); g.fillRect(cx + Math.cos(an) * R - 3, cy + Math.sin(an) * R - 3, 6, 6); }
        g.restore();
      }
      // 突破光环
      for (const e of evFor(r, tt, "aura")) {
        const u = (tt - e.t) / (e.dur || FX_DUR.aura), col = e.color || r.color;
        g.save(); g.globalCompositeOperation = "lighter";
        ring(cx0, cy0, lerp(20, 170, easeOut(u)) * sc, col, 0.9 * (1 - u), 6 * (1 - u) + 1);
        ring(cx0, cy0, lerp(10, 120, easeOut(u * 1.3)) * sc, "#ffffff", 0.7 * (1 - u), 3);
        const rg = g.createRadialGradient(cx0, cy0, 0, cx0, cy0, 140 * sc);
        rg.addColorStop(0, hexA(col, 0.55 * (1 - u))); rg.addColorStop(1, hexA(col, 0));
        g.fillStyle = rg; g.fillRect(cx0 - 150 * sc, cy0 - 150 * sc, 300 * sc, 300 * sc);
        for (let k = 0; k < 14; k++) {
          const lt = frac(u * 1.5 + hash(k + e.k));
          g.fillStyle = hexA(col, 1 - lt);
          g.fillRect(cx0 + (hash(k * 3 + e.k) - 0.5) * 160 * sc, cy0 + 60 * sc - lt * 180 * sc, 4, 10);
        }
        g.restore();
      }
      // 雷劫
      for (const e of evFor(r, tt, "thunder")) {
        const u = (tt - e.t) / (e.dur || FX_DUR.thunder), col = e.color || "#b9a6ff";
        const flick = u < 0.5 ? (hash(Math.floor(tt * 30) + e.k) > 0.3 ? 1 : 0.3) : 1 - (u - 0.5) * 2;
        g.save(); g.globalAlpha *= flick;
        bolt(head.headX + 30, y0 - 10, head.headX, head.headY, e.k * 13 + Math.floor(u * 4), 6 * sc, col);
        g.globalCompositeOperation = "lighter"; g.fillStyle = hexA(col, 0.25 * (1 - u)); g.fillRect(0, y0, W, LH);
        g.restore();
      }
      // 吸收：一团光从远处飞进身体（异火、丹药……），text 写在光团上
      for (const e of evFor(r, tt, "absorb")) {
        const D = e.dur || FX_DUR.absorb, u = (tt - e.t) / D, col = e.color || "#ffd36b";
        const tx = cx0 + 8 * sc, ty = cy0 - 10 * sc, fx0 = e.x || W - 110, fy0 = y0 + LH * 0.5;
        g.save(); g.globalCompositeOperation = "lighter";
        if (u < 0.72) {
          for (let k = 6; k >= 0; k--) {
            const v = Math.pow(clamp(u / 0.72 - k * 0.025, 0, 1), 2);
            const px = lerp(fx0, tx, v) + Math.sin(v * 9) * 26 * sc * (1 - v), py = lerp(fy0, ty, v) - Math.sin(v * Math.PI) * 70 * sc;
            const R = (k ? 14 - k : 30 * (1 - 0.35 * v)) * sc;
            const rg = g.createRadialGradient(px, py, 0, px, py, R * 2.2);
            rg.addColorStop(0, k ? hexA(col, 0.5) : "rgba(255,255,255,0.95)"); rg.addColorStop(0.35, hexA(col, k ? 0.3 : 0.85)); rg.addColorStop(1, hexA(col, 0));
            g.fillStyle = rg; g.fillRect(px - R * 2.2, py - R * 2.2, R * 4.4, R * 4.4);
            if (!k && e.text) {
              g.globalCompositeOperation = "source-over";
              g.font = `900 ${Math.round(26 * sc)}px ${SERIF}`; g.textAlign = "center"; g.lineJoin = "round";
              g.strokeStyle = "rgba(0,0,0,0.85)"; g.lineWidth = 6; g.strokeText(e.text, px, py - 46 * sc);
              g.fillStyle = col; g.fillText(e.text, px, py - 46 * sc);
              g.globalCompositeOperation = "lighter";
            }
          }
        } else {
          const k = (u - 0.72) / 0.28;
          ring(tx, ty, lerp(20, 210, easeOut(k)) * sc, col, 0.95 * (1 - k), 9 * (1 - k) + 1);
          ring(tx, ty, lerp(10, 130, easeOut(k)) * sc, "#ffffff", 0.8 * (1 - k), 4);
          g.fillStyle = hexA(col, 0.35 * (1 - k)); g.fillRect(0, y0, W, LH);
        }
        g.restore();
      }
      // 甩出去：一卷纸（休书之类）从手里飞出画面，text 竖着写在纸上
      for (const e of evFor(r, tt, "throw")) {
        const u = (tt - e.t) / (e.dur || FX_DUR.throw), v = easeOut(u);
        const sx = head.headX + 40 * sc, sy = head.headY + 46 * sc;
        const px = lerp(sx, W + 140, v), py = Math.max(y0 + 150 * sc, sy - Math.sin(v * Math.PI) * 30 * sc);
        g.save(); g.translate(px, py); g.rotate(-0.25 + v * 1.6); g.scale(sc * lerp(0.6, 1.25, Math.min(1, u * 3)), sc * lerp(0.6, 1.25, Math.min(1, u * 3)));
        g.shadowColor = "#ffcc66"; g.shadowBlur = 18;
        rr(-24, -64, 48, 128, 4); g.fillStyle = "#f4e7c6"; g.fill(); g.shadowBlur = 0;
        g.strokeStyle = "#7a4a1c"; g.lineWidth = 3; g.stroke();
        g.fillStyle = "#5a3412"; g.fillRect(-30, -70, 60, 9); g.fillRect(-30, 61, 60, 9);
        const chars = String(e.text || "").split("");
        g.font = `900 30px ${SERIF}`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillStyle = "#9a0f12";
        chars.forEach((ch, i) => g.fillText(ch, 0, -34 + i * 34));
        g.beginPath(); g.arc(8, 46, 7, 0, TAU); g.fillStyle = "rgba(190,10,20,0.85)"; g.fill();   // 血手印
        g.restore();
      }
      // 锁链：从跑道上沿伸下来锁住人，最后断成碎片
      for (const e of evFor(r, tt, "chains")) {
        const D = e.dur || FX_DUR.chains, el = tt - e.t, col = e.color || "#8a4dff";
        const grow = easeOut(el / 0.4), brk = clamp((el - (D - 0.4)) / 0.4, 0, 1);
        g.save();
        const rg = g.createRadialGradient(cx0, cy0, 0, cx0, cy0, 120 * sc);
        rg.addColorStop(0, hexA(col, 0.4 * (1 - brk))); rg.addColorStop(1, hexA(col, 0));
        g.globalCompositeOperation = "lighter"; g.fillStyle = rg; g.fillRect(cx0 - 130 * sc, cy0 - 130 * sc, 260 * sc, 260 * sc);
        g.globalCompositeOperation = "source-over";
        for (const [ax, ay] of [[cx0 - 230 * sc, y0 + 96 * sc], [cx0 + 240 * sc, y0 + 96 * sc], [cx0 - 90 * sc, feetY], [cx0 + 120 * sc, feetY]]) {
          const ex = lerp(ax, cx0, grow), ey = lerp(ay, cy0, grow), dist = Math.hypot(ex - ax, ey - ay), an = Math.atan2(ey - ay, ex - ax);
          const n = Math.max(1, Math.floor(dist / (13 * sc)));
          for (let k = 0; k < n; k++) {
            const q = k / n;
            let px = lerp(ax, ex, q), py = lerp(ay, ey, q) + Math.sin(q * Math.PI) * 8 * sc;
            if (brk > 0) { px += (hash(k * 3.1 + ax) - 0.5) * 220 * sc * brk; py += (hash(k * 5.7 + ax) - 0.2) * 160 * sc * brk + 120 * sc * brk * brk; }
            g.save(); g.translate(px, py); g.rotate(an + (k % 2 ? Math.PI / 2 : 0)); g.globalAlpha *= 1 - brk;
            g.shadowColor = col; g.shadowBlur = 14;
            g.strokeStyle = k % 2 ? "#b9a6ff" : "#e6dcff"; g.lineWidth = 4.5 * sc;
            g.beginPath(); g.ellipse(0, 0, 11 * sc, 6 * sc, 0, 0, TAU); g.stroke();
            g.restore();
          }
        }
        g.restore();
      }
      // 封印大阵：一圈火柱收拢，地上法阵转动，最后一闪
      for (const e of evFor(r, tt, "seal")) {
        const D = e.dur || FX_DUR.seal, u = (tt - e.t) / D, col = e.color || "#ff8c42";
        const R = lerp(330, 80, easeOut(Math.min(1, u / 0.8))) * sc, gy = feetY - 4;
        g.save(); g.globalCompositeOperation = "lighter";
        for (const [rr0, lw] of [[1.12, 4], [0.8, 2]]) { g.strokeStyle = hexA(col, 0.9); g.lineWidth = lw; g.beginPath(); g.ellipse(cx0, gy, R * rr0, R * rr0 * 0.26, 0, 0, TAU); g.stroke(); }
        g.strokeStyle = hexA("#ffffff", 0.6); g.lineWidth = 2; g.beginPath();
        for (let k = 0; k < 6; k++) { const a1 = tt * 1.2 + (k * TAU) / 6, a2 = a1 + (TAU * 2) / 6; g.moveTo(cx0 + Math.cos(a1) * R, gy + Math.sin(a1) * R * 0.26); g.lineTo(cx0 + Math.cos(a2) * R, gy + Math.sin(a2) * R * 0.26); }
        g.stroke();
        const N = e.n || 12;
        for (let k = 0; k < N; k++) {
          const an = tt * 0.8 + (k * TAU) / N, px = cx0 + Math.cos(an) * R, py = gy + Math.sin(an) * R * 0.26;
          const hgt = (150 + 30 * Math.sin(tt * 13 + k)) * sc * Math.min(1, u * 4);
          const lg = g.createLinearGradient(0, py, 0, py - hgt);
          lg.addColorStop(0, "rgba(255,255,255,0.95)"); lg.addColorStop(0.25, hexA(col, 0.85)); lg.addColorStop(1, hexA(col, 0));
          g.fillStyle = lg; g.fillRect(px - 9 * sc, py - hgt, 18 * sc, hgt);
        }
        if (u > 0.82) { g.fillStyle = `rgba(255,255,255,${0.85 * (1 - (u - 0.82) / 0.18)})`; g.fillRect(0, y0, W, LH); }
        g.restore();
      }
    }
    // 陨落：碎成光点，跑道变暗
    if (r.td !== null && t >= r.td) {
      const u = t - r.td;
      if (u < 1.2) {
        const cx = x, cy = feetY - 70 * sc;
        g.save(); g.globalCompositeOperation = "lighter";
        for (let k = 0; k < 40; k++) {
          const an = hash(k * 2.3) * TAU, sp2 = 80 + 260 * hash(k * 5.1);
          g.fillStyle = hexA(k % 3 ? r.color : "#ffffff", 1 - u / 1.2);
          g.fillRect(cx + Math.cos(an) * sp2 * u * sc, cy + Math.sin(an) * sp2 * u * sc + 60 * u * u, 6 * sc, 6 * sc);
        }
        g.fillStyle = `rgba(255,40,60,${0.45 * Math.max(0, 1 - u * 3)})`; g.fillRect(0, y0, W, LH);
        g.restore();
      }
      if (!L.guest) { g.fillStyle = `rgba(4,4,8,${0.62 * clamp(u / 0.6, 0, 1)})`; g.fillRect(0, y0, W, LH); }
    }
    g.restore();
    return { head, tt };
  }

  // ---------------- 跨跑道攻击 / 震屏 / 巨大身影 ----------------
  // { t, who, fx: "strike", target, color, dur }：从 who 打出一道光到 target 的跑道，target 被打退、做受伤姿势
  function knock(r, t) {
    let k = 0;
    for (const e of S.events) {
      if (e.fx !== "strike" || e.target !== r.id || t < e.t + 0.18 || t > e.t + 1.6) continue;
      const u = t - e.t - 0.18;
      k = Math.max(k, 110 * S.sc * (u < 0.12 ? u / 0.12 : Math.exp(-(u - 0.12) * 3)));
    }
    return k;
  }
  function racerPos(r, t) {
    const m = hostOf(r, t), host = m ? m.into : null;
    const y0 = laneY(host || r, t), x = host ? Math.max(120, laneX(host, t) - 150 * S.sc) : laneX(r, t);
    return { x: x - knock(r, t), y: y0 + S.LH - 30 * S.sc - 95 * S.sc, y0 };
  }
  function drawStrikes(t) {
    for (const e of S.events) {
      if (e.fx !== "strike") continue;
      const D = e.dur || FX_DUR.strike, u = (t - e.t) / D;
      if (u < 0 || u >= 1) continue;
      const a = S.byId[e.who], b = S.byId[e.target];
      if (!a || !b) continue;
      const col = e.color || a.color, A = racerPos(a, t), B = racerPos(b, t);
      const reach = easeOut(Math.min(1, u / 0.22)), ex = lerp(A.x, B.x, reach), ey = lerp(A.y, B.y, reach);
      const fade = u < 0.5 ? 1 : 1 - (u - 0.5) * 2;
      g.save(); g.globalAlpha = fade;
      bolt(A.x + 30, A.y - 20, ex, ey, e.k * 7 + Math.floor(t * 20), 9 * S.sc, col);
      g.globalCompositeOperation = "lighter";
      const rg = g.createRadialGradient(A.x, A.y - 20, 0, A.x, A.y - 20, 90 * S.sc);
      rg.addColorStop(0, hexA(col, 0.7)); rg.addColorStop(1, hexA(col, 0));
      g.fillStyle = rg; g.fillRect(A.x - 100 * S.sc, A.y - 120 * S.sc, 200 * S.sc, 200 * S.sc);
      if (reach >= 1) {
        const k = (u - 0.22) / 0.78;
        ring(B.x, B.y, lerp(20, 190, easeOut(k)) * S.sc, col, 0.9 * (1 - k), 10 * (1 - k) + 1);
        g.fillStyle = hexA(col, 0.4 * (1 - k)); g.fillRect(0, B.y0, W, S.LH);
      }
      g.restore();
    }
  }
  // 震屏：{ t, fx: "shake", amp, dur }；strike / seal / die / finale 也会自动轻震
  function shakeAt(t) {
    let A = 0;
    for (const e of S.events) {
      let amp = 0, D = 0, t0 = e.t;
      if (e.fx === "shake") { amp = e.amp || 16; D = e.dur || 0.6; }
      else if (e.fx === "strike") { amp = 10; D = 0.45; t0 = e.t + 0.18; }
      else if (e.fx === "die" || e.fx === "finale") { amp = 12; D = 0.5; }
      else if (e.fx === "seal") { amp = 9; D = e.dur || FX_DUR.seal; }
      if (!amp || t < t0 || t >= t0 + D) continue;
      A = Math.max(A, amp * (1 - (t - t0) / D));
    }
    if (!A) return [0, 0];
    const f = Math.floor(t * 60);
    return [(hash(f * 1.3) - 0.5) * 2 * A, (hash(f * 2.7 + 9) - 0.5) * 2 * A];
  }
  // 巨大身影：{ t, who, fx: "giant", dur }——这人的巨型虚影压在所有跑道上
  function drawGiant(t) {
    for (const e of S.events) {
      if (e.fx !== "giant") continue;
      const D = e.dur || FX_DUR.giant, a = life(t, e.t, D, 1.2, 1.0);
      const r = S.byId[e.who];
      if (!a || !r) continue;
      const u = easeOut((t - e.t) / 1.6), sc = lerp(3.6, 4.6, u);
      const feet = S.LY + stackH(t) + 20, gx = W * 0.6;
      g.save();
      g.fillStyle = `rgba(10,0,18,${0.42 * a})`; g.fillRect(0, S.LY, W, stackH(t));
      const J = POSES.stand(t * TAU * 0.25);
      J.lean = 0.05; J.lu = 0.9; J.lf = 1.8; J.ru = -0.5; J.rf = -0.2;   // 一只手往前压
      drawStick(r, gx, feet, sc, J, 0.42 * a, t, {});
      g.restore();
    }
  }

  // ---------------- 全屏特效 ----------------
  // { t, fx: "sky", color, dur }：整屏染色 + 落下的雨丝（血雨之类）
  function drawSky(t) {
    for (const e of S.events) {
      if (e.fx !== "sky") continue;
      const D = e.dur || FX_DUR.sky, a = life(t, e.t, D, 0.6, 0.8);
      if (!a) continue;
      const col = e.color || "#ff1a2e";
      g.save();
      g.fillStyle = hexA(col, 0.22 * a); g.fillRect(0, 0, W, H);
      g.strokeStyle = hexA(col, e.rain === false ? 0 : 0.55 * a); g.lineWidth = 2.5;
      g.beginPath();
      for (let i = 0; i < 90; i++) {
        const x = hash(i * 1.7) * W, y = frac(t * (0.7 + 0.5 * hash(i * 3.3)) + hash(i * 9.1)) * (H + 80) - 40;
        g.moveTo(x, y); g.lineTo(x - 6, y + 46);
      }
      g.stroke();
      g.restore();
    }
  }
  // { t, fx: "cutin", who, text, dur }：一条斜着的色带从右边冲进来，大字台词，再从左边退出
  function drawCutin(t) {
    for (const e of S.events) {
      if (e.fx !== "cutin") continue;
      const D = e.dur || FX_DUR.cutin, u = (t - e.t) / D;
      if (u < 0 || u >= 1) continue;
      const r = S.byId[e.who], col = e.color || (r ? r.color : "#ffd36b");
      const off = u < 0.14 ? (1 - easeOut(u / 0.14)) * W * 1.2 : u > 0.86 ? -Math.pow((u - 0.86) / 0.14, 2) * W * 1.2 : 0;
      const dim = u < 0.14 ? u / 0.14 : u > 0.86 ? 1 - (u - 0.86) / 0.14 : 1;
      const cy = e.y || S.LY + Math.min(stackH(t), S.LH * 4) * 0.5;
      g.save();
      g.fillStyle = `rgba(0,0,0,${0.45 * dim})`; g.fillRect(0, 0, W, H);
      g.translate(W / 2 + off, cy); g.rotate(-0.09);
      const lg = g.createLinearGradient(0, -120, 0, 120);
      lg.addColorStop(0, hexA(col, 0.98)); lg.addColorStop(0.5, hexA(col, 0.75)); lg.addColorStop(1, hexA(col, 0.98));
      g.fillStyle = "#08080c"; g.fillRect(-W, -134, W * 2, 268);
      g.fillStyle = lg; g.fillRect(-W, -116, W * 2, 232);
      g.save(); g.globalCompositeOperation = "lighter"; g.strokeStyle = "rgba(255,255,255,0.35)";
      for (let i = 0; i < 26; i++) {
        const yy = -108 + hash(i * 2.9 + e.k) * 216, xx = W - frac(t * 2.6 + hash(i * 5.3)) * W * 2.4, len = 160 + 260 * hash(i * 7.7);
        g.lineWidth = 2 + 4 * hash(i); g.beginPath(); g.moveTo(xx, yy); g.lineTo(xx + len, yy); g.stroke();
      }
      g.restore();
      g.font = `400 ${e.size || 112}px ${BRUSH}`; g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round";
      g.strokeStyle = "rgba(0,0,0,0.92)"; g.lineWidth = 16; g.strokeText(e.text || "", 0, 4);
      g.fillStyle = "#ffffff"; g.shadowColor = "#000"; g.shadowBlur = 8; g.fillText(e.text || "", 0, 4); g.shadowBlur = 0;
      if (r) {
        g.font = `900 32px ${SERIF}`; g.textAlign = "right"; g.fillStyle = "#08080c";
        g.fillText("—— " + r.name, W / 2 - 60, 92);
      }
      g.restore();
    }
  }

  function realmChangeT(r, t) {
    const now = Math.floor(prog(r, t) + 1e-6);
    for (let k = 1; k <= 9; k++) { const tb = t - k / 30; if (Math.floor(prog(r, tb) + 1e-6) !== now) return tb + 1 / 30; }
    return null;
  }
  function leadSince(r, t) {
    for (let k = 1; k <= 9; k++) { const tb = t - k / 30; if (leader(tb) !== r) return tb + 1 / 30; }
    return -1;
  }

  // ---------------- 全局叠层 ----------------
  function drawBanner(t) {
    const list = [];
    S.worlds.forEach((w, i) => { if (w.banner && w.t !== null) list.push({ t: w.t + (i ? 0.2 : 0.3), text: w.banner, dur: 2.2, color: w.color }); });
    S.events.forEach((e) => { if (e.fx === "banner") list.push({ t: e.t, text: e.text, dur: e.dur || 2.2, color: e.color || "#ffd36b" }); });
    for (const b of list) {
      const a = life(t, b.t, b.dur, 0.15, 0.4);
      if (!a) continue;
      const u = easeOut((t - b.t) / 0.35), s = lerp(1.8, 1, u);
      const cy = S.LY + Math.min(S.LH * 1.25, stackH(t) / 2);
      g.save(); g.globalAlpha = a; g.translate(W * 0.3, cy); g.scale(s, s); g.rotate(-0.05);
      g.font = `400 170px ${BRUSH}`; g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round";
      g.strokeStyle = "rgba(0,0,0,0.85)"; g.lineWidth = 18; g.strokeText(b.text, 0, 0);
      g.shadowColor = b.color; g.shadowBlur = 40;
      const gr = g.createLinearGradient(0, -80, 0, 80); gr.addColorStop(0, "#ffffff"); gr.addColorStop(1, b.color);
      g.fillStyle = gr; g.fillText(b.text, 0, 0);
      g.restore();
    }
  }
  function drawFlash(t) {
    for (const e of S.events) {
      if (e.fx !== "flash") continue;
      const dur = e.dur || 0.5, a = life(t, e.t, dur, 0.04, dur - 0.04);
      if (a) { g.fillStyle = hexA(e.color || "#ffffff", 0.8 * a); g.fillRect(0, 0, W, H); }
    }
  }
  function drawFinale(t) {
    const e = S.finale;
    if (!e || t < e.t) return;
    const r = S.byId[e.who], u = t - e.t;
    const col = e.color || "#ffd36b";
    const cx = r ? laneX(r, t) : W / 2, cy = r ? laneY(r, t) + S.LH * 0.55 : S.LY + 500;
    g.save(); g.globalCompositeOperation = "lighter";
    const R = lerp(60, 640, easeOut(u / 2.2));
    const rg = g.createRadialGradient(cx, cy, 0, cx, cy, R);
    rg.addColorStop(0, hexA(col, 0.55)); rg.addColorStop(0.5, hexA(col, 0.18)); rg.addColorStop(1, hexA(col, 0));
    g.fillStyle = rg; g.fillRect(0, 0, W, H);
    for (let k = 0; k < 5; k++) {
      const rad = R * (0.25 + 0.18 * k), rot = t * (k % 2 ? -0.4 : 0.3) * (1 + k * 0.2);
      ring(cx, cy, rad, col, 0.55, 2 + (k === 2 ? 3 : 0));
      const ticks = 24 + k * 12;
      g.strokeStyle = hexA(col, 0.6); g.lineWidth = 2;
      g.beginPath();
      for (let i = 0; i < ticks; i++) {
        const an = rot + (i * TAU) / ticks, l = i % 3 ? 8 : 18;
        g.moveTo(cx + Math.cos(an) * rad, cy + Math.sin(an) * rad);
        g.lineTo(cx + Math.cos(an) * (rad - l), cy + Math.sin(an) * (rad - l));
      }
      g.stroke();
    }
    // 时钟指针（时间系可用，别的也好看）
    g.strokeStyle = hexA("#ffffff", 0.45); g.lineWidth = 3;
    if (e.clock !== false) for (const [len, spd] of [[R * 0.24, 0.6], [R * 0.15, 0.15]]) { const an = t * spd - Math.PI / 2; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(an) * len, cy + Math.sin(an) * len); g.stroke(); }
    for (let i = 0; i < 50; i++) {
      const lt = frac(t * 0.35 + hash(i * 4.1));
      g.fillStyle = hexA(col, 0.9 * Math.sin(lt * Math.PI));
      g.fillRect(cx + (hash(i * 7.3) - 0.5) * R * 1.6, cy + R * 0.6 - lt * R * 1.4, 3, 3);
    }
    g.restore();
    if (e.text && u > 1.0) {
      const v = easeBack((u - 1.0) / 0.45);
      const ty = S.LY + S.LH * 1.55;
      g.save(); g.translate(W / 2, ty); g.scale(lerp(0.4, 1, v), lerp(0.4, 1, v)); g.globalAlpha = clamp((u - 1.0) / 0.2, 0, 1);
      g.font = `400 150px ${BRUSH}`; g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round";
      g.strokeStyle = "rgba(30,15,0,0.95)"; g.lineWidth = 20; g.strokeText(e.text, 0, 0);
      g.shadowColor = col; g.shadowBlur = 50; g.fillStyle = goldFill(40, 150); g.fillText(e.text, 0, 0);
      g.restore();
    }
  }

  function drawFooter(t) {
    if (!S.footer) return;
    g.font = `500 26px ${SANS}`; g.textAlign = "center"; g.fillStyle = "rgba(255,255,255,0.4)";
    g.fillText(S.footer, W / 2, S.LY + stackH(t) + 46);
  }

  // ---------------- 一帧 ----------------
  function renderFrame(t) {
    if (!S) return;
    t = clamp(t, 0, S.total - 1e-4);
    relayout(t);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1; g.globalCompositeOperation = "source-over"; g.shadowBlur = 0;
    g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
    const [dx, dy] = shakeAt(t);
    g.setTransform(1, 0, 0, 1, dx, dy);
    drawSpace(t);
    S.racers.forEach((r) => drawLane(r, t));
    drawGiant(t);
    drawSky(t);
    drawStrikes(t);
    drawBanner(t);
    drawFinale(t);
    drawTitle(t);
    drawCaption(t);
    drawWorldBar(t);
    drawFooter(t);
    drawCutin(t);
    drawFlash(t);
  }

  // ---------------- 音效登记 ----------------
  const SFX_NAMES = ["whoosh", "dash", "thunder", "ding", "levelup", "boom", "stamp", "gong", "shield", "pop", "riser", "sparkle"];
  const AUTO_SFX = { dash: [["dash", 0, 0.8]], thunder: [["thunder", 0, 1.0]], aura: [["ding", 0, 0.7]], shield: [["shield", 0, 0.8]],
    wall: [["stamp", 0, 0.6]], die: [["boom", 0, 1.0], ["stamp", 0.25, 0.9]], burst: [["whoosh", 0, 0.7]], item: [["sparkle", 0, 0.7]],
    banner: [["riser", -1.3, 0.6], ["boom", 0.05, 0.6]], finale: [["gong", 0, 1.0], ["sparkle", 1.0, 0.8]], flash: [["whoosh", 0, 0.6]], fly: [["whoosh", 0, 0.7]],
    absorb: [["sparkle", 0, 0.8], ["ding", 1.0, 0.8]], throw: [["whoosh", 0, 0.8]], chains: [["stamp", 0, 0.8], ["thunder", 0, 0.35]],
    seal: [["riser", 0, 0.7], ["boom", 2.15, 1.0]], stele: [["stamp", 0, 0.7]], sky: [["riser", 0, 0.4]], cutin: [["whoosh", 0, 0.9], ["boom", 0.25, 0.7]],
    merge: [["sparkle", 0, 0.7]], split: [["boom", 0, 0.6]],
    strike: [["thunder", 0, 0.7], ["boom", 0.18, 0.8]], shake: [["boom", 0, 0.6]], giant: [["gong", 0, 0.7], ["riser", 0, 0.5]] };
  function cues() {
    const out = [];
    const add = (t, name, gain) => { if (t >= 0 && t < S.total) out.push({ t: +t.toFixed(3), name, gain: +(gain * S.sfxGain).toFixed(3) }); };
    S.worlds.forEach((w, i) => { if (i && w.banner && w.t !== null) for (const [n, dt, gn] of AUTO_SFX.banner) add(w.t + 0.2 + dt, n, gn); });
    for (const e of S.events) {
      if (e.sfx === false) continue;
      if (typeof e.sfx === "string") { add(e.t, e.sfx, e.gain || 0.8); continue; }
      if (e.fx && AUTO_SFX[e.fx]) for (const [n, dt, gn] of AUTO_SFX[e.fx]) add(e.t + dt, n, gn);
      if (e.say !== undefined || e.tag !== undefined) add(e.t, "pop", 0.5);
      if (e.cap !== undefined && e.whoosh) add(e.t, "whoosh", 0.4);
    }
    return out.sort((a, b) => a.t - b.t);
  }

  // ---------------- 对外 ----------------
  const fontsReady = Promise.all([
    document.fonts.load(`900 40px "Noto Sans SC"`), document.fonts.load(`700 40px "Noto Sans SC"`),
    document.fonts.load(`400 40px "Ma Shan Zheng"`), document.fonts.load(`900 40px "Noto Serif SC"`),
  ]).catch(() => null);
  let readyP = null;
  window.whenReady = function () { return readyP || (readyP = boot()); };
  async function boot() {
    await fontsReady;
    if (!window.__storyDef) { errors.push("没有读到故事文件（index.html?story=stories/xxx.js）"); return false; }
    try { normalize(window.__storyDef); } catch (err) { errors.push("故事解析失败：" + err.message); return false; }
    renderFrame(0);
    return true;
  }
  window.renderFrame = renderFrame;
  window.M = {
    inspect() {
      if (!S) return { total: 0, cuts: [0, 0], scenes: [], cues: [], sfxNames: SFX_NAMES, errors, warnings };
      return {
        total: S.total, cuts: [0, S.total], title: plain(S.title), out: S.out, bgm: S.bgm, bgmGain: S.bgmGain,
        scenes: [{ i: 0, sfx: [], subs: [], shell: false }], cues: cues(), sfxNames: SFX_NAMES,
        caps: S.caps.map((c) => [c.t, plain(String(c.cap))]),
        racers: S.racers.map((r) => ({ id: r.id, name: r.name, td: r.td, end: realmName(prog(r, S.total)) })),
        worlds: S.worlds.map((w) => ({ name: w.name, t: w.t, realms: w.end - w.start })),
        errors, warnings,
      };
    },
    themes: Object.keys(THEMES), poses: Object.keys(POSES),
  };
})();
