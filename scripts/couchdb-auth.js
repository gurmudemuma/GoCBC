function getCouchDBAuth() {
  const username = process.env.COUCHDB_USERNAME || 'admin';
  const password = process.env.COUCHDB_PASSWORD;

  if (!password) {
    throw new Error('Set COUCHDB_PASSWORD before running CouchDB scripts.');
  }

  return { username, password };
}

module.exports = { getCouchDBAuth };
