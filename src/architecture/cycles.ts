import { compareLabels, compareStableKeys } from "./order.js";

// A deterministic Tarjan traversal over the bounded snapshot graph. One witness
// per strongly connected component avoids enumerating exponentially many cycles.
export type Arc<T> = { from: string; to: string; evidence: T };

export function cycles<T>(arcs: readonly Arc<T>[]) {
  const outgoing = new Map<string, Arc<T>[]>();
  for (const edge of arcs) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    if (!outgoing.has(edge.to)) outgoing.set(edge.to, []);
    outgoing.get(edge.from)!.push(edge);
  }
  const active = new Set<string>();
  const stack: string[] = [];
  const indexes = new Map<string, number>();
  const low = new Map<string, number>();
  const result: { component: string[]; witness: T[] }[] = [];

  function visit(node: string) {
    const index = indexes.size;
    indexes.set(node, index);
    low.set(node, index);
    active.add(node);
    stack.push(node);
    for (const edge of outgoing.get(node)!) {
      if (!indexes.has(edge.to)) {
        visit(edge.to);
        low.set(node, Math.min(low.get(node)!, low.get(edge.to)!));
      } else if (active.has(edge.to)) low.set(node, Math.min(low.get(node)!, indexes.get(edge.to)!));
    }
    if (low.get(node) !== index) return;
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      active.delete(member);
      component.push(member);
    } while (member !== node);
    component.sort(compareLabels);
    if (component.length === 1 && !outgoing.get(node)!.some(edge => edge.to === node)) return;
    result.push({ component, witness: witnessFrom(component) });
  }

  function witnessFrom(component: string[]) {
    // Preserve the v1 witness origin even when label collation moves it.
    const first = component.reduce((least, member) => compareStableKeys(member, least) < 0 ? member : least);
    const members = new Set(component);
    const seen = new Set([first]);
    const parents = new Map<string, Arc<T>>();
    const queue = [first];
    for (const from of queue) for (const edge of outgoing.get(from)!) {
      if (!members.has(edge.to)) continue;
      if (edge.to === first && (from !== first || component.length === 1)) {
        const path = [edge.evidence];
        for (let cursor = from; cursor !== first;) {
          const parent = parents.get(cursor)!;
          path.push(parent.evidence);
          cursor = parent.from;
        }
        return path.reverse();
      }
      if (!seen.has(edge.to)) {
        seen.add(edge.to);
        parents.set(edge.to, edge);
        queue.push(edge.to);
      }
    }
    throw new Error("Cycle witness missing.");
  }

  for (const node of [...outgoing.keys()].sort(compareStableKeys)) if (!indexes.has(node)) visit(node);
  return result;
}