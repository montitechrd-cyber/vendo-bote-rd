const test = require('node:test');
const assert = require('node:assert');
const { withUserLock } = require('../utils/user-lock');

test('withUserLock usa db.withUserLock si existe y le pasa el id de usuario', async () => {
  const calls = [];
  const db = { withUserLock: async (id, fn) => { calls.push(id); return fn('TX'); } };
  const out = await withUserLock(db, 7, async (tx) => tx + '!');
  assert.deepStrictEqual(calls, [7]);
  assert.strictEqual(out, 'TX!');
});

test('withUserLock sin db.withUserLock (db falsa de pruebas) ejecuta fn con la propia db', async () => {
  const db = { marca: 1 };
  assert.strictEqual(await withUserLock(db, 1, async (tx) => tx.marca), 1);
});

test('withUserLock propaga los errores de fn', async () => {
  await assert.rejects(withUserLock({}, 1, async () => { throw new Error('boom'); }), /boom/);
});
