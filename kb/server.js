import http from "node:http";
import crypto from "node:crypto";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {WebSocketServer} from "ws";
import webpush from "web-push";
import {createClient} from "redis";
import * as g from "./game.js";
import * as ai from "./ai.js";

const {PORT=3000,DB_PATH="kb.db",BALL_MS="2500",ADMIN_EMAIL,ADMIN_PASSWORD}=process.env;
const SECRET=process.env.JWT_SECRET||crypto.randomBytes(32).toString("hex");
const db=new DatabaseSync(DB_PATH);
db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS summaries(game INT,innings INT,data TEXT,UNIQUE(game,innings));
CREATE TABLE IF NOT EXISTS subs(endpoint TEXT PRIMARY KEY,data TEXT);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE,name TEXT,hash TEXT,role TEXT);
CREATE TABLE IF NOT EXISTS balls(seq INTEGER PRIMARY KEY,game INT,data TEXT);
CREATE TABLE IF NOT EXISTS preds(user INT,game INT,innings INT,over INT,bucket INT,points INT DEFAULT 0,UNIQUE(user,game,innings,over));
CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY,user INT,name TEXT,text TEXT,at INT)`);
const q=(sql,...a)=>db.prepare(sql).all(...a), run=(sql,...a)=>db.prepare(sql).run(...a);

const state=g.fresh();
let seq=(q("SELECT MIN(seq) m FROM balls WHERE game=(SELECT MAX(game) FROM balls)")[0].m||1)-1;
function sync(){
  for(const r of q("SELECT seq,data FROM balls WHERE seq>? ORDER BY seq",seq)){const b=JSON.parse(r.data);if(b.game!==state.game)Object.assign(state,g.fresh(b.game));g.apply(state,b);seq=r.seq}
}
sync();
const primary=process.env.SIMULATOR!=="0";

const hashPw=(p,salt=crypto.randomBytes(16).toString("hex"))=>new Promise((ok,no)=>crypto.scrypt(p,salt,32,(e,k)=>e?no(e):ok(`${salt}:${k.toString("hex")}`)));
const sign=d=>crypto.createHmac("sha256",SECRET).update(d).digest("base64url");
const token=id=>{const d=Buffer.from(JSON.stringify({id,exp:Date.now()+864e5})).toString("base64url");return `${d}.${sign(d)}`};
function auth(req){
  const [d,s]=(req.headers.authorization||"").replace(/^Bearer /,"").split(".");
  if(!d||!s||s.length!==sign(d).length||!crypto.timingSafeEqual(Buffer.from(s),Buffer.from(sign(d)))) return null;
  const p=JSON.parse(Buffer.from(d,"base64url"));
  return p.exp>Date.now()?q("SELECT id,email,name,role FROM users WHERE id=?",p.id)[0]:null;
}
if(ADMIN_EMAIL&&ADMIN_PASSWORD) run("INSERT INTO users(email,name,hash,role) VALUES(?,?,?,'admin') ON CONFLICT(email) DO UPDATE SET hash=excluded.hash,role='admin'",ADMIN_EMAIL.toLowerCase(),"Admin",await hashPw(ADMIN_PASSWORD));

const wss=new WebSocketServer({noServer:true,maxPayload:1024});
function deliver(msg){
  const data=JSON.stringify(msg);
  for(const c of wss.clients){
    if(msg.type==="ball"){if(msg.seq<=c.seq) continue; c.seq=msg.seq}
    if(c.bufferedAmount>1e6) c.terminate(); else if(c.readyState===1) c.send(data);
  }
}
let pub=null;
if(process.env.REDIS_URL){
  pub=createClient({url:process.env.REDIS_URL}); const sub=pub.duplicate();
  for(const c of [pub,sub]) c.on("error",e=>console.error("redis",e.message));
  await Promise.all([pub.connect(),sub.connect()]);
  await sub.subscribe("kb",m=>{const msg=JSON.parse(m);
    if(msg.type==="simulate"){if(primary) bowl();return}
    if(msg.type==="ball"&&!primary) sync();
    deliver(msg);
  });
}
const broadcast=msg=>pub?pub.publish("kb",JSON.stringify(msg)).catch(console.error):deliver(msg);

let vapid=q("SELECT v FROM kv WHERE k='vapid'")[0];
if(!vapid){run("INSERT OR IGNORE INTO kv VALUES('vapid',?)",JSON.stringify(webpush.generateVAPIDKeys()));vapid=q("SELECT v FROM kv WHERE k='vapid'")[0]}
vapid=JSON.parse(vapid.v);
webpush.setVapidDetails("mailto:"+(ADMIN_EMAIL||"admin@example.com"),vapid.publicKey,vapid.privateKey);
function notify(b){
  const payload=JSON.stringify({title:`Wicket! ${b.batter} is out`,body:`${b.score.team} ${b.score.runs}/${b.score.wickets} (${b.score.overs})`});
  for(const s of q("SELECT * FROM subs")) webpush.sendNotification(JSON.parse(s.data),payload,{TTL:60,timeout:5000})
    .catch(e=>{if(e.statusCode===404||e.statusCode===410) run("DELETE FROM subs WHERE endpoint=?",s.endpoint)});
}
async function summarise(b){
  const balls=q("SELECT data FROM balls WHERE game=?",b.game).map(r=>JSON.parse(r.data)).filter(x=>x.innings===b.innings);
  const byOver={}; for(const x of balls) byOver[x.over]=(byOver[x.over]||0)+x.runs+(x.extra?1:0);
  const top=(o,k)=>Object.entries(o).sort((a,c)=>c[1][k]-a[1][k])[0];
  const [bn,bt]=top(state.bat,"runs"), [wn,w]=top(state.bowl,"wickets"), [ov,r]=Object.entries(byOver).sort((a,c)=>c[1]-a[1])[0];
  const highlights=[`${bn} top scored with ${bt.runs} off ${bt.balls} balls.`,`${wn} led the bowling: ${w.wickets} wickets for ${w.runs} runs.`,`Biggest over: number ${ov}, worth ${r} runs.`];
  const s={game:b.game,innings:b.innings,total:`${b.score.team} ${b.score.runs}/${b.score.wickets} in ${b.score.overs} overs`,highlights};
  s.headline=await ai.headline(s);
  run("INSERT OR REPLACE INTO summaries VALUES(?,?,?)",s.game,s.innings,JSON.stringify(s));
  broadcast({type:"summary",...s});
}

function bowl(){
  if(state.done&&state.innings===2) Object.assign(state,g.fresh(state.game+1));
  else if(state.done) Object.assign(state,g.fresh(state.game,2,state.runs+1));
  const b={type:"ball",matchId:"demo",seq:++seq,...g.nextBall(state),commentary:null};
  g.apply(state,b); b.score=g.score(state);
  run("INSERT INTO balls VALUES(?,?,?)",b.seq,b.game,JSON.stringify(b));
  if((!b.extra&&b.ball===6)||state.done) settle(b);
  broadcast(b);
  if(b.wicket) notify(b);
  if(state.done) summarise(b).catch(console.error);
  ai.commentary(b).then(text=>{ // after the broadcast, so the feed never waits
    b.commentary=text;
    run("UPDATE balls SET data=? WHERE seq=?",JSON.stringify(b),b.seq);
    broadcast({type:"commentary",seq:b.seq,text});
  }).catch(console.error);
  return b;
}
function settle(b){
  const total=q("SELECT data FROM balls WHERE game=?",b.game).map(r=>JSON.parse(r.data))
    .filter(x=>x.innings===b.innings&&x.over===b.over).reduce((n,x)=>n+x.runs+(x.extra?1:0),0);
  for(const p of q("SELECT rowid id,bucket FROM preds WHERE game=? AND innings=? AND over=?",b.game,b.innings,b.over))
    run("UPDATE preds SET points=? WHERE rowid=?",g.points(p.bucket,g.bucket(total)),p.id);
  broadcast({type:"leaderboard"});
}

const hits=new Map();
function limited(key,max,ms){
  const now=Date.now(), list=(hits.get(key)||[]).filter(t=>now-t<ms);
  if(list.length>=max) return true;
  hits.set(key,[...list,now]); return false;
}
const fail=(status,error)=>{throw Object.assign(new Error(error),{status})};
async function body(req){
  let s=""; for await(const c of req){s+=c;if(s.length>1e4) fail(413,"Request too large")}
  try{return JSON.parse(s||"{}")||{}}catch{fail(400,"Invalid JSON")}
}
const text=(v,max)=>typeof v==="string"&&v.trim()&&v.length<=max?v.trim():fail(400,`Text of 1 to ${max} characters required`);

async function route(req,url){
  const p=url.pathname, m=req.method;
  if(p==="/api/health") return {status:"ok"};
  if(m==="POST"&&(p==="/api/auth/signup"||p==="/api/auth/login")){
    if(limited("auth:"+req.socket.remoteAddress,100,6e4)) fail(429,"Too many attempts. Wait a minute.");
    const d=await body(req), email=text(d.email,200).toLowerCase(), pw=text(d.password,200);
    let u=q("SELECT * FROM users WHERE email=?",email)[0];
    if(p.endsWith("signup")){
      if(!/^\S+@\S+\.\S+$/.test(email)||d.password.length<6) fail(400,"Use a valid email and a password of 6+ characters");
      const name=text(d.name,40), hash=await hashPw(pw);
      try{run("INSERT INTO users(email,name,hash,role) VALUES(?,?,?,'fan')",email,name,hash)}catch{fail(409,"That email is already registered")}
      u=q("SELECT * FROM users WHERE email=?",email)[0];
    } else if(!u||await hashPw(pw,u.hash.split(":")[0])!==u.hash) fail(401,"Wrong email or password");
    return {token:token(u.id),user:{id:u.id,email:u.email,name:u.name,role:u.role}};
  }
  if(p==="/api/matches") return {matches:[{id:"demo",name:g.TEAMS.map(t=>t[0]).join(" v "),status:"live",lastSeq:seq,score:g.score(state),card:{bat:state.bat},openOver:g.openOver(state)}]};
  if(p==="/api/push/key") return {key:vapid.publicKey};
  if(m==="POST"&&p==="/api/push"){
    auth(req)||fail(401,"Log in first"); const s=await body(req);
    if(!/^https:\/\/([\w-]+\.)*(googleapis\.com|mozilla\.com|windows\.com|apple\.com)\//.test(s.endpoint)||!s.keys) fail(400,"Invalid subscription");
    run("INSERT OR REPLACE INTO subs VALUES(?,?)",s.endpoint,JSON.stringify(s)); return {ok:true};
  }
  const [,id,action]=p.match(/^\/api\/matches\/([^/]+)\/(\w+)$/)||[];
  if(id!=="demo") fail(404,"Not found");
  if(m==="GET"&&action==="balls") return {balls:q("SELECT data FROM balls WHERE seq>? ORDER BY seq",Number(url.searchParams.get("since"))||0).map(r=>JSON.parse(r.data))};
  if(m==="GET"&&action==="leaderboard") return {leaderboard:q("SELECT u.id userId,u.name,SUM(p.points) points FROM preds p JOIN users u ON u.id=p.user GROUP BY u.id ORDER BY points DESC,u.id LIMIT 50")};
  if(m==="GET"&&action==="chat") return {messages:q("SELECT id,name,text,at FROM chat ORDER BY id DESC LIMIT 50").reverse()};
  if(m==="GET"&&action==="summary") return {summaries:q("SELECT data FROM summaries ORDER BY rowid DESC LIMIT 2").map(r=>JSON.parse(r.data))};
  if(m!=="POST") fail(404,"Not found");
  const user=auth(req)||fail(401,"Log in first"), d=await body(req);
  if(action==="predictions"){
    const bucket=["0-5","6-10","11+"].indexOf(d.bucket), open=g.openOver(state);
    if(bucket<0||!Number.isInteger(d.over)||![1,2].includes(d.innings)) fail(400,"Send innings, over and bucket (0-5, 6-10 or 11+)");
    if(!open||d.innings!==open.innings||d.over!==open.over) fail(409,"That over is locked or not open yet");
    try{run("INSERT INTO preds(user,game,innings,over,bucket) VALUES(?,?,?,?,?)",user.id,state.done&&state.innings===2?state.game+1:state.game,d.innings,d.over,bucket)}
    catch{fail(409,"You already predicted this over")}
    return {ok:true};
  }
  if(action==="chat"){
    const t=text(d.text,200);
    const busy=pub?await pub.eval("local n=redis.call('INCR',KEYS[1]) if n==1 then redis.call('PEXPIRE',KEYS[1],10000) end return n",{keys:["chat:"+user.id]})>5:limited("chat:"+user.id,5,1e4);
    if(busy) fail(429,"Slow down: 5 messages per 10 seconds");
    if(await ai.abusive(t)) fail(422,"Message blocked by moderation");
    const msg={name:user.name,text:t,at:Date.now()};
    msg.id=Number(run("INSERT INTO chat(user,name,text,at) VALUES(?,?,?,?)",user.id,msg.name,t,msg.at).lastInsertRowid);
    broadcast({type:"chat",...msg}); return {message:msg};
  }
  if(action==="ask"){
    if(limited("ask:"+user.id,10,6e4)) fail(429,"Too many questions. Wait a minute.");
    return {answer:await ai.ask(text(d.question,200),state,g.score(state))};
  }
  if(action==="simulate"){
    if(user.role!=="admin") fail(403,"Admins only");
    if(primary) return {ball:bowl()};
    await broadcast({type:"simulate"}); return {queued:true};
  }
  fail(404,"Not found");
}

const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,"http://x");
    if(!url.pathname.startsWith("/api/")){
      const types={"/sw.js":"text/javascript","/manifest.json":"application/manifest+json","/icon.svg":"image/svg+xml"};
      const file=types[url.pathname]?url.pathname.slice(1):"index.html";
      res.writeHead(200,{"content-type":types[url.pathname]||"text/html; charset=utf-8"}); return res.end(readFileSync(new URL("./public/"+file,import.meta.url)));
    }
    const out=await route(req,url);
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(out));
  }catch(e){
    if(!e.status) console.error(e);
    res.writeHead(e.status||500,{"content-type":"application/json"}).end(JSON.stringify({error:e.status?e.message:"Server error"}));
  }
});
server.on("upgrade",(req,socket,head)=>{
  const url=new URL(req.url,"http://x");
  if(url.pathname!=="/ws"||url.searchParams.get("matchId")!=="demo") return socket.destroy();
  wss.handleUpgrade(req,socket,head,ws=>{
    ws.on("error",()=>{}); ws.alive=true; ws.on("pong",()=>ws.alive=true);
    // Replay and joining happen in one synchronous tick, so no live ball can slip between them.
    ws.seq=Number(url.searchParams.get("since"))||0;
    for(const r of q("SELECT seq,data FROM balls WHERE seq>? ORDER BY seq",ws.seq)){ws.send(r.data);ws.seq=r.seq}
    wss.emit("connection",ws);
  });
});
setInterval(()=>{for(const c of wss.clients){if(!c.alive){c.terminate();continue}c.alive=false;c.ping()}},30000);
if(primary) setInterval(bowl,Math.min(Number(BALL_MS),3000));
server.listen(PORT,()=>console.log(`Krikbuzz Live on :${PORT}`));
