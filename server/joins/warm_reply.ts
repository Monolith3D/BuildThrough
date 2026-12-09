import type net from 'node:net';

export function finalReply(connection: net.Socket, message: unknown): Promise<void> {
  return new Promise<void>(resolve => {
    if (connection.destroyed) { resolve(); return; }
    connection.once('close', () => resolve());
    connection.once('error', () => resolve());
    connection.end(JSON.stringify(message) + '\n', () => resolve());
  });
}
