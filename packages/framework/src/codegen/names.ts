/** Every identifier and path the generator derives from the entity name, in one place. */
export type EntityNames = {
  /** `Customer`: the domain type. */
  readonly pascal: string
  /** `customer`: the folder and the field that carries the entity in payloads. */
  readonly camel: string
}

const pascalCase = /^[A-Z][A-Za-z0-9]*$/

export const entityNames = (entity: string): EntityNames => {
  if (!pascalCase.test(entity)) throw new Error(`entity must be a PascalCase identifier such as "Customer", got ${JSON.stringify(entity)}`)
  return { pascal: entity, camel: `${entity.charAt(0).toLowerCase()}${entity.slice(1)}` }
}
