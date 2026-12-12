// The ERP's API on Vercel: one Vercel Function serving every path (vercel.json
// rewrites them all here). It is the same compiled Express app that
// `node dist/apps/api/src/index.js` serves on Render, built by the same
// scripts/build.cjs, only without a listener: Vercel accepts the connections.
module.exports = require('../dist/apps/api/src/app.js').default
