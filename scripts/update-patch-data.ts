import fs from 'node:fs/promises';
import path from 'node:path';
import { ALL_ROLES } from '../src/shared/types';
import { fetchAndBuildPatchSnapshot } from '../src/main/patchUpdater';

async function main() {
  const start = Date.now();
  const concurrency = Number(process.env.OPGG_CONCURRENCY ?? 10);
  const snapshot = await fetchAndBuildPatchSnapshot({
    region: 'na',
    tier: 'emerald_plus',
    concurrency: Number.isFinite(concurrency) && concurrency > 0 ? concurrency : 10,
    onProgress: (msg) => console.log(`[update-data] ${msg}`),
  });

  const outPath = path.resolve(process.cwd(), 'data', 'patch_latest.json');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(snapshot), 'utf-8');

  const sizeKb = Math.round((await fs.stat(outPath)).size / 1024);
  const allChamps = Object.values(snapshot.champions);
  const aramCount = allChamps.filter((c) => Boolean(c.aramStats && c.aramStats.play > 0)).length;
  const arenaCount = allChamps.filter((c) => Boolean(c.arenaStats && c.arenaStats.play > 0)).length;
  const arenaSynTotal = allChamps.reduce(
    (acc, c) => acc + Object.keys(c.arenaStats?.synergies ?? {}).length,
    0,
  );
  const roleLines = ALL_ROLES.map((role) => {
    const ids = snapshot.roleChampionIds?.[role] ?? [];
    const counters = ids.reduce(
      (acc, id) => acc + Object.keys(snapshot.champions[id].roleStats?.[role]?.counters ?? {}).length,
      0,
    );
    const synergies = ids.reduce(
      (acc, id) => acc + Object.keys(snapshot.champions[id].roleStats?.[role]?.synergies ?? {}).length,
      0,
    );
    return `    ${role.padEnd(7)}: ${String(ids.length).padStart(3)} champs | ${String(counters).padStart(4)} counters | ${String(synergies).padStart(5)} synergies`;
  }).join('\n');

  console.log(
    `[update-data] Done in ${((Date.now() - start) / 1000).toFixed(1)}s -> ${outPath} (${sizeKb} KB)\n` +
      `  Patch: ${snapshot.ddVersion} (${snapshot.region})\n` +
      `  Champions: ${allChamps.length}\n` +
      `  Bot pool: ${snapshot.botChampionIds.length}, Support pool: ${snapshot.supportChampionIds.length}\n` +
      `  ARAM: ${aramCount} champs | Arena: ${arenaCount} champs (${arenaSynTotal} duo synergy edges)\n` +
      `  5-Role Breakdown:\n${roleLines}`,
  );
}

main().catch((err) => {
  console.error('[update-data] Failed:', err);
  process.exit(1);
});
