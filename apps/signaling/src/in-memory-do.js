export class InMemoryDONamespace {
  constructor(ClassConstructor, env) {
    this.ClassConstructor = ClassConstructor;
    this.instances = new Map();
    this.env = env;
  }

  idFromName(name) {
    return { name, toString: () => name };
  }

  clear(namespace) {
    if (namespace && namespace !== 'default') {
      for (const key of this.instances.keys()) {
        if (key.startsWith(`${namespace}:`)) {
          this.instances.delete(key);
        }
      }
    } else {
      this.instances.clear();
    }
  }

  get(id) {
    const key = id.name || id.toString();
    if (!this.instances.has(key)) {
      const state = { id, storage: new Map() };
      this.instances.set(key, new this.ClassConstructor(state, this.env));
    }
    const instance = this.instances.get(key);
    return {
      fetch: (req) => instance.fetch(req),
      instance,
    };
  }
}
