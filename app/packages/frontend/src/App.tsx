//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { EmptyStatePreview } from './EmptyStatePreview';
import { GridSpike } from './spike/GridSpike';

// Replace this starting view with your app. See README.md for welcome cleanup.
function App() {
  // SPIKE S3 (throwaway) route without a router dependency.
  if (window.location.pathname === '/spike/grid') return <GridSpike />;
  return <EmptyStatePreview />;
}

export default App;
