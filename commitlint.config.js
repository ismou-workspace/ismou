export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // Conventional Commits are required for human history and changelog generation.
    // Commit messages do not decide artifact versions: the release planner does
    // (tools/release/bump.mjs), explicitly, reviewed in the source change.
    'type-enum': [
      2,
      'always',
      [
        'feat',
        'fix',
        'docs',
        'style',
        'refactor',
        'perf',
        'test',
        'build',
        'ci',
        'chore',
        'revert',
      ],
    ],
  },
};
