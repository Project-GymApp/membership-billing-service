const Sequencer = require('@jest/test-sequencer').default;

/**
 * Runs tests/secrets first.
 *
 * The secrets suite proves that no password, capability, refresh token or
 * address escapes on any path (FR-004, SC-003-SC-006). If a suite is ever
 * allowed to fail while work continues, it must not be that one - so it is
 * reported first, where it cannot be lost in the scroll.
 */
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
