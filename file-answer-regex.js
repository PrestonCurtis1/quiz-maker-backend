const path = require('path');
const { Worker } = require('worker_threads');

const MAX_FILE_ANSWER_REGEX_LENGTH = 500;
const FILE_ANSWER_REGEX_TIMEOUT_MS = 500;

function getFileAnswerRegexPatterns(answer) {
  return (Array.isArray(answer) ? answer : [answer])
    .map(pattern => String(pattern == null ? '' : pattern).trim())
    .filter(Boolean);
}

function validateFileAnswerRegexes(answer) {
  const patterns = getFileAnswerRegexPatterns(answer);
  if (patterns.length === 0) return 'Add at least one file answer regex.';

  for (const pattern of patterns) {
    if (pattern.length > MAX_FILE_ANSWER_REGEX_LENGTH) {
      return `File answer regexes must be ${MAX_FILE_ANSWER_REGEX_LENGTH} characters or fewer.`;
    }
    try {
      new RegExp(pattern);
    } catch (error) {
      return `Invalid file answer regex: ${error.message}`;
    }
  }

  return null;
}

function fileMatchesAnyRegex(patterns, contents) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'file-answer-regex-worker.js'), {
      workerData: { patterns, contents }
    });
    let settled = false;

    function finish(callback, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      callback(value);
      worker.terminate().catch(error => {
        console.error('[File answer regex] Worker termination failed:', error.message || error);
      });
    }

    const timeout = setTimeout(() => {
      finish(reject, new Error('File answer regex matching timed out.'));
    }, FILE_ANSWER_REGEX_TIMEOUT_MS);

    worker.once('message', result => {
      if (result && result.error) {
        finish(reject, new Error(result.error));
      } else {
        finish(resolve, !!(result && result.matches));
      }
    });
    worker.once('error', error => finish(reject, error));
    worker.once('exit', code => {
      if (!settled) finish(reject, new Error(`File answer regex worker exited with code ${code} before returning a result.`));
    });
  });
}

module.exports = {
  fileMatchesAnyRegex,
  getFileAnswerRegexPatterns,
  validateFileAnswerRegexes
};
