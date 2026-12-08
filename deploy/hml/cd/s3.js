'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { exigir, MAX } = require('./protocolo');
// Um prefixo por escopo (hml = frontend, hml-backend = backend): cada cliente só toca as chaves do próprio prefixo.
const PREFIXO_POR_ESCOPO = Object.freeze({ frontend: 'hml', backend: 'hml-backend' });
const PREFIXOS = Object.values(PREFIXO_POR_ESCOPO);
function criarS3({ bucket, conta, regiao, executavel = '/usr/local/bin/aws', prefixo = 'hml' }) {
  exigir(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket || '') && !bucket.includes('..') && /^[0-9]{12}$/.test(conta || '') && /^[a-z]{2}-[a-z]+-[1-9]$/.test(regiao || '') && path.isAbsolute(executavel) && PREFIXOS.includes(prefixo), 'S3_CONFIG');
  const chaveValida = new RegExp(`^${prefixo}/(blobs|pedidos|recibos)/[a-zA-Z0-9.-]+\\.json$`);
  exigir(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY && process.env.AWS_SESSION_TOKEN, 'CREDENCIAL_TEMPORARIA_OBRIGATORIA');
  const env = { PATH: process.env.PATH, HOME: os.tmpdir(), AWS_DEFAULT_REGION: regiao, AWS_REGION: regiao, AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN: process.env.AWS_SESSION_TOKEN, AWS_CONFIG_FILE: '/dev/null', AWS_SHARED_CREDENTIALS_FILE: '/dev/null', AWS_EC2_METADATA_DISABLED: 'true', AWS_PAGER: '', AWS_MAX_ATTEMPTS: '2' };
  function executar(args) {
    try { return execFileSync(executavel, [...args, '--region', regiao, '--output', 'json', '--no-cli-pager'], { env, timeout: 30000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) {
      if (e.stderr && /\(NoSuchKey\)/.test(e.stderr.toString())) return null;
      throw Object.assign(new Error('S3_OPERACAO_FALHOU'), { codigo: 'S3_OPERACAO_FALHOU' });
    }
  }
  const identidade = JSON.parse(executar(['sts', 'get-caller-identity']));
  exigir(identidade.Account === conta, 'CONTA_DIVERGENTE');
  function operar(tipo, key, b) {
    exigir(chaveValida.test(key), 'CHAVE_INVALIDA');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hml-s3-'));
    const arquivo = path.join(dir, 'objeto');
    try {
      const args = ['s3api', tipo, '--bucket', bucket, '--key', key, '--expected-bucket-owner', conta];
      if (tipo === 'put-object') {
        exigir(Buffer.isBuffer(b) && b.length <= MAX, 'TAMANHO');
        fs.writeFileSync(arquivo, b, { flag: 'wx', mode: 0o600 });
        const resultado = executar([...args, '--body', arquivo, '--if-none-match', '*', '--server-side-encryption', 'AES256']);
        exigir(resultado !== null, 'S3_PUT_FALHOU');
        return;
      }
      if (key.startsWith(`${prefixo}/recibos/`)) {
        const lista = JSON.parse(executar(['s3api', 'list-objects-v2', '--bucket', bucket, '--prefix', key, '--expected-bucket-owner', conta, '--max-keys', '2', '--no-paginate']));
        if (!(lista.Contents || []).some(o => o.Key === key)) return null;
      }
      const meta = executar([...args, arquivo]);
      if (meta === null) return null;
      exigir(fs.statSync(arquivo).size <= MAX, 'TAMANHO');
      return fs.readFileSync(arquivo);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  function getReciboAtual(key) {
    exigir(chaveValida.test(key) && key.startsWith(`${prefixo}/recibos/`), 'CHAVE_INVALIDA');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hml-s3-'));
    const arquivo = path.join(dir, 'objeto');
    try {
      const resposta = executar(['s3api', 'get-object', '--bucket', bucket, '--key', key, '--expected-bucket-owner', conta, arquivo]);
      if (resposta === null) return null;
      const meta = JSON.parse(resposta);
      exigir(meta && typeof meta.VersionId === 'string' && meta.VersionId.length > 0, 'RECIBO_DIVERGENTE');
      exigir(fs.statSync(arquivo).size <= MAX, 'TAMANHO');
      return { bytes: fs.readFileSync(arquivo), versionId: meta.VersionId };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  return {
    get: key => operar('get-object', key), getReciboAtual, put: (key, b) => operar('put-object', key, b),
    listarRecibos: () => {
      const recibos = new Map();
      const vistos = new Set();
      const marcadores = new Set();
      const sufixo = prefixo === 'hml-backend' ? '(?:\\.resolucao)?' : '';
      const padrao = new RegExp(`^${prefixo}/recibos/[1-9][0-9]{0,19}-[1-9][0-9]{0,5}${sufixo}\\.json$`);
      let keyMarker, versionMarker;
      do {
        const args = ['s3api', 'list-object-versions', '--bucket', bucket, '--prefix', `${prefixo}/recibos/`, '--expected-bucket-owner', conta, '--max-keys', '1000', '--no-paginate'];
        if (keyMarker) args.push('--key-marker', keyMarker);
        if (versionMarker) args.push('--version-id-marker', versionMarker);
        const r = JSON.parse(executar(args));
        exigir(r && typeof r.IsTruncated === 'boolean' && Array.isArray(r.Versions || []) && Array.isArray(r.DeleteMarkers || []), 'FILA_INVALIDA');
        for (const [objetos, excluido] of [[r.Versions || [], false], [r.DeleteMarkers || [], true]]) for (const o of objetos) {
          exigir(o && padrao.test(o.Key) && typeof o.VersionId === 'string' && o.VersionId.length > 0
            && typeof o.IsLatest === 'boolean' && (!excluido || o.VersionId !== 'null'), 'FILA_INVALIDA');
          const identidade = `${o.Key}\0${o.VersionId}`;
          exigir(!vistos.has(identidade), 'FILA_INVALIDA');
          vistos.add(identidade);
          if (!excluido) exigir(typeof o.ETag === 'string' && /^"[^"\r\n]{1,128}"$/.test(o.ETag)
            && Number.isSafeInteger(o.Size) && o.Size >= 0 && o.Size <= MAX
            && typeof o.LastModified === 'string' && Number.isFinite(Date.parse(o.LastModified)), 'FILA_INVALIDA');
          if (o.IsLatest) {
            exigir(!recibos.has(o.Key), 'FILA_INVALIDA');
            recibos.set(o.Key, excluido ? { versionId: o.VersionId, excluido: true }
              : { versionId: o.VersionId, etag: o.ETag, tamanho: o.Size, modificado: o.LastModified });
          }
        }
        if (!r.IsTruncated) break;
        exigir(typeof r.NextKeyMarker === 'string' && r.NextKeyMarker.length > 0, 'FILA_EXCEDE_LIMITE');
        const proximo = `${r.NextKeyMarker}\0${r.NextVersionIdMarker || ''}`;
        exigir(!marcadores.has(proximo), 'FILA_EXCEDE_LIMITE');
        marcadores.add(proximo);
        keyMarker = r.NextKeyMarker;
        versionMarker = r.NextVersionIdMarker;
      } while (true);
      for (const identidade of vistos) exigir(recibos.has(identidade.split('\0')[0]), 'FILA_INVALIDA');
      if (prefixo === 'hml-backend') for (const key of recibos.keys()) if (key.endsWith('.resolucao.json'))
        exigir(recibos.has(key.replace('.resolucao.json', '.json')), 'FILA_INVALIDA');
      return recibos;
    },
    listarPedidos: () => {
      const r = JSON.parse(executar(['s3api', 'list-objects-v2', '--bucket', bucket, '--prefix', `${prefixo}/pedidos/`, '--expected-bucket-owner', conta, '--max-keys', '1000', '--no-paginate']));
      exigir(!r.IsTruncated, 'FILA_EXCEDE_LIMITE');
      return (r.Contents || []).map(o => {
        const m = new RegExp(`^${prefixo}/pedidos/([1-9][0-9]{0,19}-[1-9][0-9]{0,5})\\.json$`).exec(o.Key);
        exigir(m, 'FILA_INVALIDA');
        return { id: m[1], em: Date.parse(o.LastModified) };
      }).sort((a, b) => a.em - b.em).map(o => o.id);
    },
  };
}
module.exports = { criarS3, PREFIXO_POR_ESCOPO };
