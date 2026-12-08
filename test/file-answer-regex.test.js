const test = require('node:test');
const assert = require('node:assert/strict');
const {
  fileMatchesAnyRegex,
  validateFileAnswerRegexes
} = require('../file-answer-regex');

test('file answer regexes match when any pattern matches file contents', async () => {
  assert.equal(await fileMatchesAnyRegex(['^title:', '^[0-9]+$'], 'title: sample'), true);
  assert.equal(await fileMatchesAnyRegex(['^title:', '^[0-9]+$'], 'no match'), false);
});

test('file answer regex validation rejects missing and invalid patterns', () => {
  assert.match(validateFileAnswerRegexes([]), /at least one/i);
  assert.match(validateFileAnswerRegexes('['), /invalid/i);
  assert.equal(validateFileAnswerRegexes(['^title:', '^[0-9]+$']), null);
});

test('file answer regex matching times out on excessive backtracking', async () => {
  const contents = 'a'.repeat(20000) + '!';
  await assert.rejects(fileMatchesAnyRegex(['^(a+)+$'], contents), /timed out/i);
});
