import type { Plugin } from 'vite';

export function binanceRelayDev(relay: (request: Request, fetchFn?: (url: string, init: { signal: AbortSignal }) => Promise<Response>) => Promise<Response>): Plugin;
