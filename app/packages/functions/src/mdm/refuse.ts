import { UserThrownError } from '@microsoft/fabric-user-data-functions';

/** A caller error (forbidden, invalid request). Fabric masks every other error as a generic InternalError. */
export function refuse(message: string): UserThrownError {
  return new UserThrownError(message);
}
