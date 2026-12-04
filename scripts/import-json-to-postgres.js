const fs = require('fs/promises');
const path = require('path');
const bcrypt = require('bcryptjs');
const {
  assertImportTargetEmpty,
  closeDatabase,
  importSnapshot,
  initializeDatabase
} = require('../database');

const ROOT_DIR = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const UPLOAD_DIR = path.join(ROOT_DIR, 'public', 'uploads');

const ARRAY_FILES = {
  quizzes: 'quizzes.json',
  users: 'users.json',
  results: 'results.json',
  ratings: 'ratings.json'
};
const STATE_FILES = {
  roles: ['roles.json', { moderator: [], admin: [] }],
  settings: ['settings.json', {}],
  password_reset_codes: ['password_reset_codes.json', {}],
  discord_oauth_states: ['discord_oauth_states.json', {}]
};
const IMAGE_TYPES = {
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp'
};

async function readJsonFile(filePath, fallback) {
  let contents;
  try {
    contents = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
  try {
    return JSON.parse(contents);
  } catch (err) {
    throw new Error(`Invalid JSON in ${path.relative(ROOT_DIR, filePath)}: ${err.message}`);
  }
}

async function migrateAvatars(users) {
  const legacyAvatars = users.filter(user =>
    typeof user.avatar === 'string' && user.avatar.startsWith('/uploads/')
  );
  if (!legacyAvatars.length) return;

  for (const user of legacyAvatars) {
    const filename = path.basename(user.avatar);
    if (filename !== user.avatar.slice('/uploads/'.length)) {
      throw new Error(`Invalid legacy avatar path for user ${user.id}.`);
    }
    const extension = path.extname(filename).toLowerCase();
    const contentType = IMAGE_TYPES[extension];
    if (!contentType) throw new Error(`Unsupported avatar image type for user ${user.id}.`);

    const avatarBuffer = await fs.readFile(path.join(UPLOAD_DIR, filename));
    user.avatar = `data:${contentType};base64,${avatarBuffer.toString('base64')}`;
  }
  console.log(`Converted ${legacyAvatars.length} legacy avatar(s) to data URLs for SQL storage.`);
}

async function hashPlaintextPasswords(users) {
  for (const user of users) {
    if (typeof user.password === 'string' &&
      !user.password.startsWith('$2a$') &&
      !user.password.startsWith('$2b$')) {
      user.password = await bcrypt.hash(user.password, 10);
    }
  }
}

async function main() {
  await initializeDatabase();
  await assertImportTargetEmpty();
  const records = {};
  for (const [collection, filename] of Object.entries(ARRAY_FILES)) {
    const value = await readJsonFile(path.join(DATA_DIR, filename), []);
    if (!Array.isArray(value)) throw new Error(`${filename} must contain a JSON array.`);
    records[collection] = value;
  }

  const state = {};
  for (const [collection, [filename, fallback]] of Object.entries(STATE_FILES)) {
    const value = await readJsonFile(path.join(DATA_DIR, filename), fallback);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${filename} must contain a JSON object.`);
    }
    state[collection] = value;
  }

  await migrateAvatars(records.users);
  await hashPlaintextPasswords(records.users);
  await importSnapshot(records, state);
  console.log('Legacy JSON data imported into PostgreSQL.');
}

main()
  .catch(err => {
    console.error('[Data import] Failed:', err);
    process.exitCode = 1;
  })
  .finally(() => closeDatabase().catch(err => {
    console.error('[Database] Failed to close the connection pool:', err.message || err);
    process.exitCode = 1;
  }));
