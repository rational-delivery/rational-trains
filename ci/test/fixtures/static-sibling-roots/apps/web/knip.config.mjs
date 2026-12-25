export default {
  workspaces: {
    '.': { entry: ['src/index.js'], project: ['src/**/*.js'] },
    '../../packages/domain': { entry: ['src/index.js'], project: ['src/**/*.js'] },
  },
  include: ['files', 'exports', 'types', 'dependencies', 'unlisted', 'binaries'],
};
