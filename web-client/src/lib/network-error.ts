// fetch rejects with a TypeError only when no response came back at all: the device is offline,
// or the server can't be reached. An HTTP error status is a response, so it isn't one.
export function isNetworkError(error: unknown) {
  return error instanceof TypeError
}
