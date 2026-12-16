//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import '@testing-library/jest-dom';
import { configure } from '@testing-library/react';
import { expect } from 'vitest';
import * as axeMatchers from 'vitest-axe/matchers';

expect.extend(axeMatchers);

// The default 1 s for findBy/waitFor is too tight on shared CI runners (a full app render took 1021 ms).
configure({ asyncUtilTimeout: 5000 });

// vitest-axe ships its typings for the old `Vi` namespace; register them on vitest's own.
declare module 'vitest' {
  interface Assertion {
    toHaveNoViolations(): void;
  }
}

// jsdom has no matchMedia; components that follow the system theme need one.
// `(min-width: Npx)` is answered from window.innerWidth so layout tests can pick a width;
// dispatching a window 'resize' notifies 'change' listeners.
if (!window.matchMedia) {
  window.matchMedia = (query: string) => ({
    get matches() { return /min-width:\s*(\d+)px/.test(query) && window.innerWidth >= Number(/min-width:\s*(\d+)px/.exec(query)![1]); },
    media: query, onchange: null,
    addEventListener: (_: string, l: EventListener) => window.addEventListener('resize', l),
    removeEventListener: (_: string, l: EventListener) => window.removeEventListener('resize', l),
    addListener: () => {}, removeListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList;
}

// jsdom logs "not implemented" for scrollTo. Newer browsers return a Promise from it; mirror that so an
// effect that returns scrollTo's result fails here too.
window.scrollTo = (() => Promise.resolve()) as unknown as typeof window.scrollTo;
