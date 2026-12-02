'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const WORKFLOWS = path.resolve(__dirname, '../../../workflows');
const PINS_NODE24 = new Map([
  ['actions/checkout', '3d3c42e5aac5ba805825da76410c181273ba90b1'],
  ['actions/setup-node', '949feb2413d6458794dcd2491c4babbbce0c15c1'],
  ['actions/upload-artifact', 'cf430e030ddbb5b0abf93d22962f4752f3646cd9'],
  ['actions/download-artifact', '9000827ccba6bdab643e8b6fd33ac0654aef8333'],
  ['aws-actions/configure-aws-credentials', 'dc15517bef6b1d2dbba9c6871a971c61ecfbc08e'],
  ['SonarSource/sonarqube-scan-action', '70bad232163b09d998ea0707ee80c0ec80798c16'],
]);

test('todos os workflows usam somente os SHAs aprovados de Actions com runtime Node 24', () => {
  let conferidos = 0;
  for (const arquivo of fs.readdirSync(WORKFLOWS).filter((nome) => nome.endsWith('.yml'))) {
    const yaml = fs.readFileSync(path.join(WORKFLOWS, arquivo), 'utf8');
    const usos = [...yaml.matchAll(/^\s*uses:\s+(\S+)/gm)].map((m) => m[1]);
    for (const uso of usos) {
      const [acao, sha] = uso.split('@');
      assert.equal(sha, PINS_NODE24.get(acao), `${arquivo}: ${uso}`);
      conferidos++;
    }
  }
  assert.ok(conferidos > 0, 'nenhum uso de Action encontrado');
});
