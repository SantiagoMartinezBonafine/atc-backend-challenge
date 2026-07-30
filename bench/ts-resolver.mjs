import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

register(
  'data:text/javascript,' +
    encodeURIComponent(`
      import { existsSync } from 'node:fs';
      import { fileURLToPath } from 'node:url';
      export async function resolve(specifier, context, next) {
        try {
          return await next(specifier, context);
        } catch (error) {
          if (!specifier.startsWith('.')) throw error;
          const base = new URL(specifier, context.parentURL);
          for (const suffix of ['.ts', '/index.ts']) {
            const candidate = new URL(base.href + suffix);
            if (existsSync(fileURLToPath(candidate))) {
              return next(candidate.href, context);
            }
          }
          throw error;
        }
      }
    `),
  pathToFileURL('./'),
);
