/** Query-string value → number (undefined when absent), for resolvePage. */
export function pageParam(raw: string | undefined): number | undefined {
  return raw === undefined ? undefined : Number(raw);
}
