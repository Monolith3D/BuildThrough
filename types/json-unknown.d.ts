// Parsed JSON is unknown until something checks it.
//
// The DOM and ES libraries type JSON.parse and Response.json() as `any`, which
// lets a loaded document flow into typed code with no check at all. These
// overloads come before the library's, so a load boundary gets `unknown` and has
// to pass a validator (a type guard) before the value can be used as a document.
// A JSON round-trip clone of a value that is already typed goes through
// core/util.ts `clone`, which keeps the type it was given.

interface JSON {
  parse(text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown): unknown;
}

interface Body {
  json(): Promise<unknown>;
}
