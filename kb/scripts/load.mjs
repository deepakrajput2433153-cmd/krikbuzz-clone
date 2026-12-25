// Usage: node scripts/load.mjs https://your-live-link
import WebSocket from "ws";
const base=process.argv[2]||"http://localhost:3000";
const {matches:[m]}=await (await fetch(base+"/api/matches")).json();
const got=new Map();
const clients=Array.from({length:50},()=>new WebSocket(base.replace(/^http/,"ws")+`/ws?matchId=demo&since=${m.lastSeq}`));
clients.forEach(ws=>ws.on("message",d=>{const x=JSON.parse(d);if(x.type==="ball")got.set(x.seq,[...(got.get(x.seq)||[]),Date.now()])}));
setTimeout(()=>{
  const all=[...got.values()].slice(0,-1), full=all.filter(t=>t.length===50).length;
  const spread=Math.max(0,...all.map(t=>Math.max(...t)-Math.min(...t)));
  console.log({balls:all.length,deliveredToAll50:full,maxSpreadMs:spread});
  process.exit(all.length&&full===all.length&&spread<1000?0:1);
},12000);
