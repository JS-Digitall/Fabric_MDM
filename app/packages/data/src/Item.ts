//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import {
  boolean,
  date,
  entity,
  role,
  text,
  uuid,
} from '@microsoft/rayfin-core';

/**
 * The template's starter entity. The app does not use it: master data lives in the MDM database behind the Functions.
 *
 * It stays because `rayfin up` skips the database step for an app without entities, so an environment that already
 * has this one would keep serving it with its old permissions. Nobody may write: `read` only, and only the caller's own rows.
 */
@entity()
@role('authenticated', 'read', {
  policy: (claims, item) => claims.sub.eq(item.owner_id),
})
export class Item {
  @uuid() id!: string;
  @text({ min: 1, max: 200 }) title!: string;
  @text({ optional: true, max: 2000 }) notes?: string;
  @boolean({ default: false }) done!: boolean;
  @date() createdAt!: Date;
  @text({ max: 200 }) owner_id!: string;
}
