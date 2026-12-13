import {httpError, NOT_FOUND} from '../http/index.js'

export const notFound = (ctx, req, res, next) => {
  next(httpError(NOT_FOUND))
}
