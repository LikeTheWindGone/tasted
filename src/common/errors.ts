export class UserCancelledError extends Error {
  constructor(message = 'Operation cancelled') {
    super(message);
    this.name = 'UserCancelledError';
  }
}

export function isUserCancelled(error: unknown): boolean {
  return error instanceof UserCancelledError;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  return String(error);
}
