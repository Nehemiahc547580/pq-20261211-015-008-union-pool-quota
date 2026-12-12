export class Decision extends Error {
  constructor(code, message, status = 409, details = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function must(result, code, message, status, details) {
  if (!result) throw new Decision(code, message, status, details);
}
