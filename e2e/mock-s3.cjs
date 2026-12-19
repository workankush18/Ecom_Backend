// Used only by the isolated browser-test backend; no real S3 operations occur.
const Module = require('node:module');
const { Readable } = require('node:stream');
const originalLoad = Module._load;
const objects = new Map();
let sdk;
Module._load = function(request, parent, isMain) {
  const result = originalLoad.apply(this, arguments);
  if (request !== '@aws-sdk/client-s3') return result;
  if (!sdk) sdk = { ...result, S3Client: class { async send(command) {
    if (command instanceof result.PutObjectCommand) { objects.set(command.input.Key, command.input.Body); return {}; }
    if (command instanceof result.DeleteObjectCommand) { objects.delete(command.input.Key); return {}; }
    if (command instanceof result.GetObjectCommand && objects.has(command.input.Key)) return { Body: Readable.from(objects.get(command.input.Key)) };
    throw new Error('Unexpected test S3 request');
  } } };
  return sdk;
};
