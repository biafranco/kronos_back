import { readFileSync } from 'node:fs';

const directories = process.argv.slice(2);
if (directories.length !== 3) throw new Error('Usage: node test/coverage-matrix.mjs <unit> <integration> <combined>');
const metrics = ['lines', 'branches', 'statements', 'functions'];
const reports = ['unitaria', 'integrada', 'combinada'];
console.log('suite,escopo,arquivo,metrica,cobertos,total,percentual,linhas_com_branches_pendentes');
for (const [index, directory] of directories.entries()) {
  const summary = JSON.parse(readFileSync(`${directory}/coverage-summary.json`, 'utf8'));
  const branches = new Map();
  let filename;
  for (const line of readFileSync(`${directory}/lcov.info`, 'utf8').split('\n')) {
    if (line.startsWith('SF:')) {
      filename = line.slice(3).replace(/^.*?\bsrc\//, 'src/');
      branches.set(filename, new Set());
    } else if (line.startsWith('BRDA:')) {
      const [sourceLine, , , taken] = line.slice(5).split(',');
      if (taken === '-' || taken === '0') branches.get(filename)?.add(sourceLine);
    }
  }

  const scopes = new Map();
  for (const [path, coverage] of Object.entries(summary)) {
    if (path === 'total') continue;
    const file = path.replace(/^.*?\bsrc\//, 'src/');
    const module = file.split('/').length > 2 ? file.split('/')[1] : '(bootstrap)';
    if (!scopes.has(module)) scopes.set(module, Object.fromEntries(metrics.map(metric => [metric, { covered: 0, total: 0 }])));
    for (const metric of metrics) {
      const { covered, total, pct } = coverage[metric];
      scopes.get(module)[metric].covered += covered;
      scopes.get(module)[metric].total += total;
      const pending = metric === 'branches' ? [...(branches.get(file) ?? [])].join(';') : '';
      console.log([reports[index], module, file, metric, covered, total, pct, pending].join(','));
    }
  }

  for (const [module, sums] of [...scopes, ['global', summary.total]]) {
    for (const metric of metrics) {
      const { covered, total } = sums[metric];
      const pct = total === 0 ? '' : (Math.floor(10000 * covered / total) / 100).toFixed(2);
      console.log([reports[index], module, '', metric, covered, total, pct, ''].join(','));
    }
  }
}
