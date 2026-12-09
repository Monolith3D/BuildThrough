export class NamedError extends Error {
  constructor(message = '') {
    super(message);
    this.name = new.target.name;
  }
}

export class InputError extends NamedError {}
export class OperationError extends NamedError {}
export class StaleRevError extends OperationError {}
export class WrongTypeError extends NamedError {}
export class NotAnObjectError extends NamedError {}

export class MissingKeyError extends NamedError {
  readonly key: unknown;
  constructor(key: unknown) {
    super(`missing key ${typeof key === 'string' ? JSON.stringify(key) : String(key)}`);
    this.key = key;
  }
}

export class FileSystemError extends NamedError {
  readonly errno: number | null;
  readonly code: string;
  constructor(message: string, errno: number | null = null, code = '') {
    super(message);
    this.errno = errno;
    this.code = code;
  }
}
export class FileNotFoundError extends FileSystemError {}
export class FileExistsError extends FileSystemError {}
export class PermissionError extends FileSystemError {}
export class IsAFolderError extends FileSystemError {}
export class NotAFolderError extends FileSystemError {}

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
