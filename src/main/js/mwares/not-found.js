import {httpError, NOT_FOUND} from '../http/index.js'

export const notFound = (req, res, next) => {
  next(httpError(NOT_FOUND))
}
