/** No treatment effect. Each session and each decision has its own tendency to comply. */
import { looks, type Moment, statistic } from "../src/benefit.ts";

export function simulate(trials = 10000) {
  let seed = 99;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
  let shown = 0;
  for (let trial = 0; trial < trials; trial++) {
    const decisions = Array.from({ length: 30 }, random);
    const rows: Moment[] = [];
    for (let week = 1; week <= 12; week++) {
      for (let session = 0; session < 5; session++) {
        const tendency = random();
        const offset = Math.floor(random() * decisions.length);
        for (let i = 0; i < 4; i++) {
          const d = (offset + i) % decisions.length;
          rows.push({
            session: String(week * 5 + session),
            decision: String(d),
            held: random() < 0.25,
            good: random() < (tendency + decisions[d]!) / 2,
          });
        }
      }
      const look = looks.find(([when]) => when === week);
      if (look && statistic(rows) > look[1]) {
        shown++;
        break;
      }
    }
  }
  return shown / trials;
}
if (import.meta.main) {
  const rate = simulate();
  console.log(`Benefit shown without an effect in ${(100 * rate).toFixed(2)}% of 10,000 runs.`);
  if (rate > 0.03) process.exitCode = 1;
}
