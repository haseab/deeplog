type Row = { id: number; tempId?: number };
const equal = (a: unknown, b: unknown) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);

/** Field ownership makes Undo/rollback local to its operation, including ABA edits. */
export class EntryProjection {
  private clock = 0;
  private owners = new Map<string, number>();
  private key(id: number, field: string) { return `${id}:${field}`; }
  private owner(id: number, field: string) { return this.owners.get(this.key(id, field)) ?? 0; }
  observe<T extends Row>(before: T[], after: T[]) {
    const left = new Map(before.map(row => [row.id, row])), right = new Map(after.map(row => [row.id, row]));
    for (const id of new Set([...left.keys(), ...right.keys()])) {
      const a = left.get(id), b = right.get(id);
      if (a === b) continue;
      if (!!a !== !!b) this.owners.set(this.key(id, "$presence"), ++this.clock);
      const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
      for (const field of keys) if (!equal(a?.[field as keyof T], b?.[field as keyof T])) this.owners.set(this.key(id, field), ++this.clock);
    }
  }
  capture<T extends Row>(after: T[], ids: number[]) {
    const selected = new Set(ids);
    const values = new Map(after.filter(row => selected.has(row.id)).map(row => [row.id, row]));
    const owners = new Map([...this.owners].filter(([key]) => selected.has(Number(key.slice(0,key.indexOf(":"))))));
    return (current: T[], proposed: T[]): T[] => {
      const desired = new Map(proposed.map(row => [row.id, row]));
      const result = [...current];
      for (const id of selected) {
        const afterRow = values.get(id), beforeRow = desired.get(id);
        const index = result.findIndex(row => row.id === id || row.tempId === id);
        const live = result[index];
        const unchanged = (field: string) => this.owner(id, field) === (owners.get(this.key(id, field)) ?? 0);
        if (!afterRow && beforeRow) {
          if (!live && unchanged("$presence")) result.push(beforeRow);
        } else if (afterRow && !beforeRow) {
          // A temporary identity belongs to its creation. Later commands using
          // it are handled by the dependency chain, never as saved duplicates.
          if (live && unchanged("$presence")) result.splice(index, 1);
        } else if (live && afterRow && beforeRow) {
          const next = { ...live } as T;
          for (const field of new Set([...Object.keys(afterRow), ...Object.keys(beforeRow)])) {
            if (["id", "tempId", "syncStatus"].includes(field)) continue;
            const key = field as keyof T;
            if (!equal(beforeRow[key], afterRow[key]) && unchanged(field) && equal(live[key], afterRow[key])) {
              if (Object.hasOwn(beforeRow, field)) next[key] = beforeRow[key];
              else delete next[key];
            }
          }
          result[index] = next;
        }
      }
      return result;
    };
  }
}
