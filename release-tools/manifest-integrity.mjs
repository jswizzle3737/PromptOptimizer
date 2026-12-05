// Validation only. Does not sign, publish, or contact external services.
export function assertIdenticalManifest(source, packaged) {
  if (!Buffer.isBuffer(source) || !Buffer.isBuffer(packaged) ||
      source.length === 0 || !source.equals(packaged)) {
    throw new Error('packaged manifest.json bytes do not match the source manifest');
  }
}
