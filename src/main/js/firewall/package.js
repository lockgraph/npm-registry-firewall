// npm counts the entire @scope/name. An encoded slash costs two extra bytes on the wire.
export const maxPackageLength = 214
export const encodedPackageLength = maxPackageLength + 2
export const fitsName = name => typeof name === 'string' && (name.length <= maxPackageLength ||
  name.length <= encodedPackageLength && name[0] === '@' && /%2f/i.test(name))

export const isPackage = name => typeof name === 'string' && name.length <= maxPackageLength &&
  /^(?:@[a-z0-9._-]+\/)?[a-z0-9-][a-z0-9._-]*$/.test(name)
