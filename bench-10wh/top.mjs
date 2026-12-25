import { readFileSync, readdirSync } from 'node:fs';
const f = readdirSync('.').filter((n) => n.endsWith('.cpuprofile')).sort().at(-1); const p = JSON.parse(readFileSync(f));
const self = new Map(); const dt = p.timeDeltas; const by = new Map(p.nodes.map((n) => [n.id, n]));
p.samples.forEach((id, i) => { const n = by.get(id).callFrame; const k = `${n.functionName || '(anon)'}:${n.lineNumber + 1}`; self.set(k, (self.get(k) ?? 0) + dt[i]); });
for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 22)) console.log(String((v / 1000).toFixed(0)).padStart(7), 'ms', k);
