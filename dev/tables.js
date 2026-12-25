'use strict';
// The tables from the README.
const int = { type: 'int', mandatory: true };
const TABLES = {
  PushSubscriptions: {
    endpoint_hash: { unique: true, max: 64, mandatory: true }, endpoint: { max: 10000, mandatory: true },
    p256dh: { max: 100, mandatory: true }, auth: { max: 40, mandatory: true }, created_ms: int,
  },
  PushMessages: {
    message_id: { unique: true, max: 32, mandatory: true }, title: { max: 100, mandatory: true }, body: { max: 255, mandatory: true },
    url: { max: 255, mandatory: true }, created_ms: int, finished_ms: int,
  },
  PushDeliveries: {
    delivery_key: { unique: true, max: 100, mandatory: true }, message_id: { max: 32, mandatory: true },
    claim_token: { max: 36, mandatory: true }, outcome: { max: 10, mandatory: true }, updated_ms: int,
  },
};
module.exports = { TABLES };
