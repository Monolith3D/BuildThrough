type OptionalKeys<F> = { [K in keyof F]-?: object extends Pick<F, K> ? K : never }[keyof F];

interface StateOwner<F extends object> {
  readonly state: Readonly<F>;
  readonly set: <K extends keyof F>(key: K, value: Required<F>[K]) => Required<F>[K];
  readonly unset: (key: OptionalKeys<F>) => boolean;
}

export function stateOwner<F extends object>(): StateOwner<F> {
  const state = {} as F;
  const fields = state as Record<PropertyKey, unknown>;
  return {
    state,
    set: (key, value) => { fields[key] = value; return value; },
    unset: key => delete fields[key],
  };
}
