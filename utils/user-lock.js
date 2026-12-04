// Ejecuta fn(tx) dentro de una transacción con candado por usuario (db.withUserLock de database.js).
// Con una "db" sin esa función (las falsas de las pruebas unitarias) simplemente ejecuta fn(db).
function withUserLock(db, userId, fn) {
  return typeof db.withUserLock === 'function' ? db.withUserLock(userId, fn) : fn(db);
}

module.exports = { withUserLock };
