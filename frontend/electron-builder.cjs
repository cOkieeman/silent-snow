// npm stores the hotfix as SemVer build metadata. electron-builder strips
// that metadata while normalizing the package, so supply the client version.
const config = require('./electron-builder.json');
const { version } = require('./package.json');
const revision = version.match(/\+(\d+)$/);
if (revision) {
  const clientVersion = version.replace('+', '.');
  config.extraMetadata = { ...config.extraMetadata, version: clientVersion };
  config.buildNumber = revision[1];
  config.buildVersion = clientVersion;
}
module.exports = config;
