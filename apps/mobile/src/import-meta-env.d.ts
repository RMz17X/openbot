// The mobile project reads `@openbot/team-client` through its barrel, so TypeScript checks the
// direct host code of that package. That code reads the build-time settings through
// `import.meta.env`, and the shape of those settings is declared in the team client package.
// The mobile project does not include the package folder, so it points at the declaration here.
/// <reference path="../../../packages/team-client/src/import-meta-env.d.ts" />
