import * as ai from "../ai.js";
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const ball = {batter: "Ishaan", bowler: "Naveen", runs: 4, extra: null, wicket: false};
const line = await ai.commentary(ball);
console.log("COMMENTARY", line === ai.template(ball) ? "TEMPLATE" : "GROQ", JSON.stringify(line));
await pause(1200);
for (const text of ["What a shot!", "I will kill you", "you fool"]) {
  console.log("MOD", JSON.stringify(text), await ai.abusive(text));
  await pause(1200);
}
