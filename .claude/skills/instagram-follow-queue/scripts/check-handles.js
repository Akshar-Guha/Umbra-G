#!/usr/bin/env node
// Checks Instagram usernames and profile links. Reads text on standard input, prints JSON.
const { readFileSync } = require('node:fs');
const { parse } = require('../page/handles.js');

console.log(JSON.stringify(parse(readFileSync(0, 'utf8')), null, 2));
