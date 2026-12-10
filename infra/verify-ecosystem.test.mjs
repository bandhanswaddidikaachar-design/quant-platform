import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import {
  detectPortCollisions,
  discoverRepos,
  formatScorecard,
  validateManifest,
  verifyEcosystem,
} from './verify-ecosystem.mjs';

const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n';
const tmpRoots = [];

function makeWorkspace(repos) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qp-eco-verify-'));
  tmpRoots.push(root);
  for (const [name, spec] of Object.entries(repos)) {
    const dir = path.join(root, name);
    fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.git'));
    if (spec.manifest !== undefined) {
      const body = typeof spec.manifest === 'string' ? spec.manifest : JSON.stringify(spec.manifest);
      fs.writeFileSync(path.join(dir, 'REPO_MANIFEST.json'), body);
    }
    if (spec.license !== false) fs.writeFileSync(path.join(dir, 'LICENSE'), spec.license ?? MIT);
    if (spec.notices !== false) fs.writeFileSync(path.join(dir, 'NOTICES.txt'), 'notices\n');
    if (spec.ci !== false) fs.writeFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), 'name: ci\n');
    for (const [rel, content] of Object.entries(spec.files ?? {})) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), content);
    }
  }
  return root;
}

const manifest = (name, ports) => ({
  name,
  upstreams: [{ repo: 'example/lib', license: 'MIT' }],
  ...(ports === undefined ? {} : { ports }),
});

after(() => {
  for (const r of tmpRoots) fs.rmSync(r, { recursive: true, force: true });
});

describe('detectPortCollisions', () => {
  test('reports exact colliding repos and keys', () => {
    const collisions = detectPortCollisions([
      { repo: 'quant-bi', ports: [{ key: 'bi-gateway', port: 4340 }] },
      { repo: 'quant-maps', ports: [{ key: 'mapsCore', port: 4340 }, { key: 'web', port: 3015 }] },
      { repo: 'quant-pay', ports: [{ key: 'pay-portal', port: 4310 }] },
    ]);
    assert.equal(collisions.length, 1);
    assert.equal(collisions[0].port, 4340);
    assert.deepEqual(collisions[0].repos, ['quant-bi', 'quant-maps']);
    assert.deepEqual(collisions[0].owners, [
      { repo: 'quant-bi', key: 'bi-gateway' },
      { repo: 'quant-maps', key: 'mapsCore' },
    ]);
  });

  test('flags duplicate ports inside a single repo', () => {
    const collisions = detectPortCollisions([
      { repo: 'quant-x', ports: [{ key: 'a', port: 5000 }, { key: 'b', port: 5000 }] },
    ]);
    assert.equal(collisions.length, 1);
    assert.deepEqual(collisions[0].repos, ['quant-x']);
  });

  test('returns empty for unique ports', () => {
    assert.deepEqual(
      detectPortCollisions([
        { repo: 'a', ports: [{ key: 'w', port: 1 }] },
        { repo: 'b', ports: [{ key: 'w', port: 2 }] },
      ]),
      [],
    );
  });
});

describe('validateManifest', () => {
  test('accepts a valid manifest and extracts ports', () => {
    const v = validateManifest(manifest('quant-ok', { web: 3000, api: 4200 }), 'quant-ok');
    assert.equal(v.ok, true);
    assert.deepEqual(v.errors, []);
    assert.deepEqual(v.ports, [
      { key: 'web', port: 3000 },
      { key: 'api', port: 4200 },
    ]);
  });

  test('rejects missing name/upstreams and invalid ports', () => {
    const v = validateManifest({ ports: { web: '3000', api: 70000 } }, 'quant-bad');
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => e.includes('"name"')));
    assert.ok(v.errors.some((e) => e.includes('"upstreams"')));
    assert.ok(v.errors.some((e) => e.includes('ports.web')));
    assert.ok(v.errors.some((e) => e.includes('ports.api')));
    assert.deepEqual(v.ports, []);
  });

  test('rejects upstream without license and non-object ports', () => {
    const v = validateManifest({ name: 'x', upstreams: [{ repo: 'a/b' }], ports: [4000] }, 'x');
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => e.includes('missing "license"')));
    assert.ok(v.errors.some((e) => e.includes('"ports" must be an object')));
  });

  test('warns (not fails) on missing ports and name/dir mismatch', () => {
    const v = validateManifest(manifest('other-name'), 'quant-dir');
    assert.equal(v.ok, true);
    assert.ok(v.warnings.some((w) => w.includes('no "ports"')));
    assert.ok(v.warnings.some((w) => w.includes('differs from directory')));
  });
});

describe('verifyEcosystem (fixture workspace)', () => {
  test('discovers repos, skips reserved dirs, flags collisions and missing files', async () => {
    const root = makeWorkspace({
      'quant-a': { manifest: manifest('quant-a', { api: 4340 }) },
      'quant-b': { manifest: manifest('quant-b', { gateway: 4340, web: 3001 }) },
      'quant-c': { manifest: manifest('quant-c', { api: 4500 }), notices: false, ci: false },
      'quant-d': { license: false },
      'quant-e': { manifest: '{ not json' },
      'quant-agpl': {
        manifest: manifest('quant-agpl', { api: 4600 }),
        license: 'GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3\n',
      },
      'quant-studio': { manifest: manifest('quant-studio', { api: 4340 }) },
      wt: { manifest: manifest('wt', { api: 4340 }) },
    });
    fs.mkdirSync(path.join(root, 'not-a-repo'));

    const names = discoverRepos(root).map((r) => r.name);
    assert.deepEqual(names, ['quant-a', 'quant-agpl', 'quant-b', 'quant-c', 'quant-d', 'quant-e']);

    const report = await verifyEcosystem({ root });
    const byName = Object.fromEntries(report.results.map((r) => [r.repo, r]));

    assert.equal(report.ok, false);
    assert.equal(report.collisions.length, 1);
    assert.equal(report.collisions[0].port, 4340);
    assert.deepEqual(report.collisions[0].repos, ['quant-a', 'quant-b']);
    assert.deepEqual(report.summary.collidingRepos, ['quant-a', 'quant-b']);

    assert.equal(byName['quant-a'].status, 'FAIL');
    assert.equal(byName['quant-a'].portStatus, 'COLLIDE(1)');
    assert.ok(byName['quant-a'].issues.some((i) => i.includes('port 4340 (api) collides with quant-b.gateway')));
    assert.ok(byName['quant-b'].issues.some((i) => i.includes('collides with quant-a.api')));

    assert.ok(byName['quant-c'].issues.includes('NOTICES.txt missing'));
    assert.ok(byName['quant-c'].issues.includes('.github/workflows/ci.yml missing'));
    assert.equal(byName['quant-c'].portStatus, 'OK(1)');
    assert.equal(byName['quant-c'].firewall.status, 'PASS');

    assert.ok(byName['quant-d'].issues.includes('REPO_MANIFEST.json missing'));
    assert.ok(byName['quant-d'].issues.includes('LICENSE missing'));
    assert.equal(byName['quant-d'].portStatus, 'n/a');

    assert.ok(byName['quant-e'].issues.some((i) => i.startsWith('REPO_MANIFEST.json parse error')));

    assert.equal(byName['quant-agpl'].license, 'AGPL');
    assert.ok(byName['quant-agpl'].issues.some((i) => i.includes('not permissive')));

    const card = formatScorecard(report);
    assert.match(card, /\| REPO\s+\| LICENSE\s+\| PORT\s+\| FIREWALL\s+\| TESTS\s+\| STATUS\s+\|/);
    assert.match(card, /port 4340: quant-a\.api <-> quant-b\.gateway/);
  });

  test('clean workspace passes; firewall catches banned upstream; --run-tests runs service tests', async () => {
    const root = makeWorkspace({
      'quant-ok': {
        manifest: manifest('quant-ok', { api: 4700 }),
        files: {
          'services/core/tests/ok.test.mjs':
            "import test from 'node:test';\ntest('ok', () => {});\n",
        },
      },
      'quant-banned': {
        manifest: {
          name: 'quant-banned',
          upstreams: [{ repo: 'grafana/grafana', license: 'AGPL-3.0' }],
          ports: { api: 4701 },
        },
      },
    });

    const report = await verifyEcosystem({ root, runTests: true, testTimeoutMs: 60_000 });
    const byName = Object.fromEntries(report.results.map((r) => [r.repo, r]));

    assert.equal(report.collisions.length, 0);
    assert.equal(byName['quant-ok'].status, 'PASS');
    assert.equal(byName['quant-ok'].tests.status, 'PASS');
    assert.equal(byName['quant-ok'].tests.pass, 1);
    assert.equal(byName['quant-banned'].firewall.status, 'FAIL');
    assert.equal(byName['quant-banned'].tests.status, 'NONE');
    assert.equal(byName['quant-banned'].status, 'FAIL');

    const clean = await verifyEcosystem({ root, only: ['quant-ok'] });
    assert.equal(clean.ok, true);
    assert.equal(clean.summary.pass, 1);
  });
});
