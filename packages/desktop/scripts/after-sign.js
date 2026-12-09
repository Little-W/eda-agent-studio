const path = require("node:path");

const { smokePackagedDesktopApp } = require("../e2e/packaged-app-smoke.js");

exports.default = async function afterSign(context) {
  if (process.env.PASEO_DESKTOP_SMOKE !== "1") {
    return;
  }

  if (context.electronPlatformName !== "darwin") {
    return;
  }

  const executableName = context.packager.executableName || context.packager.config.executableName;
  const appBundleName = context.packager.appInfo.productFilename;
  process.env.PASEO_DESKTOP_EXECUTABLE_NAME = executableName;
  process.env.PASEO_DESKTOP_APP_BUNDLE_NAME = appBundleName;

  await smokePackagedDesktopApp({
    appPath: path.join(context.appOutDir, `${appBundleName}.app`),
  });
};
