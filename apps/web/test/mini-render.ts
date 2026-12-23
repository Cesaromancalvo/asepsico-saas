import * as React from 'react';

/*
 * Montaje mínimo para probar COMPORTAMIENTO sin DOM (el entorno de jest es node y el repo no tiene
 * jsdom): ejecuta los componentes reales, guarda su estado entre pintados y deja pulsar y escribir
 * llamando a sus manejadores. Como React, falla si un componente cambia de número de hooks.
 * Sin eventos del navegador; las refs solo apuntan a algo si se pasa `stub` (un sustituto por etiqueta).
 * El foco y la propagación se prueban en el navegador.
 */

type Host = { type: string; props: Record<string, any>; children: (Host | string)[] };
type Hook = { value?: unknown; deps?: readonly unknown[]; cleanup?: (() => void) | void };
type Instance = { hooks: Hook[]; count: number | null };

const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE as { H: unknown };
const changed = (a?: readonly unknown[], b?: readonly unknown[]) => !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]));

export function mount(initial: React.ReactElement, stub?: (type: string) => unknown) {
  let element = initial;
  let tree: (Host | string)[] = [];
  let dirty = false;
  let ids = 0;
  const instances = new Map<string, Instance>();

  function callComponent(type: (props: any) => React.ReactNode, props: unknown, path: string, effects: (() => void)[]) {
    const instance = instances.get(path) ?? { hooks: [], count: null };
    instances.set(path, instance);
    let index = 0;
    const next = (create: () => Hook) => (instance.hooks[index++] ??= create());
    const memo = (make: () => unknown, deps?: readonly unknown[]) => {
      const hook = next(() => ({}));
      if (changed(hook.deps, deps)) { hook.value = make(); hook.deps = deps; }
      return hook.value;
    };
    const previous = internals.H;
    internals.H = {
      useState: (init: unknown) => {
        const hook = next(() => ({ value: typeof init === 'function' ? (init as () => unknown)() : init }));
        return [hook.value, (update: unknown) => {
          const value = typeof update === 'function' ? (update as (v: unknown) => unknown)(hook.value) : update;
          if (!Object.is(value, hook.value)) { hook.value = value; dirty = true; }
        }];
      },
      useRef: (init: unknown) => next(() => ({ value: { current: init } })).value,
      useId: () => next(() => ({ value: `id${ids++}` })).value,
      useMemo: memo,
      useCallback: (fn: unknown, deps?: readonly unknown[]) => memo(() => fn, deps),
      useEffect: (run: () => void | (() => void), deps?: readonly unknown[]) => {
        const hook = next(() => ({}));
        if (!changed(hook.deps, deps)) return;
        hook.deps = deps;
        effects.push(() => { hook.cleanup?.(); hook.cleanup = run(); });
      },
    };
    try {
      const output = type(props);
      if (instance.count !== null && instance.count !== index) {
        throw new Error(`${type.name}: ha pasado de ${instance.count} a ${index} hooks entre pintados`);
      }
      instance.count = index;
      return output;
    } finally { internals.H = previous; }
  }

  function walk(node: unknown, path: string, effects: (() => void)[], seen: Set<string>): (Host | string)[] {
    if (node === null || node === undefined || typeof node === 'boolean') return [];
    if (typeof node === 'string' || typeof node === 'number') return [String(node)];
    if (Array.isArray(node)) return node.flatMap((child, i) => walk(child, `${path}/${(child as any)?.key ?? i}`, effects, seen));
    const { type, props } = node as React.ReactElement<any>;
    // Como en React: un <Fragment> con otra `key` desmonta lo que había dentro y lo monta de nuevo.
    if (type === React.Fragment) return walk(props.children, `${path}/f${(node as React.ReactElement).key ?? ''}`, effects, seen);
    if (typeof type === 'function') {
      const here = `${path}/${type.name}`;
      seen.add(here);
      return walk(callComponent(type as any, props, here, effects), here, effects, seen);
    }
    if (stub && props.ref && typeof props.ref === 'object') props.ref.current ??= stub(String(type));
    return [{ type: String(type), props, children: walk(props.children, `${path}/${String(type)}`, effects, seen) }];
  }

  function render() {
    for (let turn = 0; ; turn += 1) {
      if (turn > 25) throw new Error('Demasiados pintados seguidos');
      dirty = false;
      const effects: (() => void)[] = [];
      const seen = new Set<string>();
      tree = walk(element, '', effects, seen);
      for (const [path, instance] of instances) {
        if (!seen.has(path)) { instance.hooks.forEach((hook) => hook.cleanup?.()); instances.delete(path); }
      }
      effects.forEach((run) => run());
      if (!dirty) return;
    }
  }

  const textOf = (nodes: (Host | string)[]): string => nodes.map((n) => (typeof n === 'string' ? n : textOf(n.children))).join('');
  const all = (nodes: (Host | string)[] = tree): Host[] => nodes.flatMap((n) => (typeof n === 'string' ? [] : [n, ...all(n.children)]));
  function find(type: string, match: (props: Record<string, any>, text: string) => boolean = () => true): Host {
    const found = all().find((n) => n.type === type && match(n.props, textOf(n.children)));
    if (!found) throw new Error(`No encuentro <${type}>`);
    return found;
  }

  render();
  return {
    text: () => textOf(tree),
    find,
    update(next: React.ReactElement) { element = next; render(); },
    change(type: string, match: (props: Record<string, any>) => boolean, value: string) { find(type, match).props.onChange({ target: { value } }); render(); },
    /** Envía el formulario y espera a las respuestas simuladas. */
    async submit() { void find('form').props.onSubmit({ preventDefault: () => undefined }); await this.settle(); },
    async settle() { for (let i = 0; i < 5; i += 1) { await new Promise((resolve) => setImmediate(resolve)); render(); } },
  };
}
