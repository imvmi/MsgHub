export class ApiError extends Error {
  constructor(
    message: string,
    public status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 503 = 400,
  ) {
    super(message);
  }
}

export class DeliveryError extends Error {
  constructor(
    message: string,
    public retryable = false,
    public retryAfter = 30,
  ) {
    super(message);
  }
}
