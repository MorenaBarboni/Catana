#!/usr/bin/env node
const chalk = require('chalk')
const yargs = require('yargs')
//Entry point
const cr = require('./src/captureReplay.js');
//For testing purposes
const uscDiff = require('./src/core/uscAnalysis/uscDiff.js');
const uscCFG = require('./src/core/uscAnalysis/uscCFG.js');

yargs
  .usage('$0 <cmd> [args]')
  .command('reset', 'Reset Catana testing environment to a clean state', () => {
    cr.resetTestEnv()
  })
  .command('capture <nTx> [startBlock]', 'Extracts nTx executed on the proxy and saves them to catana/transactions.json', (yargs) => {
    yargs
      .positional('nTx', {
        type: 'Number',
        describe: 'the number of transactions to be extracted',
        example: '40'
      })
      .positional('startBlock', {
        type: 'Number',
        describe: 'the startBlock (optional)',
        example: '1'
      })
  }, (argv) => {
    cr.capture(argv.nTx, argv.startBlock)
  })
  .command(
    'replay <strategy> [nTx] [poolSize]',
    'Replay transactions on the USC using a static strategy or a specific transaction hash',
    (yargs) => {
      yargs
        .positional('strategy', {
          type: 'string',
          describe: 'Transaction replay strategy: one of "all", "last", "random", "unique", "frequency", or a transaction hash (starting with 0x)',
          example: ['all', 'random', '0xabc123...']
        })
        .positional('nTx', {
          alias: 'n',
          type: 'number',
          describe: 'Number of transactions to select and replay (used with strategies like "random", "last", etc.)'
        })
        .positional('poolSize', {
          alias: 'n',
          type: 'number',
          describe: 'Size of the transactions pool from which the LLM can choose (optional)'
        })
    },
    (argv) => { cr.replay(argv.strategy, argv.nTx, argv.poolSize); }
  )
  .help()
  .alias('h', 'help')
  .demandCommand(1, 'You must specify a command.')
  .strict()
  .fail((msg, err, yargs) => {
    if (msg) console.error(chalk.red(msg));
    if (err) console.error(err);
    yargs.showHelp();
    process.exit(1);
  })
  .argv;