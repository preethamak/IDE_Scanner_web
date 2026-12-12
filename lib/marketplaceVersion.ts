export function isConcreteVersion(value: string): boolean {
  return /^[0-9][0-9A-Za-z.+-]{0,127}$/.test(value);
}
