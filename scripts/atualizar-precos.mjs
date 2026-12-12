// Atualiza os preços do produtos.json usando a API oficial do Mercado Livre.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const API = process.env.ML_API || 'https://api.mercadolibre.com';
const FILE = process.env.PRODUTOS || 'produtos.json';
const { ML_CLIENT_ID, ML_CLIENT_SECRET, ML_REFRESH_TOKEN, GH_PAT, GITHUB_REPOSITORY } = process.env;

function falha(msg) { console.error('ERRO: ' + msg); process.exit(1); }
if (!ML_CLIENT_ID || !ML_CLIENT_SECRET || !ML_REFRESH_TOKEN) falha('Faltam os segredos ML_CLIENT_ID, ML_CLIENT_SECRET ou ML_REFRESH_TOKEN.');

const brl = (n) => 'R$ ' + n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (s) => { s = String(s || '').replace(/[^\d,.]/g, ''); if (!s) return NaN; if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.'); return parseFloat(s); };

function guardarSegredo(valor) {
  const r = spawnSync('gh', ['secret', 'set', 'ML_REFRESH_TOKEN', '--repo', GITHUB_REPOSITORY], {
    input: valor, encoding: 'utf8', env: { ...process.env, GH_TOKEN: GH_PAT },
  });
  if (r.status !== 0) falha('Não consegui guardar o token novo no GitHub (confira o segredo GH_PAT e a permissão Secrets). ' + (r.stderr || '').replace(valor, '***'));
}

// 1) renovar o token (e guardar o novo refresh token ANTES de qualquer outra coisa)
const resp = await fetch(API + '/oauth/token', {
  method: 'POST',
  headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'refresh_token', client_id: ML_CLIENT_ID, client_secret: ML_CLIENT_SECRET, refresh_token: ML_REFRESH_TOKEN }),
});
const tok = await resp.json().catch(() => ({}));
if (!resp.ok || !tok.access_token) falha('O Mercado Livre recusou a renovação do token (' + resp.status + '). Refaça a autorização (workflow "Autorizar Mercado Livre").');
if (tok.refresh_token && tok.refresh_token !== ML_REFRESH_TOKEN) {
  if (!GH_PAT || !GITHUB_REPOSITORY) falha('O Mercado Livre trocou o refresh token, mas faltam GH_PAT/GITHUB_REPOSITORY para guardar o novo.');
  guardarSegredo(tok.refresh_token);
  console.log('Refresh token novo guardado.');
}

// 2) ler produtos
const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const porId = new Map();
for (const l of data.links || []) {
  const m = /^MLB-?(\d+)$/i.exec(String(l.code || '').trim());
  if (m) porId.set('MLB' + m[1], l);
}
console.log(`${porId.size} produto(s) com ID MLB de ${(data.links || []).length}.`);
const ids = [...porId.keys()];

// 3) consultar de 20 em 20
let atualizados = 0, mudaram = 0, ignorados = [];
for (let i = 0; i < ids.length; i += 20) {
  const lote = ids.slice(i, i + 20);
  const r = await fetch(API + '/items?ids=' + lote.join(','), { headers: { Authorization: 'Bearer ' + tok.access_token } });
  if (!r.ok) falha('Consulta de itens falhou (' + r.status + ').');
  const itens = await r.json();
  for (const it of itens) {
    const body = it.body || {};
    const id = body.id || '';
    const l = porId.get(id) || porId.get(lote[itens.indexOf(it)]);
    if (!l) continue;
    if (it.code !== 200 || typeof body.price !== 'number') { ignorados.push(l.code); continue; }
    const antes = l.price;
    l.price = brl(body.price);
    const velho = typeof body.original_price === 'number' && body.original_price > body.price ? body.original_price : null;
    if (velho) { l.oldPrice = brl(velho); l.promo = true; l.autoPromo = true; }
    else {
      if (l.autoPromo) { l.oldPrice = ''; l.promo = false; delete l.autoPromo; }
      else if (l.oldPrice && !(num(l.oldPrice) > body.price)) { l.oldPrice = ''; l.promo = false; }
    }
    if (body.status !== 'active' || (typeof body.available_quantity === 'number' && body.available_quantity < 1)) l.unavailable = true; else delete l.unavailable;
    l.checked = Date.now();
    atualizados++;
    if (antes !== l.price) { mudaram++; console.log(`- ${l.title.slice(0, 50)}: ${antes || '(sem preço)'} -> ${l.price}`); }
  }
}
data.updated = Date.now();
fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
console.log(`Conferidos: ${atualizados}. Preço mudou em: ${mudaram}.`);
if (ignorados.length) console.log('Não consegui consultar (ID de catálogo ou anúncio removido?): ' + ignorados.join(', '));
