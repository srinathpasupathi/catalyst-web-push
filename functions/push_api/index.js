'use strict';
const { createHandler } = require('./api');
const { openStore } = require('./store');

module.exports = createHandler({ openStore });
