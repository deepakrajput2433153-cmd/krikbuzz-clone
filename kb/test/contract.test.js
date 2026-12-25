import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import WebSocket from "ws";
import * as g from "../game.js";

test("overs count legal balls only; scoring rules",()=>{
  const s=g.fresh(), b={game:1,innings:1,over:1,batter:"A",bowler:"B",runs:0,extra:"wd",wicket:false};
  g.apply(s,b); assert.equal(g.score(s).overs,"0.0"); assert.equal(s.runs,1);
  assert.deepEqual(g.openOver(s),{innings:1,over:2});
  assert.deepEqual([g.points(1,1),g.points(0,1),g.points(0,2)],[10,3,0]);
});

test("API and WebSocket contract",async t=>{
  const srv=spawn("node",["server.js"],{env:{...process.env,PORT:"3999",DB_PATH:":memory:",BALL_MS:"200",LLM_API_KEY:""}});
  t.after(()=>srv.kill()); await new Promise(r=>srv.stdout.once("data",r));
  const call=async(path,body,token)=>{const r=await fetch("http://localhost:3999/api/"+path,{method:body?"POST":"GET",headers:token?{authorization:"Bearer "+token}:{},body:body&&JSON.stringify(body)});return [r.status,await r.json()]};
  assert.equal((await call("health"))[1].status,"ok");
  const [,{token,user}]=await call("auth/signup",{email:"a@b.co",password:"secret1",name:"A"});
  assert.equal(user.role,"fan");
  assert.equal((await call("matches/demo/simulate",{},token))[0],403);
  const open=(await call("matches"))[1].matches[0].openOver;
  assert.equal((await call("matches/demo/predictions",{...open,bucket:"6-10"},token))[0],200);
  assert.equal((await call("matches/demo/predictions",{...open,bucket:"11+"},token))[0],409);
  assert.equal((await call("matches/demo/chat",{text:"you idiot"},token))[0],422);
  const codes=[];for(let i=0;i<5;i++)codes.push((await call("matches/demo/chat",{text:"go"},token))[0]);
  assert.equal(codes.at(-1),429);
  assert.match((await call("matches/demo/ask",{question:"who will win?"},token))[1].answer,/can't answer/);
  await new Promise(r=>setTimeout(r,700));
  const ws=new WebSocket("ws://localhost:3999/ws?matchId=demo&since=1"), seqs=[];
  await new Promise(r=>ws.on("message",d=>{const m=JSON.parse(d);if(m.type==="ball")seqs.push(m.seq);if(seqs.length===5)r()}));
  ws.close(); assert.deepEqual(seqs,[2,3,4,5,6]);
});
