const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const DATABASE_URL = String(process.env.DATABASE_URL || '').trim();
if (!DATABASE_URL) {
  throw new Error('DATABASE_URL must be configured before starting the server.');
}

const ARRAY_TABLES = {
  quizzes: 'quizzes',
  users: 'users',
  results: 'results',
  ratings: 'ratings'
};
const OBJECT_TABLES = {
  roles: 'roles',
  settings: 'settings',
  password_reset_codes: 'password_reset_codes',
  discord_oauth_states: 'discord_oauth_states'
};
const WEBHOOK_EVENTS = [
  'quiz_created',
  'quiz_updated',
  'quiz_deleted',
  'quiz_submission',
  'quiz_rating'
];
const QUIZ_FIELDS = [
  'id', 'title', 'questions', 'owner', 'description', 'difficulty', 'tags', 'slug',
  'partialCreditEnabled', 'requireLogin', 'showQuestionResults',
  'showCorrectAnswersForIncorrect', 'webhooks'
];
const QUESTION_FIELDS = [
  'type', 'text', 'description', 'options', 'correct', 'pairs', 'answer', 'answers',
  'blankIndex'
];
const RESULT_FIELDS = [
  'id', 'quizId', 'userId', 'score', 'raw', 'totalQuestions', 'timestamp',
  'answers', 'correctFileQuestions'
];
const RATING_FIELDS = ['id', 'quizId', 'userId', 'rating', 'review', 'timestamp'];
const pool = new Pool({ connectionString: DATABASE_URL });
pool.on('error', err => {
  console.error('[Database] Unexpected idle client error:', err);
});

function getTable(collection, tableMap) {
  const table = tableMap[collection];
  if (!table) throw new Error(`Unknown data collection: ${collection}`);
  return table;
}

function assertKnownFields(entity, value, allowedFields) {
  const unexpected = Object.keys(value).filter(field => !allowedFields.includes(field));
  if (unexpected.length) {
    throw new TypeError(`Unsupported ${entity} field(s): ${unexpected.join(', ')}.`);
  }
}

function jsonParameter(value) {
  return value == null ? null : JSON.stringify(value);
}

function normalizeTags(tags) {
  if (Array.isArray(tags)) return tags.map(tag => String(tag || '').trim()).filter(Boolean);
  if (typeof tags === 'string') return tags.split(',').map(tag => tag.trim()).filter(Boolean);
  return [];
}

function webhookValues(webhooks) {
  if (webhooks == null) return WEBHOOK_EVENTS.flatMap(() => [null, null]);
  if (typeof webhooks !== 'object' || Array.isArray(webhooks)) {
    throw new TypeError('Quiz webhooks must be an object.');
  }
  assertKnownFields('webhooks', webhooks, ['events', 'eventUrls', 'url']);
  const events = webhooks.events && typeof webhooks.events === 'object' ? webhooks.events : {};
  const eventUrls = webhooks.eventUrls && typeof webhooks.eventUrls === 'object' ? webhooks.eventUrls : {};
  const legacyUrl = typeof webhooks.url === 'string' ? webhooks.url : '';
  return WEBHOOK_EVENTS.flatMap(event => {
    const enabled = events[event] == null ? null : Boolean(events[event]);
    const url = eventUrls[event] || (enabled ? legacyUrl : '') || null;
    return [enabled, url];
  });
}

function readWebhooks(row) {
  const events = {};
  const eventUrls = {};
  let hasWebhooks = false;
  for (const event of WEBHOOK_EVENTS) {
    const enabled = row[`webhook_${event}_enabled`];
    const url = row[`webhook_${event}_url`];
    if (enabled != null || url != null) hasWebhooks = true;
    events[event] = enabled ?? false;
    eventUrls[event] = url ?? '';
  }
  return hasWebhooks ? { events, eventUrls } : null;
}

function normalizeRecords(collection, records) {
  if (!Array.isArray(records)) {
    throw new TypeError(`Expected an array for ${collection}.`);
  }

  const seenIds = new Set();
  return records.map((record, position) => {
    if (!record || typeof record !== 'object' || Array.isArray(record) || record.id == null) {
      throw new TypeError(`Every ${collection} record must be an object with an id.`);
    }

    const id = String(record.id);
    if (!id || seenIds.has(id)) {
      throw new TypeError(`Every ${collection} record must have a unique, non-empty id.`);
    }
    if (collection === 'users' && (typeof record.username !== 'string' || !record.username)) {
      throw new TypeError('Every user record must have a username.');
    }
    seenIds.add(id);
    return { id, position, record };
  });
}

async function insertRecords(client, collection, records) {
  const table = getTable(collection, ARRAY_TABLES);
  const normalized = normalizeRecords(collection, records);
  for (const { id, position, record } of normalized) {
    if (collection === 'users') {
      assertKnownFields('user', record, ['id', 'username', 'password', 'discordId', 'avatar']);
      if (record.avatar != null && typeof record.avatar !== 'string') {
        throw new TypeError(`Avatar for user ${id} must be a string or null.`);
      }
      await client.query(
        `INSERT INTO users (id, username, password, discord_id, position, avatar)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          id,
          record.username,
          record.password ?? null,
          record.discordId == null ? null : String(record.discordId),
          position,
          record.avatar ?? null
        ]
      );
    } else if (collection === 'quizzes') {
      assertKnownFields('quiz', record, QUIZ_FIELDS);
      if (record.questions !== undefined && !Array.isArray(record.questions)) {
        throw new TypeError(`Questions in quiz ${id} must be an array.`);
      }
      const questions = record.questions || [];
      const questionRecords = questions.map((question, questionPosition) => {
        if (!question || typeof question !== 'object' || Array.isArray(question)) {
          throw new TypeError(`Every question in quiz ${id} must be an object.`);
        }
        assertKnownFields('question', question, QUESTION_FIELDS);
        if (question.blankIndex != null && !Number.isInteger(question.blankIndex)) {
          throw new TypeError(`blankIndex for a question in quiz ${id} must be an integer or null.`);
        }
        return {
          id: crypto.randomUUID(),
          position: questionPosition,
          question
        };
      });
      const questionIds = questionRecords.map(question => question.id);
      const webhookData = webhookValues(record.webhooks);

      await client.query(
        `INSERT INTO quizzes (
           id, title, owner_id, description, difficulty, tags, slug, position,
           questions, partial_credit_enabled, require_login, show_question_results,
           show_correct_answers_for_incorrect, ${WEBHOOK_EVENTS.flatMap(event => [
             `webhook_${event}_enabled`, `webhook_${event}_url`
           ]).join(', ')}
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
           ${Array.from({ length: webhookData.length }, (_, index) => `$${14 + index}`).join(', ')}
         )`,
        [
          id,
          record.title || '',
          record.owner || null,
          record.description || '',
          record.difficulty || 'medium',
          normalizeTags(record.tags),
          record.slug || null,
          position,
          questionIds.join(','),
          record.partialCreditEnabled !== false,
          !!record.requireLogin,
          !!record.showQuestionResults,
          !!record.showCorrectAnswersForIncorrect,
          ...webhookData
        ]
      );
      for (const question of questionRecords) {
        await client.query(
          `INSERT INTO questions (
             id, quiz_id, position, question_type, question_text, description,
               options, correct, pairs, answer, answers, blank_index
             ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb, $12)`,
          [
            question.id,
            id,
            question.position,
            question.question.type || 'multiple',
            question.question.text || '',
            question.question.description ?? null,
            jsonParameter(question.question.options),
            jsonParameter(question.question.correct),
            jsonParameter(question.question.pairs),
            jsonParameter(question.question.answer),
            jsonParameter(question.question.answers),
            question.question.blankIndex ?? null
          ]
        );
      }
    } else if (collection === 'results') {
      assertKnownFields('result', record, RESULT_FIELDS);
      await client.query(
        `INSERT INTO results (
           id, quiz_id, user_id, position, score, raw, total_questions, timestamp,
           answers, correct_file_questions
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::integer[])`,
        [
          id,
          record.quizId || null,
          record.userId || null,
          position,
          record.score ?? null,
          record.raw ?? null,
          record.totalQuestions ?? null,
          record.timestamp ?? null,
          jsonParameter(record.answers),
          record.correctFileQuestions || []
        ]
      );
    } else {
      assertKnownFields('rating', record, RATING_FIELDS);
      await client.query(
        `INSERT INTO ratings (id, quiz_id, user_id, position, rating, review, timestamp)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          id,
          record.quizId || null,
          record.userId || null,
          position,
          record.rating ?? null,
          record.review ?? '',
          record.timestamp ?? null
        ]
      );
    }
  }
}

async function insertState(client, stateKey, payload) {
  getTable(stateKey, OBJECT_TABLES);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError(`Expected an object for ${stateKey}.`);
  }

  if (stateKey === 'roles') {
    let position = 0;
    for (const [roleName, members] of Object.entries(payload)) {
      await client.query(
        'INSERT INTO roles (role_name, position) VALUES ($1, $2)',
        [roleName, position++]
      );
      if (!Array.isArray(members)) throw new TypeError(`Members for role ${roleName} must be an array.`);
      for (let memberPosition = 0; memberPosition < members.length; memberPosition++) {
        await client.query(
          'INSERT INTO role_members (role_name, member_id, position) VALUES ($1, $2, $3)',
          [roleName, String(members[memberPosition]), memberPosition]
        );
      }
    }
    return;
  }

  for (const [key, value] of Object.entries(payload)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new TypeError(`Expected an object for ${stateKey} entry ${key}.`);
    }

    if (stateKey === 'settings') {
      const fields = [
        'aiProvider', 'openaiModel', 'openaiApiKey', 'reviewGeneratedQuestions',
        'defaultDifficulty', 'defaultQuestionCount', 'webhooks'
      ];
      assertKnownFields('settings', value, fields);
      const webhookData = webhookValues(value.webhooks);
      await client.query(
        `INSERT INTO settings (
           user_id, ai_provider, openai_model, openai_api_key,
           review_generated_questions, default_difficulty, default_question_count,
           ${WEBHOOK_EVENTS.flatMap(event => [
             `webhook_${event}_enabled`, `webhook_${event}_url`
           ]).join(', ')}
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           ${Array.from({ length: webhookData.length }, (_, index) => `$${8 + index}`).join(', ')}
         )`,
        [
          key,
          value.aiProvider ?? null,
          value.openaiModel ?? null,
          value.openaiApiKey ?? null,
          value.reviewGeneratedQuestions ?? null,
          value.defaultDifficulty ?? null,
          value.defaultQuestionCount ?? null,
          ...webhookData
        ]
      );
    } else if (stateKey === 'password_reset_codes') {
      assertKnownFields('password reset code', value, ['codeHash', 'expiresAt']);
      await client.query(
        'INSERT INTO password_reset_codes (username, code_hash, expires_at) VALUES ($1, $2, $3)',
        [key, value.codeHash ?? null, value.expiresAt == null ? null : Number(value.expiresAt)]
      );
    } else {
      assertKnownFields('Discord OAuth state', value, [
        'purpose', 'userId', 'username', 'includeGuildJoin', 'expiresAt'
      ]);
      await client.query(
        `INSERT INTO discord_oauth_states (
           state, purpose, user_id, username, include_guild_join, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          key,
          value.purpose ?? null,
          value.userId ?? null,
          value.username ?? null,
          value.includeGuildJoin ?? null,
          value.expiresAt == null ? null : Number(value.expiresAt)
        ]
      );
    }
  }
}

async function initializeDatabase() {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(schema);
    await client.query(
      `INSERT INTO roles (role_name, position)
       VALUES ('moderator', 0), ('admin', 1)
       ON CONFLICT (role_name) DO NOTHING`
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function readRecords(collection) {
  if (collection === 'quizzes') {
    const { rows } = await pool.query(
      `SELECT
         quiz.id, quiz.title, quiz.owner_id, quiz.description, quiz.difficulty,
         quiz.tags, quiz.slug, quiz.position, quiz.partial_credit_enabled,
         quiz.require_login, quiz.show_question_results,
         quiz.show_correct_answers_for_incorrect,
         quiz.webhook_quiz_created_enabled, quiz.webhook_quiz_created_url,
         quiz.webhook_quiz_updated_enabled, quiz.webhook_quiz_updated_url,
         quiz.webhook_quiz_deleted_enabled, quiz.webhook_quiz_deleted_url,
         quiz.webhook_quiz_submission_enabled, quiz.webhook_quiz_submission_url,
         quiz.webhook_quiz_rating_enabled, quiz.webhook_quiz_rating_url,
         COALESCE((
           SELECT jsonb_agg(
             jsonb_strip_nulls(jsonb_build_object(
               'type', question.question_type,
               'text', question.question_text,
               'description', question.description,
               'options', question.options,
               'correct', question.correct,
               'pairs', question.pairs,
               'answer', question.answer,
               'answers', question.answers,
               'blankIndex', question.blank_index
             ))
             ORDER BY array_position(string_to_array(quiz.questions, ','), question.id)
           )
           FROM questions AS question
           WHERE question.id = ANY(string_to_array(quiz.questions, ','))
         ), '[]'::jsonb) AS question_records
       FROM quizzes AS quiz
       ORDER BY quiz.position, quiz.id`
    );
    return rows.map(row => {
      const quiz = {
        id: row.id,
        title: row.title,
        owner: row.owner_id,
        description: row.description,
        difficulty: row.difficulty,
        tags: row.tags,
        questions: row.question_records,
        partialCreditEnabled: row.partial_credit_enabled,
        requireLogin: row.require_login,
        showQuestionResults: row.show_question_results,
        showCorrectAnswersForIncorrect: row.show_correct_answers_for_incorrect
      };
      if (row.slug != null) quiz.slug = row.slug;
      const webhooks = readWebhooks(row);
      if (webhooks) quiz.webhooks = webhooks;
      return quiz;
    });
  }

  if (collection === 'users') {
    const { rows } = await pool.query(
      'SELECT id, username, password, discord_id, avatar FROM users ORDER BY position, id'
    );
    return rows.map(row => {
      const user = {
        id: row.id,
        username: row.username,
        avatar: row.avatar
      };
      if (row.password !== null) user.password = row.password;
      if (row.discord_id !== null) user.discordId = row.discord_id;
      return user;
    });
  }

  if (collection === 'results') {
    const { rows } = await pool.query(
      'SELECT id, quiz_id, user_id, score, raw, total_questions, timestamp, answers, correct_file_questions FROM results ORDER BY position, id'
    );
    return rows.map(row => ({
      id: row.id,
      quizId: row.quiz_id,
      userId: row.user_id,
      score: row.score,
      raw: row.raw,
      totalQuestions: row.total_questions,
      timestamp: row.timestamp,
      answers: row.answers,
      correctFileQuestions: row.correct_file_questions || []
    }));
  }

  if (collection === 'ratings') {
    const { rows } = await pool.query(
      'SELECT id, quiz_id, user_id, rating, review, timestamp FROM ratings ORDER BY position, id'
    );
    return rows.map(row => ({
      id: row.id,
      quizId: row.quiz_id,
      userId: row.user_id,
      rating: row.rating,
      review: row.review,
      timestamp: row.timestamp
    }));
  }

  throw new Error(`Unknown data collection: ${collection}`);
}

async function readUserSummaries() {
  const { rows } = await pool.query(
    `SELECT
       id,
       username,
       NULLIF(avatar, '') IS NOT NULL AS has_avatar
     FROM users
     ORDER BY position, id`
  );
  return rows;
}

async function readUserAvatar(userId) {
  const { rows } = await pool.query(
    'SELECT avatar FROM users WHERE id = $1',
    [userId]
  );
  return rows[0]?.avatar || null;
}

async function writeRecords(collection, records) {
  const table = getTable(collection, ARRAY_TABLES);
  const normalized = normalizeRecords(collection, records);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [table]);
    await client.query(`DELETE FROM ${table}`);
    await insertRecords(client, collection, normalized.map(item => item.record));
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function createUserWithCappedRole(user, roleName, maxMembers) {
  const [{ id, record }] = normalizeRecords('users', [user]);
  assertKnownFields('user', record, ['id', 'username', 'password', 'discordId', 'avatar']);
  if (record.avatar != null && typeof record.avatar !== 'string') {
    throw new TypeError(`Avatar for user ${id} must be a string or null.`);
  }
  if (typeof roleName !== 'string' || !roleName || !Number.isInteger(maxMembers) || maxMembers < 0) {
    throw new TypeError('A role name and non-negative integer member limit are required.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', ['users']);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', ['roles']);

    const { rows: userPositionRows } = await client.query(
      'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM users'
    );
    await client.query(
      `INSERT INTO users (id, username, password, discord_id, position, avatar)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        id,
        record.username,
        record.password ?? null,
        record.discordId == null ? null : String(record.discordId),
        userPositionRows[0].position,
        record.avatar ?? null
      ]
    );

    await client.query(
      `INSERT INTO roles (role_name, position)
       SELECT $1, COALESCE(MAX(position), -1) + 1 FROM roles
       ON CONFLICT (role_name) DO NOTHING`,
      [roleName]
    );
    const { rows: memberCountRows } = await client.query(
      'SELECT COUNT(DISTINCT member_id) AS member_count FROM role_members WHERE role_name = $1',
      [roleName]
    );
    if (Number(memberCountRows[0].member_count) < maxMembers) {
      const { rows: memberPositionRows } = await client.query(
        'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM role_members WHERE role_name = $1',
        [roleName]
      );
      await client.query(
        'INSERT INTO role_members (role_name, member_id, position) VALUES ($1, $2, $3)',
        [roleName, id, memberPositionRows[0].position]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function readState(stateKey) {
  if (stateKey === 'roles') {
    const { rows } = await pool.query(
      `SELECT role.role_name, member.member_id
       FROM roles AS role
       LEFT JOIN role_members AS member ON member.role_name = role.role_name
       ORDER BY role.position, role.role_name, member.position`
    );
    const roles = {};
    for (const row of rows) {
      if (!roles[row.role_name]) roles[row.role_name] = [];
      if (row.member_id != null) roles[row.role_name].push(row.member_id);
    }
    return roles;
  }

  if (stateKey === 'settings') {
    const { rows } = await pool.query('SELECT * FROM settings ORDER BY user_id');
    return Object.fromEntries(rows.map(row => {
      const settings = {};
      const fields = [
        ['ai_provider', 'aiProvider'],
        ['openai_model', 'openaiModel'],
        ['openai_api_key', 'openaiApiKey'],
        ['review_generated_questions', 'reviewGeneratedQuestions'],
        ['default_difficulty', 'defaultDifficulty'],
        ['default_question_count', 'defaultQuestionCount']
      ];
      for (const [column, property] of fields) {
        if (row[column] != null) settings[property] = row[column];
      }
      const webhooks = readWebhooks(row);
      if (webhooks) settings.webhooks = webhooks;
      return [row.user_id, settings];
    }));
  }

  if (stateKey === 'password_reset_codes') {
    const { rows } = await pool.query(
      'SELECT username, code_hash, expires_at FROM password_reset_codes ORDER BY username'
    );
    return Object.fromEntries(rows.map(row => [row.username, {
      codeHash: row.code_hash,
      expiresAt: row.expires_at == null ? null : Number(row.expires_at)
    }]));
  }

  if (stateKey === 'discord_oauth_states') {
    const { rows } = await pool.query(
      'SELECT state, purpose, user_id, username, include_guild_join, expires_at FROM discord_oauth_states ORDER BY state'
    );
    return Object.fromEntries(rows.map(row => {
      const entry = {};
      if (row.purpose != null) entry.purpose = row.purpose;
      if (row.user_id != null) entry.userId = row.user_id;
      if (row.username != null) entry.username = row.username;
      if (row.include_guild_join != null) entry.includeGuildJoin = row.include_guild_join;
      if (row.expires_at != null) entry.expiresAt = Number(row.expires_at);
      return [row.state, entry];
    }));
  }

  throw new Error(`Unknown state collection: ${stateKey}`);
}

async function writeState(stateKey, payload) {
  const table = getTable(stateKey, OBJECT_TABLES);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [table]);
    await client.query(`DELETE FROM ${table}`);
    await insertState(client, stateKey, payload);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function assertImportTargetEmpty(client = pool) {
  const { rows: migrationRows } = await client.query(
    "SELECT 1 FROM data_migrations WHERE migration_key = 'legacy-json-import'"
  );
  if (migrationRows.length) {
    throw new Error('Legacy JSON data has already been imported.');
  }

  const { rows } = await client.query(
    `SELECT
       EXISTS (SELECT 1 FROM quizzes) OR
       EXISTS (SELECT 1 FROM users) OR
       EXISTS (SELECT 1 FROM results) OR
       EXISTS (SELECT 1 FROM ratings) OR
       EXISTS (SELECT 1 FROM questions) OR
       EXISTS (SELECT 1 FROM role_members) OR
       EXISTS (SELECT 1 FROM settings) OR
       EXISTS (SELECT 1 FROM password_reset_codes) OR
       EXISTS (SELECT 1 FROM discord_oauth_states) OR
       EXISTS (
         SELECT 1 FROM roles
         WHERE role_name NOT IN ('moderator', 'admin')
       ) AS has_data`
  );
  if (rows[0].has_data) {
    throw new Error('The target database is not empty; refusing to overwrite its data.');
  }
}

async function importSnapshot(records, state) {
  const recordCollections = Object.keys(ARRAY_TABLES);
  const stateCollections = Object.keys(OBJECT_TABLES);
  for (const collection of recordCollections) {
    normalizeRecords(collection, records[collection]);
  }
  for (const stateKey of stateCollections) {
    if (!state[stateKey] || typeof state[stateKey] !== 'object' || Array.isArray(state[stateKey])) {
      throw new TypeError(`Expected an object for ${stateKey}.`);
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('legacy-json-import')::bigint)");
    await assertImportTargetEmpty(client);

    for (const collection of recordCollections) {
      await insertRecords(client, collection, records[collection]);
    }
    for (const stateKey of stateCollections) {
      const table = getTable(stateKey, OBJECT_TABLES);
      await client.query(`DELETE FROM ${table}`);
      await insertState(client, stateKey, state[stateKey]);
    }
    await client.query(
      "INSERT INTO data_migrations (migration_key) VALUES ('legacy-json-import')"
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function closeDatabase() {
  await pool.end();
}

module.exports = {
  closeDatabase,
  assertImportTargetEmpty,
  createUserWithCappedRole,
  importSnapshot,
  initializeDatabase,
  readRecords,
  readUserAvatar,
  readUserSummaries,
  readState,
  writeRecords,
  writeState
};
