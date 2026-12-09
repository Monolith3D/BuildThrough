export function stubPageAddress(search: string, pathname: string): void {
  (globalThis as unknown as {location: {search: string; pathname: string}}).location = {search, pathname};
}
