const { spawnSync } = require("child_process");
const path = require("path");

//Catana modules
const config = require('../utils/config');

/**
 * @fileoverview - core/testingInterface
 *
 * This module provides a simple bridge between Catana and Hardhat’s CLI.
 * It spawns child processes to:
 *  - Compile contracts with the configured Hardhat environment.
 *  - Run replay tests on a forked network, passing transaction data through env vars.
 */

/**
* Spawns a new Hardhat compilation process
* @param {String} [hardhatConfigPath=null] - the path to the hardhat configuration file to be used (specifies the artifacts directory path)
* @returns the compilation process status
*/
function spawnCompile() {
  const args = ["hardhat", "compile", "--config", config.staticConf.testEnvHHConfig];

  const options = {
    stdio: "inherit",
    shell: true,
    cwd: config.staticConf.catanaInstallPath,
  };

  const command = process.platform === "win32" ? "npx.cmd" : "npx";
  const compileChild = spawnSync(command, args, options);

  return compileChild.status;
}



/**
 * Spawns a new test process with Hardhat on the forked network
 * @param {Object} txData - the data of the transaction to be replayed
 */
function spawnTest(txData) {
  const args = ["hardhat", "test", "--config", config.staticConf.testEnvHHConfig];

  // Modify PATH to include Catana's local node_modules/.bin
  const binPath = path.join(config.staticConf.catanaInstallPath, "node_modules", ".bin");
  const env = {
    ...process.env,
    PATH: `${binPath}${path.delimiter}${process.env.PATH}`,
    TRANSACTION: JSON.stringify(txData), // custom variable
  };

  const options = {
    stdio: "inherit",
    shell: true,
    cwd: config.staticConf.catanaInstallPath,
    env,
  };

  const command = process.platform === "win32" ? "npx.cmd" : "npx";
  const testChild = spawnSync(command, args, options);

  return testChild.status;
}


module.exports = {
  spawnCompile: spawnCompile,
  spawnTest: spawnTest
};
