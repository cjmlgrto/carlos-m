// Backend for /day, the live party game.
// One endpoint, JSON in/out. Players poll `state`; the host pushes the current "view".
// Storage: Netlify Blobs, one key per vote/player/message so concurrent writes never collide.
import { getStore } from "@netlify/blobs";

const mem = new Map(); // local-test fallback (DAY_LOCAL=1)
function store() {
  if (process.env.DAY_LOCAL) {
    return {
      async get(k, o) { const v = mem.get(k); return v === undefined ? null : (o?.type === "json" ? JSON.parse(v) : v); },
      async set(k, v) { mem.set(k, typeof v === "string" ? v : JSON.stringify(v)); },
      async setJSON(k, v) { mem.set(k, JSON.stringify(v)); },
      async list({ prefix }) { return { blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }; },
      async delete(k) { mem.delete(k); },
    };
  }
  return getStore({ name: "day", consistency: "strong" });
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const rid = () => Math.random().toString(36).slice(2, 10);

async function listJSON(db, prefix) {
  const { blobs } = await db.list({ prefix });
  const items = await Promise.all(blobs.map(b => db.get(b.key, { type: "json" })));
  return items.filter(Boolean);
}

const EMPTY = { gid: "none", phase: "idle", round: 0, view: null };

export default async (req) => {
  const db = store();
  const url = new URL(req.url);
  let body = {};
  if (req.method === "POST") { try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); } }
  const action = url.searchParams.get("action") || body.action;
  const game = (await db.get("game", { type: "json" })) || EMPTY;

  // ---- players ----
  if (action === "state") {
    // Hot path (every player, every ~2s): one read of the game record, plus one vote read only while voting.
    const pid = url.searchParams.get("pid");
    let voted = null;
    if (pid && game.phase === "voting" && game.view?.type !== "draw") {
      const v = await db.get(`${game.gid}/v/${game.round}/${clean(pid, 40)}`, { type: "json" });
      voted = v ? v.option : null;
    }
    return json({ gid: game.gid, phase: game.phase, round: game.round, view: game.view, voted });
  }

  if (action === "join" && req.method === "POST") {
    if (game.gid === "none") return json({ error: "no game yet" }, 409);
    const name = clean(body.name, 20);
    if (!name) return json({ error: "name required" }, 400);
    const pid = rid() + rid();
    await db.setJSON(`${game.gid}/p/${pid}`, { pid, name, at: Date.now() });
    return json({ pid, name, gid: game.gid });
  }

  if (action === "vote" && req.method === "POST") {
    if (game.phase !== "voting") return json({ error: "voting closed" }, 409);
    const p = await db.get(`${game.gid}/p/${clean(body.pid, 40)}`, { type: "json" });
    if (!p) return json({ error: "unknown player" }, 403);
    const ok = (game.view?.options || []).some(o => o.id === body.option);
    if (!ok) return json({ error: "bad option" }, 400);
    await db.setJSON(`${game.gid}/v/${game.round}/${p.pid}`, { pid: p.pid, option: body.option, at: Date.now() });
    return json({ ok: true });
  }

  if (action === "draw" && req.method === "POST") {
    if (game.phase !== "voting" || game.view?.type !== "draw") return json({ error: "not a drawing round" }, 409);
    const p = await db.get(`${game.gid}/p/${clean(body.pid, 40)}`, { type: "json" });
    if (!p) return json({ error: "unknown player" }, 403);
    const img = String(body.img || "");
    if (!/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 250000) return json({ error: "bad image" }, 400);
    await db.setJSON(`${game.gid}/d/${game.round}/${p.pid}`, { pid: p.pid, name: p.name, img, at: Date.now() });
    return json({ ok: true });
  }

  if (action === "rank" && req.method === "POST") {
    if (game.phase !== "voting" || game.view?.type !== "rank") return json({ error: "not a ranking round" }, 409);
    const p = await db.get(`${game.gid}/p/${clean(body.pid, 40)}`, { type: "json" });
    if (!p) return json({ error: "unknown player" }, 403);
    const ids = game.view.cards.map(c => c.id).sort().join(",");
    const order = Array.isArray(body.order) ? body.order.map(String) : [];
    if (order.slice().sort().join(",") !== ids) return json({ error: "bad order" }, 400);
    await db.setJSON(`${game.gid}/r/${game.round}/${p.pid}`, { pid: p.pid, name: p.name, order, at: Date.now() });
    return json({ ok: true });
  }

  if (action === "send" && req.method === "POST") {
    const p = await db.get(`${game.gid}/p/${clean(body.pid, 40)}`, { type: "json" });
    if (!p) return json({ error: "unknown player" }, 403);
    const text = clean(body.text, 280);
    if (!text) return json({ error: "empty" }, 400);
    const id = `${String(Date.now()).padStart(14, "0")}-${rid()}`;
    await db.setJSON(`${game.gid}/m/${id}`, { id, pid: p.pid, name: p.name, text, round: game.round, at: Date.now() });
    return json({ ok: true });
  }

  // ---- host ----
  // No host key: the /day/host/ URL is unlisted (noindex) and that's the whole "auth". Take the game down after the party.

  if (action === "newGame" && req.method === "POST") {
    const g = { gid: rid(), phase: "lobby", round: 0, view: null };
    await db.setJSON("game", g);
    return json(g);
  }

  if (action === "setView" && req.method === "POST") {
    // phase: lobby | voting | result | ended. Bump round whenever a new vote opens.
    const phase = ["lobby", "voting", "result", "ended"].includes(body.phase) ? body.phase : game.phase;
    const round = phase === "voting" && body.newRound ? game.round + 1 : game.round;
    const g = { ...game, phase, round, view: body.view ?? game.view };
    await db.setJSON("game", g);
    return json(g);
  }

  if (action === "host") {
    const players = await listJSON(db, `${game.gid}/p/`);
    const votes = await listJSON(db, `${game.gid}/v/${game.round}/`);
    const messages = await listJSON(db, `${game.gid}/m/`);
    const tally = {};
    for (const v of votes) tally[v.option] = (tally[v.option] || 0) + 1;
    const drawings = url.searchParams.get("drawings") ? (await listJSON(db, `${game.gid}/d/${game.round}/`)).sort((a, b) => a.at - b.at) : undefined;
    const ranks = url.searchParams.get("ranks") ? (await listJSON(db, `${game.gid}/r/${game.round}/`)).map(r => r.order) : undefined;
    return json({ game, players, tally, drawings, ranks, votes: votes.length, messages: messages.sort((a, b) => a.at - b.at).slice(-100) });
  }

  return json({ error: "unknown action" }, 400);
};

export const config = { path: "/api/day" };
