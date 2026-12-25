export const TEAMS=[["Mumbai Mavericks",["Arjun","Kabir","Vivaan","Rohan","Ishaan","Dev","Aditya","Yash","Neel","Sameer","Farhan"]],
["Chennai Chargers",["Karthik","Surya","Manoj","Pranav","Harish","Ganesh","Vikram","Ashwin","Imran","Naveen","Joseph"]]];
export const fresh=(game=1,innings=1,target=null)=>({game,innings,target,runs:0,wickets:0,legal:0,over:0,extras:0,fours:0,sixes:0,bat:{},bowl:{},order:[0,1],next:2,done:false,result:null});
export const overs=l=>`${Math.floor(l/6)}.${l%6}`;
export const bucket=r=>r<=5?0:r<=10?1:2;
export const points=(pick,actual)=>pick===actual?10:Math.abs(pick-actual)===1?3:0;

export function nextBall(s,rand=Math.random){
  const bi=s.innings-1, players=TEAMS[bi][1], fielders=TEAMS[1-bi][1];
  const x=rand(), extra=x<0.03?"wd":x<0.045?"nb":null, wicket=!extra&&rand()<0.05;
  const runs=extra||wicket?0:[0,0,0,1,1,1,1,2,2,3,4,4,6][Math.floor(rand()*13)];
  return {game:s.game,innings:s.innings,over:Math.floor(s.legal/6)+1,ball:s.legal%6+1,
    batter:players[s.order[0]],bowler:fielders[6+Math.floor(s.legal/6)%5],runs,extra,wicket};
}

export function apply(s,b){
  if(b.game!==s.game||b.innings!==s.innings) Object.assign(s,fresh(b.game,b.innings,b.innings===2?s.runs+1:null));
  const total=b.runs+(b.extra?1:0), legal=!b.extra;
  const bt=s.bat[b.batter]??={runs:0,balls:0,fours:0,sixes:0}, bw=s.bowl[b.bowler]??={runs:0,balls:0,wickets:0};
  s.runs+=total; s.extras+=b.extra?1:0; s.over=b.over; bw.runs+=total;
  bt.runs+=b.runs; if(b.extra!=="wd") bt.balls++;
  if(b.runs===4){bt.fours++;s.fours++} if(b.runs===6){bt.sixes++;s.sixes++}
  if(legal){s.legal++;bw.balls++}
  if(b.wicket){s.wickets++;bw.wickets++;bt.out=true;if(s.next<11)s.order[0]=s.next++}
  else if(b.runs%2) s.order.reverse();
  if(legal&&s.legal%6===0) s.order.reverse();
  const chased=s.target&&s.runs>=s.target;
  s.done=s.wickets>=10||s.legal>=120||!!chased;
  if(s.done&&s.innings===2) s.result=chased?`${TEAMS[1][0]} won`:s.runs===s.target-1?"Match tied":`${TEAMS[0][0]} won`;
  return s;
}

export const score=s=>({game:s.game,innings:s.innings,team:TEAMS[s.innings-1][0],runs:s.runs,wickets:s.wickets,overs:overs(s.legal),
  runRate:s.legal?+(s.runs*6/s.legal).toFixed(2):0,target:s.target,result:s.result});

// Next over a fan may predict: always one with no delivery bowled yet.
export function openOver(s){
  if(s.done) return s.innings===1?{innings:2,over:1}:null;
  const over=s.over+1;
  return over<=20?{innings:s.innings,over}:s.innings===1?{innings:2,over:1}:null;
}
