/**
 * Demo Studio server: serves the built UI (demo/web/dist), the generated .ics files, and a
 * WebSocket that streams snapshots of the running demo session and accepts persona actions.
 *
 *   npm run demo           build the UI and open the browser
 *   npm run demo:dev       server only (pair with `npx vite demo/web` for UI hot reload)
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { spawn } from "node:child_process";
import { WebSocketServer, type WebSocket } from "ws";
import { loadConfig } from "../../config";
import { Logger } from "../../log";
import type { ClientAction, ServerMessage } from "./protocol";
import { DemoStudio } from "./studio";

const cfg = loadConfig();
const log = new Logger(cfg.LOG_LEVEL === "debug" ? "debug" : "warn");
const DIST = resolve(process.cwd(), "demo/web/dist");
// Hosts like Render assign PORT and need the server reachable from outside; locally stay on localhost.
const port = Number(process.env.PORT) || cfg.DEMO_PORT;
const host = process.env.PORT ? "0.0.0.0" : "127.0.0.1";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

const studio = new DemoStudio(log, cfg.LLM_MODEL);

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname.startsWith("/files/")) {
    const file = studio.session.platform.files.get(decodeURIComponent(url.pathname.slice(7)));
    if (!file) return void res.writeHead(404).end("not found");
    res.writeHead(200, {
      "content-type": file.mime,
      "content-disposition": `attachment; filename="${file.filename.replace(/[^\w.-]/g, "_")}"`,
    });
    return void res.end(Buffer.from(file.data));
  }
  if (!existsSync(join(DIST, "index.html"))) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return void res.end(FALLBACK_PAGE);
  }
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
  let path = resolve(DIST, rel || "index.html");
  if (!path.startsWith(DIST) || !existsSync(path) || statSync(path).isDirectory()) path = join(DIST, "index.html");
  res.writeHead(200, { "content-type": MIME[extname(path)] ?? "application/octet-stream", "cache-control": "no-cache" });
  res.end(readFileSync(path));
}

const server = createServer(serveStatic);
const wss = new WebSocketServer({ server, path: "/ws" });
const clients = new Set<WebSocket>();

function send(ws: WebSocket, msg: ServerMessage) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

let dirty = true;
let lastJson = "";
function broadcast(force = false) {
  if (!clients.size) return;
  if (!dirty && !force) {
    for (const ws of clients) send(ws, { t: "clock", now: studio.clock.now().toISOString() });
    return;
  }
  dirty = false;
  const json = JSON.stringify({ t: "snapshot", state: studio.snapshot() } satisfies ServerMessage);
  if (json === lastJson && !force) return;
  lastJson = json;
  for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(json);
}

studio.setListener(() => {
  dirty = true;
});

// Actions run one at a time so the demo stays deterministic.
let queue: Promise<void> = Promise.resolve();
function enqueue(action: ClientAction, from: WebSocket) {
  queue = queue.then(async () => {
    for (const ws of clients) send(ws, { t: "busy", value: true });
    let ok = true;
    try {
      await studio.act(action);
    } catch (err) {
      ok = false;
      log.error("studio_action_failed", { errorName: err instanceof Error ? err.name : "unknown" });
    } finally {
      dirty = true;
      broadcast(true);
      for (const ws of clients) send(ws, { t: "busy", value: false });
      if (typeof action.id === "number") send(from, { t: "done", id: action.id, ok });
    }
  });
}

wss.on("connection", (ws) => {
  clients.add(ws);
  send(ws, { t: "snapshot", state: studio.snapshot() });
  ws.on("message", (raw) => {
    try {
      const action = JSON.parse(String(raw)) as ClientAction;
      if (action && typeof action.t === "string") enqueue(action, ws);
    } catch {
      /* ignore malformed frames */
    }
  });
  ws.on("close", () => clients.delete(ws));
});

// The demo clock runs in real time; timers (batch flush, reminders) fire from here.
setInterval(() => {
  queue = queue.then(async () => {
    try {
      await studio.tick();
    } catch (err) {
      log.error("tick_failed", { errorName: err instanceof Error ? err.name : "unknown" });
    }
    broadcast();
  });
}, 1000);

function onListenError(err: NodeJS.ErrnoException) {
  if (err.code === "EADDRINUSE") console.error(`\n  Port ${port} is busy. Close the other demo or set DEMO_PORT=4322 in .env.\n`);
  else console.error(`\n  Demo server failed to start (${err.code ?? err.name}).\n`);
  process.exit(1);
}
server.on("error", onListenError);
wss.on("error", onListenError);

server.listen(port, host, () => {
  const url = `http://localhost:${port}`;
  console.log(`\n  🌴 LetsMeet Demo Studio  →  ${url}\n  LLM: ${studio.llm.name}${studio.llm.name === "anthropic" ? ` (${studio.llm.model})` : " (offline, no API key needed)"}\n`);
  if (process.argv.includes("--open")) openBrowser(url);
});

function openBrowser(url: string) {
  const cmd = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    /* user can open it manually */
  }
}

function shutdown() {
  studio.session.close();
  studio.cleanupDb();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

/** Plain chat page used until the React Studio is built (M3 basic web adapter). */
const FALLBACK_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>LetsMeet (basic)</title>
<style>
body{font:14px system-ui;background:#0e1621;color:#e6edf3;margin:0;display:flex;gap:16px;padding:16px}
.col{flex:1;min-width:0}.msg{background:#182533;border-radius:10px;padding:8px 10px;margin:6px 0;white-space:pre-wrap}
.bot{background:#1f3a5a}.from{font-weight:600;font-size:12px;opacity:.8}button{margin:3px 4px 0 0;background:#2b5278;color:#fff;border:0;border-radius:6px;padding:4px 8px;cursor:pointer}
select,input{background:#17212b;color:#fff;border:1px solid #2b5278;border-radius:6px;padding:6px}#log{height:80vh;overflow:auto}
</style></head><body>
<div class="col"><h3>Group</h3><div id="log"></div>
<form id="f"><select id="who"></select> <input id="t" size="50" placeholder="message or /command"> <button>Send</button>
<button type="button" onclick="act({t:'travel',ms:3600000})">+1h</button><button type="button" onclick="act({t:'flush'})">Flush</button>
<button type="button" onclick="act({t:'reset'})">Reset</button></form></div>
<div class="col"><h3>What LetsMeet knows (<span id="clock"></span>)</h3><pre id="cons"></pre></div>
<script>
const ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws');let S=null;
const act=a=>ws.send(JSON.stringify(a));const who=document.getElementById('who');
const esc=s=>s.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const fmt=s=>esc(s).replace(/\\*\\*(.+?)\\*\\*/g,'<b>$1</b>').replace(/__(.+?)__/g,'<i>$1</i>').replace(/\\{\\{u:[^|]+\\|([^}]+)\\}\\}/g,'@$1');
function render(m){const d=document.createElement('div');d.className='msg'+(m.from==='bot'?' bot':'');
d.innerHTML='<div class="from">'+esc(m.fromName)+'</div>'+fmt(m.text)+(m.file?'<div><a href="'+m.file.url+'">📎 '+esc(m.file.filename)+'</a></div>':'');
for(const row of m.buttons){const r=document.createElement('div');for(const b of row){const x=document.createElement('button');x.textContent=b.label;
x.onclick=()=>b.url?window.open(b.url):act({t:'tap',persona:who.value,chatId:m.chatId,messageId:m.id,data:b.data});r.appendChild(x)}d.appendChild(r)}return d}
function draw(){if(!S)return;if(!who.options.length)for(const p of S.personas){const o=document.createElement('option');o.value=p.id;o.textContent=p.name+(p.admin?' (admin)':'');who.appendChild(o)}
const log=document.getElementById('log');log.innerHTML='';S.chats.group.forEach(m=>log.appendChild(render(m)));log.scrollTop=1e9;
document.getElementById('clock').textContent=new Date(S.now).toLocaleString();
document.getElementById('cons').textContent=S.constraints.map(c=>c.name+': '+c.description+' ('+Math.round(c.confidence*100)+'%'+(c.confirmed?' ✓':'')+')').join('\\n')}
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.t==='snapshot'){S=m.state;draw()}};who.onchange=draw;
document.getElementById('f').onsubmit=e=>{e.preventDefault();const t=document.getElementById('t');if(!t.value)return;act({t:'say',persona:who.value,text:t.value});t.value=''};
</script></body></html>`;
