import WebSocket from "ws";
import * as g from "../ai.js";

const base = "http://localhost:3000";
const results = [];
const check = (name, ok, detail) => {
  results.push({name, ok, detail});
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};

const call = async (path, body, token) => {
  const r = await fetch(base + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: {"content-type": "application/json", ...(token ? {authorization: "Bearer " + token} : {})},
    body: body && JSON.stringify(body),
  });
  let json = null;
  try { json = await r.json(); } catch { json = null; }
  return {status: r.status, json};
};

const email = `fan${Date.now()}@example.com`;
const health = await call("health");
check("health", health.json?.status === "ok", JSON.stringify(health.json));

const signup = await call("auth/signup", {email, password: "secret1", name: "Checker"});
check("signup", signup.status === 200 && signup.json?.user?.role === "fan" && signup.json?.token, `status ${signup.status}`);
const token = signup.json?.token;
const login = await call("auth/login", {email, password: "secret1"});
check("login", login.status === 200 && login.json?.token, `status ${login.status}`);

const sim = await call("matches/demo/simulate", {}, token);
check("simulate blocked for fan", sim.status === 403, `status ${sim.status}`);

const matches = await call("matches");
const match = matches.json?.matches?.[0];
check("matches", match?.id === "demo" && match.score && Number.isFinite(match.score.runRate), match ? `${match.score.runs}/${match.score.wickets} ${match.score.overs} rr ${match.score.runRate}` : "none");

const open = match?.openOver;
const pred = await call("matches/demo/predictions", {...open, bucket: "6-10"}, token);
const dup = await call("matches/demo/predictions", {...open, bucket: "11+"}, token);
check("prediction", pred.status === 200, `status ${pred.status} open ${JSON.stringify(open)}`);
check("prediction lock", dup.status === 409, `status ${dup.status}`);

const abuse = await call("matches/demo/chat", {text: "you idiot"}, token);
check("chat moderation", abuse.status === 422, `status ${abuse.status}`);
const cheer = await call("matches/demo/chat", {text: "What a shot!"}, token);
check("chat allowed", cheer.status === 200 && cheer.json?.message?.text === "What a shot!", `status ${cheer.status} ${cheer.json?.error || ""}`);

const refuse = await call("matches/demo/ask", {question: "who will win?"}, token);
check("ask refuses forecast", refuse.status === 200 && /can't answer/i.test(refuse.json?.answer || ""), refuse.json?.answer || refuse.json?.error);
const top = await call("matches/demo/ask", {question: "who is the top scorer?"}, token);
check("ask top scorer grounded", top.status === 200 && /\d/.test(top.json?.answer || "") && !/can't answer/i.test(top.json?.answer || ""), top.json?.answer || top.json?.error);

const since = Math.max(0, (match?.lastSeq || 0) - 1);
const balls = [];
const ws = new WebSocket(`${base.replace("http", "ws")}/ws?matchId=demo&since=${since}`);
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error("ws timeout")), 8000);
  ws.on("message", (d) => {
    const m = JSON.parse(d);
    if (m.type === "ball") balls.push(m);
    if (balls.length >= 2) { clearTimeout(t); resolve(); }
  });
  ws.on("error", reject);
});
ws.close();
const ordered = balls.every((b, i) => i === 0 || b.seq === balls[i - 1].seq + 1);
check("websocket balls in order", balls.length >= 2 && ordered && balls.every((b) => b.type === "ball"), balls.map((b) => b.seq).join(","));

const sample = balls.at(-1);
const template = g.template(sample);
let commentary = sample.commentary;
const deadline = Date.now() + 8000;
while ((!commentary || commentary === template) && Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 500));
  const again = await call("matches/demo/balls?since=" + (sample.seq - 1));
  commentary = again.json?.balls?.find((b) => b.seq === sample.seq)?.commentary;
}
check("groq commentary", !!commentary && commentary !== template && !/\d/.test(commentary), commentary || "missing");

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `FAILED ${failed.length}/${results.length}` : `ALL ${results.length} PASSED`);
process.exit(failed.length ? 1 : 0);
