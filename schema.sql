CREATE TABLE IF NOT EXISTS quizzes (
  id text PRIMARY KEY,
  title text NOT NULL DEFAULT '',
  owner_id text,
  description text NOT NULL DEFAULT '',
  difficulty text NOT NULL DEFAULT 'medium',
  tags text[] NOT NULL DEFAULT ARRAY[]::text[],
  slug text,
  position bigint NOT NULL,
  questions text NOT NULL DEFAULT '',
  partial_credit_enabled boolean NOT NULL DEFAULT true,
  require_login boolean NOT NULL DEFAULT false,
  show_question_results boolean NOT NULL DEFAULT false,
  show_correct_answers_for_incorrect boolean NOT NULL DEFAULT false,
  webhook_quiz_created_enabled boolean,
  webhook_quiz_created_url text,
  webhook_quiz_updated_enabled boolean,
  webhook_quiz_updated_url text,
  webhook_quiz_deleted_enabled boolean,
  webhook_quiz_deleted_url text,
  webhook_quiz_submission_enabled boolean,
  webhook_quiz_submission_url text,
  webhook_quiz_rating_enabled boolean,
  webhook_quiz_rating_url text
);

CREATE TABLE IF NOT EXISTS questions (
  id text PRIMARY KEY,
  quiz_id text NOT NULL REFERENCES quizzes (id) ON DELETE CASCADE,
  position bigint NOT NULL,
  question_type text NOT NULL DEFAULT 'multiple',
  question_text text NOT NULL DEFAULT '',
  description text,
  options jsonb,
  correct jsonb,
  pairs jsonb,
  answer jsonb,
  answers jsonb,
  blank_index integer
);

ALTER TABLE quizzes
  ADD COLUMN IF NOT EXISTS owner_id text,
  ADD COLUMN IF NOT EXISTS position bigint,
  ADD COLUMN IF NOT EXISTS questions text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS slug text,
  ADD COLUMN IF NOT EXISTS partial_credit_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS require_login boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS show_question_results boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS show_correct_answers_for_incorrect boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS webhook_quiz_created_enabled boolean,
  ADD COLUMN IF NOT EXISTS webhook_quiz_created_url text,
  ADD COLUMN IF NOT EXISTS webhook_quiz_updated_enabled boolean,
  ADD COLUMN IF NOT EXISTS webhook_quiz_updated_url text,
  ADD COLUMN IF NOT EXISTS webhook_quiz_deleted_enabled boolean,
  ADD COLUMN IF NOT EXISTS webhook_quiz_deleted_url text,
  ADD COLUMN IF NOT EXISTS webhook_quiz_submission_enabled boolean,
  ADD COLUMN IF NOT EXISTS webhook_quiz_submission_url text,
  ADD COLUMN IF NOT EXISTS webhook_quiz_rating_enabled boolean,
  ADD COLUMN IF NOT EXISTS webhook_quiz_rating_url text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'quizzes' AND column_name = 'payload'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'questions' AND column_name = 'payload'
  ) THEN
    INSERT INTO questions (id, quiz_id, position, payload)
    SELECT gen_random_uuid()::text, quiz.id, question.ordinality - 1, question.payload
    FROM quizzes AS quiz
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(quiz.payload->'questions') = 'array' THEN quiz.payload->'questions'
        ELSE '[]'::jsonb
      END
    ) WITH ORDINALITY AS question(payload, ordinality)
    WHERE quiz.questions = '';
  ELSIF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'quizzes' AND column_name = 'payload'
  ) THEN
    INSERT INTO questions (
      id, quiz_id, position, question_type, question_text, description,
      options, correct, pairs, answer, answers
    )
    SELECT
      gen_random_uuid()::text,
      quiz.id,
      question.ordinality - 1,
      COALESCE(question.payload->>'type', 'multiple'),
      COALESCE(question.payload->>'text', ''),
      question.payload->>'description',
      question.payload->'options',
      question.payload->'correct',
      question.payload->'pairs',
      question.payload->'answer',
      question.payload->'answers'
    FROM quizzes AS quiz
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(quiz.payload->'questions') = 'array' THEN quiz.payload->'questions'
        ELSE '[]'::jsonb
      END
    ) WITH ORDINALITY AS question(payload, ordinality)
    WHERE quiz.questions = '';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'quizzes' AND column_name = 'payload'
  ) THEN
    UPDATE quizzes AS quiz
    SET questions = (
      SELECT string_agg(question.id, ',' ORDER BY question.position)
      FROM questions AS question
      WHERE question.quiz_id = quiz.id
    )
    WHERE quiz.questions = ''
      AND EXISTS (SELECT 1 FROM questions AS question WHERE question.quiz_id = quiz.id);

    IF EXISTS (
      SELECT 1 FROM quizzes
      WHERE (payload - ARRAY[
        'id', 'title', 'questions', 'owner', 'description', 'difficulty', 'tags', 'slug',
        'partialCreditEnabled', 'requireLogin', 'showQuestionResults',
        'showCorrectAnswersForIncorrect', 'webhooks'
      ]::text[]) <> '{}'::jsonb
    ) THEN
      RAISE EXCEPTION 'A quiz contains fields without dedicated SQL columns.';
    END IF;

    ALTER TABLE quizzes
      DROP COLUMN IF EXISTS title,
      DROP COLUMN IF EXISTS description,
      DROP COLUMN IF EXISTS difficulty,
      DROP COLUMN IF EXISTS tags;
    ALTER TABLE quizzes
      ADD COLUMN title text NOT NULL DEFAULT '',
      ADD COLUMN description text NOT NULL DEFAULT '',
      ADD COLUMN difficulty text NOT NULL DEFAULT 'medium',
      ADD COLUMN tags text[] NOT NULL DEFAULT ARRAY[]::text[];

    UPDATE quizzes
    SET title = COALESCE(payload->>'title', ''),
        owner_id = COALESCE(owner_id, payload->>'owner'),
        description = COALESCE(payload->>'description', ''),
        difficulty = COALESCE(payload->>'difficulty', 'medium'),
        tags = CASE
          WHEN jsonb_typeof(payload->'tags') = 'array'
            THEN ARRAY(SELECT jsonb_array_elements_text(payload->'tags'))
          WHEN jsonb_typeof(payload->'tags') = 'string'
            THEN string_to_array(payload->>'tags', ',')
          ELSE ARRAY[]::text[]
        END,
        slug = COALESCE(slug, payload->>'slug'),
        partial_credit_enabled = COALESCE(
          NULLIF(payload->>'partialCreditEnabled', '')::boolean, true
        ),
        require_login = COALESCE(NULLIF(payload->>'requireLogin', '')::boolean, false),
        show_question_results = COALESCE(
          NULLIF(payload->>'showQuestionResults', '')::boolean, false
        ),
        show_correct_answers_for_incorrect = COALESCE(
          NULLIF(payload->>'showCorrectAnswersForIncorrect', '')::boolean, false
        ),
        webhook_quiz_created_enabled = NULLIF(payload->'webhooks'->'events'->>'quiz_created', '')::boolean,
        webhook_quiz_created_url = COALESCE(
          NULLIF(payload->'webhooks'->'eventUrls'->>'quiz_created', ''),
          CASE WHEN COALESCE(NULLIF(payload->'webhooks'->'events'->>'quiz_created', '')::boolean, false)
            THEN NULLIF(payload->'webhooks'->>'url', '') END
        ),
        webhook_quiz_updated_enabled = NULLIF(payload->'webhooks'->'events'->>'quiz_updated', '')::boolean,
        webhook_quiz_updated_url = COALESCE(
          NULLIF(payload->'webhooks'->'eventUrls'->>'quiz_updated', ''),
          CASE WHEN COALESCE(NULLIF(payload->'webhooks'->'events'->>'quiz_updated', '')::boolean, false)
            THEN NULLIF(payload->'webhooks'->>'url', '') END
        ),
        webhook_quiz_deleted_enabled = NULLIF(payload->'webhooks'->'events'->>'quiz_deleted', '')::boolean,
        webhook_quiz_deleted_url = COALESCE(
          NULLIF(payload->'webhooks'->'eventUrls'->>'quiz_deleted', ''),
          CASE WHEN COALESCE(NULLIF(payload->'webhooks'->'events'->>'quiz_deleted', '')::boolean, false)
            THEN NULLIF(payload->'webhooks'->>'url', '') END
        ),
        webhook_quiz_submission_enabled = NULLIF(payload->'webhooks'->'events'->>'quiz_submission', '')::boolean,
        webhook_quiz_submission_url = COALESCE(
          NULLIF(payload->'webhooks'->'eventUrls'->>'quiz_submission', ''),
          CASE WHEN COALESCE(NULLIF(payload->'webhooks'->'events'->>'quiz_submission', '')::boolean, false)
            THEN NULLIF(payload->'webhooks'->>'url', '') END
        ),
        webhook_quiz_rating_enabled = NULLIF(payload->'webhooks'->'events'->>'quiz_rating', '')::boolean,
        webhook_quiz_rating_url = COALESCE(
          NULLIF(payload->'webhooks'->'eventUrls'->>'quiz_rating', ''),
          CASE WHEN COALESCE(NULLIF(payload->'webhooks'->'events'->>'quiz_rating', '')::boolean, false)
            THEN NULLIF(payload->'webhooks'->>'url', '') END
        );
    ALTER TABLE quizzes DROP COLUMN payload;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'questions' AND column_name = 'payload'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM questions
      WHERE (payload - ARRAY[
        'type', 'text', 'description', 'options', 'correct', 'pairs', 'answer', 'answers',
        'blankIndex'
      ]::text[]) <> '{}'::jsonb
    ) THEN
      RAISE EXCEPTION 'A question contains fields without dedicated SQL columns.';
    END IF;

    ALTER TABLE questions
      DROP COLUMN IF EXISTS question_type,
      DROP COLUMN IF EXISTS question_text,
      DROP COLUMN IF EXISTS blank_index;
    ALTER TABLE questions
      ADD COLUMN question_type text NOT NULL DEFAULT 'multiple',
      ADD COLUMN question_text text NOT NULL DEFAULT '',
      ADD COLUMN description text,
      ADD COLUMN options jsonb,
      ADD COLUMN correct jsonb,
      ADD COLUMN pairs jsonb,
      ADD COLUMN answer jsonb,
      ADD COLUMN answers jsonb,
      ADD COLUMN blank_index integer;

    UPDATE questions
    SET question_type = COALESCE(payload->>'type', 'multiple'),
        question_text = COALESCE(payload->>'text', ''),
        description = payload->>'description',
        options = payload->'options',
        correct = payload->'correct',
        pairs = payload->'pairs',
        answer = payload->'answer',
        answers = payload->'answers',
        blank_index = NULLIF(payload->>'blankIndex', '')::integer;
    ALTER TABLE questions DROP COLUMN payload;
  END IF;
END $$;

ALTER TABLE questions
  ADD COLUMN IF NOT EXISTS blank_index integer;

CREATE INDEX IF NOT EXISTS quizzes_owner_idx ON quizzes (owner_id);
CREATE INDEX IF NOT EXISTS quizzes_position_idx ON quizzes (position);
CREATE INDEX IF NOT EXISTS quizzes_title_idx ON quizzes (title);
CREATE INDEX IF NOT EXISTS questions_quiz_position_idx ON questions (quiz_id, position);

CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  username text NOT NULL UNIQUE,
  position bigint NOT NULL,
  password text,
  discord_id text,
  avatar text
);
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS password text,
  ADD COLUMN IF NOT EXISTS discord_id text,
  ADD COLUMN IF NOT EXISTS avatar text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'payload'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM users
      WHERE (payload - ARRAY['id', 'username', 'password', 'discordId', 'avatar']::text[]) <> '{}'::jsonb
    ) THEN
      RAISE EXCEPTION 'A user contains fields without dedicated SQL columns.';
    END IF;
    UPDATE users
    SET password = COALESCE(password, payload->>'password'),
        discord_id = COALESCE(discord_id, payload->>'discordId'),
        avatar = COALESCE(avatar, payload->>'avatar');
    ALTER TABLE users DROP COLUMN payload;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS users_position_idx ON users (position);

CREATE TABLE IF NOT EXISTS results (
  id text PRIMARY KEY,
  quiz_id text,
  user_id text,
  position bigint NOT NULL,
  score double precision,
  raw double precision,
  total_questions integer,
  timestamp text,
  answers jsonb,
  correct_file_questions integer[] NOT NULL DEFAULT ARRAY[]::integer[]
);
ALTER TABLE results
  ADD COLUMN IF NOT EXISTS score double precision,
  ADD COLUMN IF NOT EXISTS raw double precision,
  ADD COLUMN IF NOT EXISTS total_questions integer,
  ADD COLUMN IF NOT EXISTS timestamp text,
  ADD COLUMN IF NOT EXISTS answers jsonb,
  ADD COLUMN IF NOT EXISTS correct_file_questions integer[] NOT NULL DEFAULT ARRAY[]::integer[];

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'results' AND column_name = 'payload'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM results
      WHERE (payload - ARRAY[
        'id', 'quizId', 'userId', 'score', 'raw', 'totalQuestions',
        'timestamp', 'answers', 'correctFileQuestions'
      ]::text[]) <> '{}'::jsonb
    ) THEN
      RAISE EXCEPTION 'A result contains fields without dedicated SQL columns.';
    END IF;
    UPDATE results
    SET quiz_id = COALESCE(quiz_id, payload->>'quizId'),
        user_id = COALESCE(user_id, payload->>'userId'),
        score = NULLIF(payload->>'score', '')::double precision,
        raw = NULLIF(payload->>'raw', '')::double precision,
        total_questions = NULLIF(payload->>'totalQuestions', '')::integer,
        timestamp = payload->>'timestamp',
        answers = payload->'answers',
        correct_file_questions = CASE
          WHEN jsonb_typeof(payload->'correctFileQuestions') = 'array'
            THEN ARRAY(
              SELECT item.value::integer
              FROM jsonb_array_elements_text(payload->'correctFileQuestions') AS item(value)
            )
          ELSE ARRAY[]::integer[]
        END;
    ALTER TABLE results DROP COLUMN payload;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS results_quiz_idx ON results (quiz_id);
CREATE INDEX IF NOT EXISTS results_user_idx ON results (user_id);
CREATE INDEX IF NOT EXISTS results_position_idx ON results (position);

CREATE TABLE IF NOT EXISTS ratings (
  id text PRIMARY KEY,
  quiz_id text,
  user_id text,
  position bigint NOT NULL,
  rating double precision,
  review text NOT NULL DEFAULT '',
  timestamp text
);
ALTER TABLE ratings
  ADD COLUMN IF NOT EXISTS rating double precision,
  ADD COLUMN IF NOT EXISTS review text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS timestamp text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'ratings' AND column_name = 'payload'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM ratings
      WHERE (payload - ARRAY[
        'id', 'quizId', 'userId', 'rating', 'review', 'timestamp'
      ]::text[]) <> '{}'::jsonb
    ) THEN
      RAISE EXCEPTION 'A rating contains fields without dedicated SQL columns.';
    END IF;
    UPDATE ratings
    SET quiz_id = COALESCE(quiz_id, payload->>'quizId'),
        user_id = COALESCE(user_id, payload->>'userId'),
        rating = NULLIF(payload->>'rating', '')::double precision,
        review = COALESCE(payload->>'review', ''),
        timestamp = payload->>'timestamp';
    ALTER TABLE ratings DROP COLUMN payload;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS ratings_quiz_idx ON ratings (quiz_id);
CREATE INDEX IF NOT EXISTS ratings_user_idx ON ratings (user_id);
CREATE INDEX IF NOT EXISTS ratings_position_idx ON ratings (position);

CREATE TABLE IF NOT EXISTS roles (
  role_name text PRIMARY KEY,
  position bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS role_members (
  role_name text NOT NULL REFERENCES roles (role_name) ON DELETE CASCADE,
  member_id text NOT NULL,
  position bigint NOT NULL,
  PRIMARY KEY (role_name, position)
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'roles' AND column_name = 'members'
  ) THEN
    INSERT INTO role_members (role_name, member_id, position)
    SELECT role.role_name, member.value, member.ordinality - 1
    FROM roles AS role
    CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(role.members, '[]'::jsonb))
      WITH ORDINALITY AS member(value, ordinality)
    ON CONFLICT (role_name, position) DO NOTHING;
    ALTER TABLE roles DROP COLUMN members;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS settings (
  user_id text PRIMARY KEY,
  ai_provider text,
  openai_model text,
  openai_api_key text,
  review_generated_questions boolean,
  default_difficulty text,
  default_question_count integer,
  webhook_quiz_created_enabled boolean,
  webhook_quiz_created_url text,
  webhook_quiz_updated_enabled boolean,
  webhook_quiz_updated_url text,
  webhook_quiz_deleted_enabled boolean,
  webhook_quiz_deleted_url text,
  webhook_quiz_submission_enabled boolean,
  webhook_quiz_submission_url text,
  webhook_quiz_rating_enabled boolean,
  webhook_quiz_rating_url text
);
ALTER TABLE settings
  ADD COLUMN IF NOT EXISTS ai_provider text,
  ADD COLUMN IF NOT EXISTS openai_model text,
  ADD COLUMN IF NOT EXISTS openai_api_key text,
  ADD COLUMN IF NOT EXISTS review_generated_questions boolean,
  ADD COLUMN IF NOT EXISTS default_difficulty text,
  ADD COLUMN IF NOT EXISTS default_question_count integer,
  ADD COLUMN IF NOT EXISTS webhook_quiz_created_enabled boolean,
  ADD COLUMN IF NOT EXISTS webhook_quiz_created_url text,
  ADD COLUMN IF NOT EXISTS webhook_quiz_updated_enabled boolean,
  ADD COLUMN IF NOT EXISTS webhook_quiz_updated_url text,
  ADD COLUMN IF NOT EXISTS webhook_quiz_deleted_enabled boolean,
  ADD COLUMN IF NOT EXISTS webhook_quiz_deleted_url text,
  ADD COLUMN IF NOT EXISTS webhook_quiz_submission_enabled boolean,
  ADD COLUMN IF NOT EXISTS webhook_quiz_submission_url text,
  ADD COLUMN IF NOT EXISTS webhook_quiz_rating_enabled boolean,
  ADD COLUMN IF NOT EXISTS webhook_quiz_rating_url text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'settings' AND column_name = 'payload'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM settings
      WHERE (payload - ARRAY[
        'aiProvider', 'openaiModel', 'openaiApiKey', 'reviewGeneratedQuestions',
        'defaultDifficulty', 'defaultQuestionCount', 'webhooks'
      ]::text[]) <> '{}'::jsonb
    ) THEN
      RAISE EXCEPTION 'A settings record contains fields without dedicated SQL columns.';
    END IF;
    UPDATE settings
    SET ai_provider = payload->>'aiProvider',
        openai_model = payload->>'openaiModel',
        openai_api_key = payload->>'openaiApiKey',
        review_generated_questions = NULLIF(payload->>'reviewGeneratedQuestions', '')::boolean,
        default_difficulty = payload->>'defaultDifficulty',
        default_question_count = NULLIF(payload->>'defaultQuestionCount', '')::integer,
        webhook_quiz_created_enabled = NULLIF(payload->'webhooks'->'events'->>'quiz_created', '')::boolean,
        webhook_quiz_created_url = COALESCE(
          NULLIF(payload->'webhooks'->'eventUrls'->>'quiz_created', ''),
          CASE WHEN COALESCE(NULLIF(payload->'webhooks'->'events'->>'quiz_created', '')::boolean, false)
            THEN NULLIF(payload->'webhooks'->>'url', '') END
        ),
        webhook_quiz_updated_enabled = NULLIF(payload->'webhooks'->'events'->>'quiz_updated', '')::boolean,
        webhook_quiz_updated_url = COALESCE(
          NULLIF(payload->'webhooks'->'eventUrls'->>'quiz_updated', ''),
          CASE WHEN COALESCE(NULLIF(payload->'webhooks'->'events'->>'quiz_updated', '')::boolean, false)
            THEN NULLIF(payload->'webhooks'->>'url', '') END
        ),
        webhook_quiz_deleted_enabled = NULLIF(payload->'webhooks'->'events'->>'quiz_deleted', '')::boolean,
        webhook_quiz_deleted_url = COALESCE(
          NULLIF(payload->'webhooks'->'eventUrls'->>'quiz_deleted', ''),
          CASE WHEN COALESCE(NULLIF(payload->'webhooks'->'events'->>'quiz_deleted', '')::boolean, false)
            THEN NULLIF(payload->'webhooks'->>'url', '') END
        ),
        webhook_quiz_submission_enabled = NULLIF(payload->'webhooks'->'events'->>'quiz_submission', '')::boolean,
        webhook_quiz_submission_url = COALESCE(
          NULLIF(payload->'webhooks'->'eventUrls'->>'quiz_submission', ''),
          CASE WHEN COALESCE(NULLIF(payload->'webhooks'->'events'->>'quiz_submission', '')::boolean, false)
            THEN NULLIF(payload->'webhooks'->>'url', '') END
        ),
        webhook_quiz_rating_enabled = NULLIF(payload->'webhooks'->'events'->>'quiz_rating', '')::boolean,
        webhook_quiz_rating_url = COALESCE(
          NULLIF(payload->'webhooks'->'eventUrls'->>'quiz_rating', ''),
          CASE WHEN COALESCE(NULLIF(payload->'webhooks'->'events'->>'quiz_rating', '')::boolean, false)
            THEN NULLIF(payload->'webhooks'->>'url', '') END
        );
    ALTER TABLE settings DROP COLUMN payload;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS password_reset_codes (
  username text PRIMARY KEY,
  code_hash text,
  expires_at bigint
);
ALTER TABLE password_reset_codes
  ADD COLUMN IF NOT EXISTS code_hash text,
  ADD COLUMN IF NOT EXISTS expires_at bigint;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'password_reset_codes' AND column_name = 'payload'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM password_reset_codes
      WHERE (payload - ARRAY['codeHash', 'expiresAt']::text[]) <> '{}'::jsonb
    ) THEN
      RAISE EXCEPTION 'A password reset record contains fields without dedicated SQL columns.';
    END IF;
    UPDATE password_reset_codes
    SET code_hash = payload->>'codeHash',
        expires_at = NULLIF(payload->>'expiresAt', '')::bigint;
    ALTER TABLE password_reset_codes DROP COLUMN payload;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS discord_oauth_states (
  state text PRIMARY KEY,
  purpose text,
  user_id text,
  username text,
  include_guild_join boolean,
  expires_at bigint
);
ALTER TABLE discord_oauth_states
  ADD COLUMN IF NOT EXISTS purpose text,
  ADD COLUMN IF NOT EXISTS user_id text,
  ADD COLUMN IF NOT EXISTS username text,
  ADD COLUMN IF NOT EXISTS include_guild_join boolean,
  ADD COLUMN IF NOT EXISTS expires_at bigint;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'discord_oauth_states' AND column_name = 'payload'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM discord_oauth_states
      WHERE (payload - ARRAY[
        'purpose', 'userId', 'username', 'includeGuildJoin', 'expiresAt'
      ]::text[]) <> '{}'::jsonb
    ) THEN
      RAISE EXCEPTION 'A Discord OAuth state contains fields without dedicated SQL columns.';
    END IF;
    UPDATE discord_oauth_states
    SET purpose = payload->>'purpose',
        user_id = payload->>'userId',
        username = payload->>'username',
        include_guild_join = NULLIF(payload->>'includeGuildJoin', '')::boolean,
        expires_at = NULLIF(payload->>'expiresAt', '')::bigint;
    ALTER TABLE discord_oauth_states DROP COLUMN payload;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS data_migrations (
  migration_key text PRIMARY KEY,
  completed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE results ENABLE ROW LEVEL SECURITY;
ALTER TABLE ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_reset_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE discord_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_migrations ENABLE ROW LEVEL SECURITY;
