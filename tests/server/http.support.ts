// The Builder app served in-process for route tests: it binds an ephemeral
// loopback port for the length of one test and never touches 8785 or 8790.
import http from 'node:http';
import path from 'node:path';
import { resolvePath } from '../../server/files.ts';
import * as app from '../../server/studio_app.ts';

type Dict = Record<string, unknown>;

export interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  json: Dict;
}

export interface Served {
  port: number;
  request(method: string, target: string, options?: { body?: unknown; raw?: Buffer | string; headers?: Record<string, string> }): Promise<Reply>;
  close(): Promise<void>;
}

const SAVED_KEYS = ['studioDir', 'dataRoot', 'authDir', 'lookDir', 'builderCopyDir', 'formDir', 'settingsDir', 'sequenceDir', 'readonly', 'shared'] as const;

/** Point the app's document folders at `root`. */
export function pointAppAt(folder: string): void {
  const root = resolvePath(folder);
  Object.assign(app.appState, {
    studioDir: root,
    dataRoot: root,
    authDir: path.join(root, 'variants', '_authored'),
    lookDir: path.join(root, 'variants', '_look'),
    builderCopyDir: path.join(root, 'variants', '_builder_copy'),
    formDir: path.join(root, 'variants', '_forms'),
    settingsDir: path.join(root, 'variants', '_settings'),
    sequenceDir: path.join(root, 'variants', '_sequence'),
  });
}

/** Serve the app until close(). Options change the mode and the data root for this test only. */
export async function serveApp(options: { root?: string; readonly?: boolean; shared?: string[] } = {}): Promise<Served> {
  const saved = Object.fromEntries(SAVED_KEYS.map(key => [key, app.appState[key]]));
  const mode = { readonly: app.appState.readonly, shared: app.appState.shared };
  app.configureServerMode({ readonly: options.readonly ?? false, shared: options.shared ?? null });
  if (options.root !== undefined) pointAppAt(options.root);
  const server = http.createServer((request, response) => void app.handle(request, response));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    request(method, target, requestOptions = {}) {
      const raw = requestOptions.raw !== undefined ? Buffer.from(requestOptions.raw)
        : requestOptions.body !== undefined ? Buffer.from(JSON.stringify(requestOptions.body)) : null;
      const headers: Record<string, string> = { ...(requestOptions.headers ?? {}) };
      if (raw !== null && !Object.keys(headers).some(key => key.toLowerCase() === 'content-length')) headers['Content-Length'] = String(raw.length);
      if (raw !== null && requestOptions.body !== undefined && !Object.keys(headers).some(key => key.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
      return new Promise((resolve, reject) => {
        const request = http.request({ host: '127.0.0.1', port, method, path: target, headers, agent: false }, response => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => {
            const body = Buffer.concat(chunks);
            let json: Dict = {};
            try {
              json = JSON.parse(body.toString('utf8')) as Dict;
            } catch {
              // Not JSON: static files and error pages.
            }
            resolve({ status: response.statusCode ?? 0, headers: response.headers, body, json });
          });
        });
        request.on('error', reject);
        if (raw !== null) request.write(raw);
        request.end();
      });
    },
    async close() {
      await new Promise(resolve => server.close(resolve));
      Object.assign(app.appState, saved);
      app.configureServerMode(mode);
    },
  };
}
