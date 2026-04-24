const appRoot = require('app-root-path');
const rootDir = appRoot.toString().replaceAll("\\", "/");
const fs = require('fs')

const catanaconfig =
`module.exports = {  
        ContractsDir: "./contracts",
        ProxyPath: "",
        LogicPath: "",
        CoreLogicPath: "",
        DeployedProxyAddr: "",
        DeployedLogicAddr: "",
        stateVarsBlacklist: ["__gap", "_gap"],
        compilerVersion: ["^0.8.0"],
        jsonRpcUrl:"https://mainnet.infura.io/v3/",
        model:"gpt-4o-mini",
}`;

if (!fs.existsSync(rootDir + "/catana-config.js")) {
    fs.writeFileSync(rootDir + "/catana-config.js", catanaconfig)
}