import 'reflect-metadata';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { ROLES_KEY } from '../../src/auth/roles/roles.decorator';
import { IS_PUBLIC_KEY } from '../../src/auth/decorators/public.decorator';
import { ROUTE_THROTTLE_KEY } from '../../src/rate-limit/route-throttle.guard';

/**
 * Contract freeze (job 001): HTTP route + method + guards/roles/public/throttle of every
 * controller. Any diff vs routes.golden.json is a contract change and must fail the refactor.
 * Regenerate ONLY for an intentional change: UPDATE_CONTRACT=1 npx jest --config test/contract/jest-contract.json
 */
const SRC = path.resolve(__dirname, '..', '..', 'src');
const GOLDEN = path.join(__dirname, 'routes.golden.json');

function controllerFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) controllerFiles(p, out);
    else if (e.name.endsWith('.controller.ts')) out.push(p);
  }
  return out.sort();
}

const guardNames = (v: unknown): string[] =>
  ((v as Array<{ name?: string }>) ?? []).map((g) => g?.name ?? String(g));

function collect(): string[] {
  const rows: string[] = [];
  for (const file of controllerFiles(SRC)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(file) as Record<string, unknown>;
    for (const exp of Object.values(mod)) {
      if (typeof exp !== 'function') continue;
      const prefix = Reflect.getMetadata(PATH_METADATA, exp);
      if (
        prefix === undefined ||
        Reflect.getMetadata(METHOD_METADATA, exp) !== undefined
      )
        continue;
      const classGuards = guardNames(Reflect.getMetadata(GUARDS_METADATA, exp));
      const classRoles = Reflect.getMetadata(ROLES_KEY, exp);
      const base = (Array.isArray(prefix) ? prefix : [prefix]).join('|');
      for (const name of Object.getOwnPropertyNames(exp.prototype)) {
        const handler = exp.prototype[name];
        if (typeof handler !== 'function') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler);
        if (method === undefined) continue;
        const sub = Reflect.getMetadata(PATH_METADATA, handler);
        rows.push(
          JSON.stringify({
            file: path.relative(SRC, file).split(path.sep).join('/'),
            controller: exp.name,
            handler: name,
            method: RequestMethod[method],
            path: `/${base}/${Array.isArray(sub) ? sub.join('|') : sub}`.replace(
              /\/+/g,
              '/',
            ),
            guards: [
              ...classGuards,
              ...guardNames(Reflect.getMetadata(GUARDS_METADATA, handler)),
            ],
            roles:
              Reflect.getMetadata(ROLES_KEY, handler) ?? classRoles ?? null,
            public:
              Reflect.getMetadata(IS_PUBLIC_KEY, handler) ??
              Reflect.getMetadata(IS_PUBLIC_KEY, exp) ??
              false,
            throttle: Reflect.getMetadata(ROUTE_THROTTLE_KEY, handler) ?? null,
          }),
        );
      }
    }
  }
  return rows.sort();
}

describe('HTTP route contract (frozen)', () => {
  it('matches routes.golden.json', () => {
    const current = collect();
    expect(current.length).toBeGreaterThan(100);
    if (process.env.UPDATE_CONTRACT === '1') {
      fs.writeFileSync(
        GOLDEN,
        JSON.stringify(
          current.map((r) => JSON.parse(r)),
          null,
          2,
        ) + '\n',
      );
      return;
    }
    const golden = (
      JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as object[]
    ).map((r) => JSON.stringify(r));
    // Compare ignoring controller file location (files move during the refactor) but not routes.
    const norm = (rows: string[]) =>
      rows
        .map((r) => {
          const o = JSON.parse(r);
          delete o.file;
          return JSON.stringify(o);
        })
        .sort();
    expect(norm(current)).toEqual(norm(golden));
  });
});
