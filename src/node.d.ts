// Just the piece of Node's API the worker uses, so `tsc` passes without @types/node.
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: { timeout?: number; maxBuffer?: number },
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ): unknown
}

declare module 'node:crypto' {
  interface Hash {
    update(text: string): Hash
    digest(encoding: 'hex'): string
  }
  export function createHash(algorithm: string): Hash
}

declare module 'node:os' {
  export function homedir(): string
  export function platform(): string
}

declare module 'node:fs/promises' {
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function readdir(path: string): Promise<string[]>
}

declare module 'node:path' {
  export function join(...paths: string[]): string
}

declare module 'node:module' {
  export function createRequire(filename: string): (id: string) => any
}

declare module 'node:fs' {
  export function watch(
    path: string,
    options: { persistent: boolean },
    listener: (event: string, filename: string | null) => void
  ): { close(): void; on(event: 'error', listener: () => void): void }
}
