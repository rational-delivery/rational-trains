// The walk's own settings (#2922), put in place before a module reads one: the journal of this machine in the test's own HOME,
// and the release files of a repository whose root is the system.
Object.assign(process.env, {
  RT_QUALITY_OFF: '', RT_GCP_PROJECT: 'none', RT_BOARD_NUMBER: 'none', RT_OWNERS: 'ada', RT_TEST_SOURCE: 'cloud', RT_CAR_REVIEWERS: 'sonnet',
  RT_VERSION_LINE: 'none', RT_VERSION_FILE: 'VERSION', RT_VERSION_MANIFEST: '.claude-plugin/plugin.json', RT_NOTES_CHANGELOG: 'CHANGELOG.md',
  RT_NOTES_CLIENT: 'none', RT_NOTES_GENERATE: 'none', RT_PRODUCTION_URL: 'https://app.example/ page', RT_PREVIEW_PROJECT: 'ports-app',
});
delete process.env.RT_NOTES_GENERATED;
