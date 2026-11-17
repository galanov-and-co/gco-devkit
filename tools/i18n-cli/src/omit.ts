/**
 * A shallow copy of `value` without `keys`: what `const { a, b, ...rest } = value` leaves in `rest`, for the places
 * that only want `rest`. Own enumerable properties are copied, symbols included, as an object rest copies them.
 */
export function omit<T extends object, K extends keyof T>(value: T, ...keys: readonly K[]): Without<T, K> {
  const copy: Partial<T> = { ...value };
  for (const key of keys) delete copy[key];
  // `copy` now holds exactly the keys of `Without<T, K>`; the type checker does not follow the deletes.
  return copy as unknown as Without<T, K>;
}

/** `T` less the keys `K`. Unlike `Omit`, it keeps the other named keys of a type that also has an index signature. */
export type Without<T, K extends keyof T> = { [P in keyof T as P extends K ? never : P]: T[P] };
