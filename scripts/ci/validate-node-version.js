"use strict";

// Fails the pipeline unless the build is using the intended Node.js major
// version. Jenkins supplies Node.js 22 through the "nodejs-22" tool; the
// Jenkins host's system Node.js is intentionally a different version.

const expectedMajor = Number(process.env.EXPECTED_NODE_MAJOR || 22);
const actualVersion = process.versions.node;
const actualMajor = Number(actualVersion.split(".")[0]);

if (!Number.isInteger(expectedMajor) || expectedMajor < 1) {
  console.error(
    `EXPECTED_NODE_MAJOR must be a positive integer, received "${process.env.EXPECTED_NODE_MAJOR}".`
  );
  process.exit(1);
}

console.log(`Node.js executable: ${process.execPath}`);
console.log(`Node.js version:    v${actualVersion}`);

if (actualMajor !== expectedMajor) {
  console.error(
    `Expected Node.js ${expectedMajor}.x but found v${actualVersion}. ` +
      "Select the Jenkins NodeJS tool 'nodejs-22' (Manage Jenkins -> Tools -> NodeJS) " +
      "or install Node.js 22 before running this pipeline."
  );
  process.exit(1);
}

console.log(`Node.js ${expectedMajor}.x environment validated.`);
