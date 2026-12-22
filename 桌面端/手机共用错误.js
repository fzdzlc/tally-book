'use strict';

function makeServiceError(code, message, data) {
  var error = new Error(message || code);
  error.code = code;
  if (data && typeof data === 'object') {
    Object.keys(data).forEach(function (key) { error[key] = data[key]; });
  }
  return error;
}

module.exports = {
  makeServiceError: makeServiceError
};
