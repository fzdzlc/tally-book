'use strict';

var errors = require('./手机共用错误.js');

var MAX_BODY_BYTES = 5 * 1024 * 1024;

function createHttpError(status, code, message) {
  var error = errors.makeServiceError(code, message);
  error.status = status;
  return error;
}

function responseJson(response, status, payload) {
  var body = JSON.stringify(payload == null ? {} : payload);
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Length', Buffer.byteLength(body));
  response.end(body);
}

function responseEmpty(response, status) {
  response.statusCode = status;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.end();
}

function readJsonBody(request) {
  return new Promise(function (resolve, reject) {
    var chunks = [];
    var size = 0;
    var settled = false;

    function fail(error) {
      if (settled) return;
      settled = true;
      reject(error);
    }

    request.on('data', function (chunk) {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        fail(createHttpError(413, 'BODY_TOO_LARGE', '请求内容不能超过 5 MB'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', function () {
      if (settled) return;
      settled = true;
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        var parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('JSON 对象格式不正确');
        }
        resolve(parsed);
      } catch (error) {
        reject(createHttpError(400, 'BODY_INVALID', error.message || '请求内容不是有效 JSON'));
      }
    });
    request.on('error', fail);
  });
}

function requireJsonContentType(request) {
  var type = String(request.headers['content-type'] || '').toLowerCase();
  if (type.indexOf('application/json') !== 0) {
    throw createHttpError(415, 'CONTENT_TYPE_REQUIRED', '请求必须是 application/json');
  }
}

function handleError(response, error) {
  if (response.headersSent) {
    response.end();
    return;
  }
  var statusByCode = {
    PATCH_INVALID: 400,
    BOOK_INVALID: 400,
    BOOK_MISSING: 404,
    BOOK_STALE: 409,
    CLIENT_OUTDATED: 409,
    ACCOUNT_IN_USE: 409,
    LAST_ACCOUNT: 409,
    ACCOUNT_MISSING: 400,
    CLEAR_REVISION_REQUIRED: 400,
    BOOK_CORRUPT: 500,
    MIGRATION_BACKUP_FAILED: 503,
    MIGRATION_WRITE_FAILED: 503,
    UNAUTHORIZED: 401,
    PAIR_CODE_INVALID: 401,
    BODY_TOO_LARGE: 413,
    CONTENT_TYPE_REQUIRED: 415
  };
  var code = error && error.code ? error.code : 'INTERNAL';
  var status = error && error.status ? error.status : (statusByCode[code] || 500);
  var known = !!(error && (error.status || statusByCode[code]));
  var payload = {
    error: code,
    message: known && error.message ? error.message : '服务异常'
  };
  if (code === 'BOOK_STALE') {
    payload.revision = error.revision;
    payload.book = error.book;
    payload.deletedEntries = error.deletedEntries || [];
    payload.deletedPlans = error.deletedPlans || [];
    payload.deletedAccounts = error.deletedAccounts || [];
  }
  if (code === 'CLIENT_OUTDATED') {
    payload.bookVersion = error.bookVersion;
    payload.capabilities = error.capabilities;
    payload.readOnly = true;
  }
  responseJson(response, status, payload);
}

module.exports = {
  MAX_BODY_BYTES: MAX_BODY_BYTES,
  createHttpError: createHttpError,
  responseJson: responseJson,
  responseEmpty: responseEmpty,
  readJsonBody: readJsonBody,
  requireJsonContentType: requireJsonContentType,
  handleError: handleError
};
