'use strict';

function senderAllowed(event, isAllowedSender) {
  return typeof isAllowedSender === 'function' &&
    event !== undefined &&
    isAllowedSender(event) === true;
}

function requireSender(event, isAllowedSender, message) {
  if (!senderAllowed(event, isAllowedSender)) {
    var error = new Error(message);
    error.code = 'FORBIDDEN';
    throw error;
  }
}

function errorEnvelope(error) {
  var payload = {
    ok: false,
    code: error && error.code ? error.code : 'INTERNAL',
    message: error && error.message ? error.message : '账本操作失败'
  };
  if (error && error.raw !== undefined) payload.raw = error.raw;
  if (error && error.revision !== undefined) payload.revision = error.revision;
  if (error && error.book !== undefined) payload.book = error.book;
  if (error && error.deletedEntries !== undefined) payload.deletedEntries = error.deletedEntries;
  if (error && error.deletedPlans !== undefined) payload.deletedPlans = error.deletedPlans;
  if (error && error.deletedAccounts !== undefined) payload.deletedAccounts = error.deletedAccounts;
  if (error && error.retryable !== undefined) payload.retryable = !!error.retryable;
  return payload;
}

module.exports = {
  senderAllowed: senderAllowed,
  requireSender: requireSender,
  errorEnvelope: errorEnvelope
};
