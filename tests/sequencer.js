const Sequencer = require('@jest/test-sequencer').default;

class SecretsFirstSequencer extends Sequencer {
  sort(tests) {
    const copy = Array.from(tests);
    return copy.sort((a, b) => {
      const ar = a.path.includes('secrets') ? 0 : 1;
      const br = b.path.includes('secrets') ? 0 : 1;
      return ar - br || a.path.localeCompare(b.path);
    });
  }
}

module.exports = SecretsFirstSequencer;
