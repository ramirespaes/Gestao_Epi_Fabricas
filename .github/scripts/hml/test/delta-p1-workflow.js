'use strict';
// P1 (aprovada por Ramires em 06/12/2026): o deploy-hml.yml passou a entregar ao publicador o selo CSP produzido na mesma
// execução. Este é o delta EXATO da P1; os controles o desfazem (cada trecho uma única vez) antes de comparar com os
// hashes históricos, que não mudam. Qualquer outra alteração do workflow continua reprovando. Não é arquivo de teste.
const assert = require('node:assert/strict');

const DELTA_P1 = [
  ['      artifact_id: ${{ steps.artefato.outputs.artifact-id }}\n      selo_csp_sha256: ${{ steps.selo_csp.outputs.selo_csp_sha256 }}\n      selo_artifact_id: ${{ steps.selo_artefato.outputs.artifact-id }}\n',
    '      artifact_id: ${{ steps.artefato.outputs.artifact-id }}\n'],
  ['      - name: Guardar o selo CSP como artefato próprio (entregue ao publicador desta execução)\n        id: selo_artefato\n',
    '      - name: Guardar o selo CSP como artefato próprio (não é entregue ao agente)\n'],
  ['      # P1: só o selo CSP produzido e conferido nesta execução; o publicador o reconfere contra a release (CSP-01).\n'
    + '      - name: Baixar somente o selo CSP produzido nesta execução\n'
    + '        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n'
    + '        with:\n'
    + '          artifact-ids: ${{ needs.empacotar.outputs.selo_artifact_id }}\n'
    + '          path: ${{ runner.temp }}/selo-aprovado\n\n', ''],
  ['          HML_SELO_CSP: ${{ runner.temp }}/selo-aprovado/selo-csp.json\n          HML_SELO_CSP_SHA256: ${{ needs.empacotar.outputs.selo_csp_sha256 }}\n', ''],
];

function desfazerP1(texto) {
  return DELTA_P1.reduce((t, [inserido, original]) => {
    assert.equal(t.split(inserido).length, 2, `delta P1 presente uma única vez: ${inserido.split('\n')[0].trim()}`);
    return t.replace(inserido, () => original);
  }, texto);
}

module.exports = { DELTA_P1, desfazerP1 };
