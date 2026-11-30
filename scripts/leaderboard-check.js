#!/usr/bin/env node
// Run after npm run build. Exercises the real Nest API against a read-only PostgREST fixture.
// No production credentials, database writes or prize transactions are used.
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomBytes } = require('node:crypto');

const tables = [
  { id: 'small', code: '1/2', hands_per_spin: 100, sort_order: 1 },
  { id: 'large', code: '5/10', hands_per_spin: 50, sort_order: 2 },
  { id: 'empty', code: '20/40', hands_per_spin: 20, sort_order: 3 },
];
const hands = [];
const add = (id, name, table, amount, active = true) => hands.push({
  player_id: id, stake_id: table, hands: amount,
  player: { display_name: name, is_active: active },
});
add('champion', 'Small Champion', 'small', 10000);
add('tie-a', 'Alice', 'small', 5000); add('tie-a', 'Alice', 'large', 40000);
add('tie-b', 'Bob', 'small', 5000); add('tie-b', 'Bob', 'large', 41000);
for (let i = 0; i < 24; i++) {
  add(`other-${String(i).padStart(2, '0')}`, `Other${i}`, 'small', 100 + i);
  add(`other-${String(i).padStart(2, '0')}`, `Other${i}`, 'large', 20000 + i * 500);
}
add('own', 'My Name', 'small', 7);
add('inactive', 'Disabled', 'small', 1000000000, false);

let upstreamFailed = false;
const requests = [];
const fixture = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  requests.push({ method: req.method, path: url.pathname, query: url.searchParams });
  const reply = (status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  if (req.method !== 'GET') return reply(501, { message: 'Fixture is read-only' });
  if (url.pathname === '/rest/v1/ld_campaigns') return reply(200, [{ id: 'campaign', code: 'christmas-2026', status: 'OPEN' }]);
  if (url.pathname === '/rest/v1/ld_wheels') return reply(200, [{ id: 'wheel', code: 'gold', stakes: tables }]);
  if (url.pathname === '/rest/v1/ld_player_hands') {
    if (upstreamFailed) return reply(503, { message: 'Fixture unavailable' });
    const included = (url.searchParams.get('stake_id') || '').slice(4, -1).split(',').map(s => s.replaceAll('"', ''));
    const activeOnly = url.searchParams.get('player.is_active') === 'eq.true';
    const positiveOnly = url.searchParams.get('hands') === 'gt.0';
    const rows = hands.filter(h => included.includes(h.stake_id) && (!activeOnly || h.player.is_active) && (!positiveOnly || h.hands > 0));
    const from = Number(url.searchParams.get('offset') || 0);
    const limit = Number(url.searchParams.get('limit') || 1000);
    return reply(200, rows.slice(from, from + limit));
  }
  return reply(501, { message: 'Dependency route outside this check' });
});

async function main() {
  let app;
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  try {
    process.env.SUPABASE_URL = `http://127.0.0.1:${fixture.address().port}`;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-fixture-only';
    process.env.JWT_SECRET = randomBytes(48).toString('hex');
    require('reflect-metadata');
    const { NestFactory } = require('@nestjs/core');
    const { ValidationPipe } = require('@nestjs/common');
    const { JwtService } = require('@nestjs/jwt');
    const { AppModule } = require('../dist/app.module');
    const { AllExceptionsFilter } = require('../dist/common/all-exceptions.filter');
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
    const jwt = app.get(JwtService);
    const token = jwt.sign({ sub: 'own', role: 'player' });
    let checks = 0;
    async function get(query = '', status = 200, auth = token, wheel = 'gold') {
      const r = await fetch(`${base}/api/campaigns/christmas-2026/wheels/${wheel}/leaderboard${query}`, {
        headers: auth ? { authorization: `Bearer ${auth}` } : {},
      });
      const body = await r.json();
      assert.equal(r.status, status, JSON.stringify(body)); checks++;
      return body;
    }
    const all = await get();
    assert.equal(all.stake, null);
    assert.deepEqual(all.stakes, ['1/2', '5/10', '20/40']);
    assert.equal(all.rows.length, 20);
    assert.equal(all.me.hands, 7);
    assert.equal(all.me.rank, 28); // still returned when the player is outside the top 20
    assert(all.rows.every(row => row.name.endsWith('***') && !('playerId' in row)));
    assert(!all.rows.some(row => row.hands === 10000)); // small-table champion is outside the overall top 20
    checks += 7;

    const small = await get('?stake=1%2F2');
    assert.equal(small.stake, '1/2');
    assert.equal(small.rows[0].hands, 10000); // ranking must happen AFTER filtering
    assert.deepEqual(small.rows.slice(0, 4).map(row => row.rank), [1, 2, 2, 4]);
    assert.equal(small.me.rank, 28);
    assert.equal(small.me.hands, 7);
    assert.deepEqual(await get('?stake=1-2'), small);
    checks += 6;
    const large = await get('?stake=5%2F10');
    assert.equal(large.me, null);
    assert.equal(large.rows[0].hands, 41000);
    const empty = await get('?stake=20%2F40');
    assert.deepEqual(empty.rows, []);
    assert.equal(empty.me, null); checks += 4;
    assert.equal((await get('?stake=50%2F100', 404)).error, 'STAKE_NOT_FOUND');
    assert.equal((await get('?stake=bad', 400)).error, 'VALIDATION_ERROR');
    assert.equal((await get('?stake=1%2F2&stake=5%2F10', 400)).error, 'VALIDATION_ERROR');
    assert.equal((await get('', 401, '')).error, 'UNAUTHORIZED');
    assert.equal((await get('', 401, jwt.sign({ sub: 'own', role: 'admin' }))).error, 'UNAUTHORIZED');
    assert.equal((await get('', 404, token, 'missing')).error, 'WHEEL_NOT_FOUND'); checks += 6;
    upstreamFailed = true;
    assert.deepEqual(await get('?stake=1%2F2', 500), { error: 'INTERNAL_ERROR' }); checks++;
    assert(requests.some(r => r.path.endsWith('/ld_player_hands') && r.query.get('stake_id') === 'in.(small)'));
    assert(requests.some(r => r.path.endsWith('/ld_player_hands') && r.query.get('stake_id') === 'in.(large)'));
    assert(requests.every(r => r.method === 'GET')); checks += 3;
    console.log(`Leaderboard: ${checks} HTTP/response checks passed (real Nest API, local PostgREST fixture).`);
  } finally {
    await app?.close();
    fixture.closeAllConnections();
    await new Promise(resolve => fixture.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
