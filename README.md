# Quiz Creator Backend

A minimal, high-performance Node.js and Express backend for creating, editing, and sharing quizzes. Designed for simplicity, privacy, and ease of deployment.

## ✨ Features

* **Zero-API Dependency:** Generate starter quizzes locally without needing third-party AI API keys.
* **PDF to Quiz:** Built-in support for generating draft quizzes from study guide PDFs.
* **Social Ready:** Built-in support for Open Graph tags, making your quizzes look great when shared on Discord, Twitter, or Slack.
* **Deployment Friendly:** Native support for HTTPS and custom base URL configuration.

---

## 🚀 Getting Started

### Prerequisites

* [Node.js](https://nodejs.org/) (v22+)
* `npm`

### Installation

1. Clone the repository:
```bash
git clone https://github.com/PrestonCurtis1/quiz-maker-backend.git
cd quiz-maker-backend

```


2. Install dependencies:
```bash
npm install

```

3. Set `DATABASE_URL` to a PostgreSQL connection string with SSL enabled. The server creates its tables on startup.

4. Start the server:
```bash
npm start

```


*The server will run on `http://0.0.0.0:80` by default.*

---

## ⚙️ Configuration

### Environment Variables

You can customize the server behavior using the following environment variables:

| Variable | Description |
| --- | --- |
| `DATABASE_URL` | Supabase PostgreSQL connection string with SSL enabled. Required. |
| `PORT` | HTTP port supplied by Railway. |
| `JWT_SECRET` | Private signing secret for login tokens; set a strong, stable value. |
| `UPDATE_SECRET` | Private secret for the update webhook endpoint. |
| `OLLAMA_HOST` | URL of the Ollama server used for local AI features (default: `http://127.0.0.1:11434`). |
| `SSL_KEY_PATH` | Path to your SSL private key file. |
| `SSL_CERT_PATH` | Path to your SSL certificate file. |
| `HTTPS_PORT` | Port for HTTPS (default: 443). |
| `HTTP_PORT` | Port for HTTP (default: 80). |
| `PUBLIC_BASE_URL` | Your domain (e.g., `https://myquiz.com`) for correct social preview links. |
| `ENABLE_HTTP_REDIRECT` | Set to `false` to disable automatic HTTP to HTTPS redirect. |
| `DISCORD_BOT_TOKEN` | Optional Discord bot token used by `discord.js` to DM forgot-password reset codes directly. |
| `DISCORD_CLIENT_ID` | Discord OAuth2 application client ID for verified account linking. |
| `DISCORD_CLIENT_SECRET` | Discord OAuth2 application client secret for code exchange. |
| `DISCORD_OAUTH_REDIRECT_URI` | Optional explicit OAuth callback URL (defaults to `<PUBLIC_BASE_URL>/api/auth/discord/callback`). |
| `DISCORD_SERVER_ID` | Optional Discord server (guild) ID to auto-join users during OAuth link using `guilds.join`. |

### Railway and PostgreSQL deployment

The Express app serves both the frontend in `public/` and its API, so Railway can run them together as one Node service. PostgreSQL stores the app data in separate tables corresponding to the former JSON files: `quizzes`, `users`, `results`, `ratings`, `roles`, `settings`, `password_reset_codes`, and `discord_oauth_states`. The `quizzes` table exposes `title`, `description`, `difficulty`, and `tags` as columns. Questions are stored individually in `questions`; `quizzes.questions` contains their comma-separated IDs. The server rebuilds the original question array when loading quizzes. The `users` table has dedicated `password`, `discord_id`, and `avatar` columns; avatars are stored as `data:image/...;base64,...` values. Every table uses named SQL columns rather than a generic `payload` column; variable lists and values use explicitly named array or JSON columns.

New signups receive the `OG member` role until it reaches 100 members; the limit is enforced in the database transaction.

1. Create a PostgreSQL database, such as Railway Postgres or Supabase PostgreSQL.
2. Set `DATABASE_URL` to its PostgreSQL connection string with SSL enabled. Use the provider's public connection URL for local imports, or run the importer from an environment that can reach the private database URL.
3. If you have existing data, copy its `data/` JSON files and `public/uploads/` avatars into a local checkout, then import them once before deploying:
   ```bash
   npm run migrate:data
   ```
   Run this with `DATABASE_URL` set. The importer converts legacy avatar files to data URLs and stores them in SQL. These folders are git-ignored, so a clean clone does not contain existing user data. The importer refuses to overwrite a database that already contains app data. Skip this step for a new, empty app.
4. Deploy the repository to Railway with `npm start`. Set `DATABASE_URL` and `PUBLIC_BASE_URL` in the Railway service variables. Set `JWT_SECRET` and `UPDATE_SECRET` to private random values.

The server creates the SQL tables on startup. Avatar uploads are held in memory temporarily, encoded as data URLs, and stored with their user records in PostgreSQL. The AI grading and generation features still require a reachable Ollama server, configured with `OLLAMA_HOST`; Railway's local filesystem does not include an Ollama model.

If you are switching from the current host to Railway, disable or update [the existing deployment workflow](./.github/workflows/deploy.yml), which still calls the old host's update webhook.

### HTTPS Setup

To run with SSL/TLS, define the paths to your certificate files before starting the server:

```bash
set SSL_KEY_PATH=C:\path\to\key.pem
set SSL_CERT_PATH=C:\path\to\cert.pem
npm start

```

---

## 🔗 Sharing Quizzes

Share your quizzes directly via URL:
`https://your-domain.com/share/<quizId>`

This route automatically handles Open Graph metadata to ensure your quizzes look professional when embedded in chat apps, then redirects users to the `take.html` interface.

---

## 🛡️ Security Best Practices

* **Keep Secrets Private:** Never commit your `.pem` files or any `.env` files containing sensitive data to version control. Ensure they are listed in your `.gitignore`.
* **Sanitization:** Always sanitize user-provided inputs if you expand the quiz generation logic to prevent injection vulnerabilities.
* **Don't send**: don't send your feet pics with to random ppl
