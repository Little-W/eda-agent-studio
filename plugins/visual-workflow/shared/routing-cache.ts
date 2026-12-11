export function routingSceneKey(
  documentKey: string,
  routingRevision: number,
  inputs: readonly unknown[],
  boxes: readonly unknown[],
) {
  return JSON.stringify([documentKey, routingRevision, inputs, boxes]);
}

export class RoutingCache<Value> {
  private readonly entries = new Map<string, Value>();

  get(key: string) {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: Value) {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > 12) this.entries.delete(this.entries.keys().next().value!);
  }
}
