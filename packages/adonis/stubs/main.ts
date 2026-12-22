import { fileURLToPath } from 'node:url'

/** Where the `.stub` files are, next to this module in the sources as in the build. */
export const stubsRoot: string = fileURLToPath(new URL('./', import.meta.url))
